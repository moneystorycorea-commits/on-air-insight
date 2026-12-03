// 권리 레지스터 CSV → 수집기 AUDIENCE_SOURCES(JSON)와 코드 플래그 대조 보고서.
//   node scripts/build-rights-config.mjs --register audience-collector/rights/demo-register.csv --scope ONAIR_DEMO_A --source demo_onair_a \
//     --platforms web,android,car --author <이름> [--origins http://localhost:8790] [--check] [--out change-record.json]
// --check: 레지스터의 code_flag_state 또는 code_flag_matches_register(Y/N)가 계산값과 다르면 종료 코드 1.
// 레지스터 변경 시 이 보고서를 같은 커밋·기록에 남긴다(09 §4 운영 규칙).
import fs from 'node:fs';
import crypto from 'node:crypto';
import { parseCsv, buildSourceConfig } from '../audience-collector/rights/register.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const text = fs.readFileSync(arg('register'), 'utf8');
const rows = parseCsv(text);
const out = buildSourceConfig(rows, {
  sourceId: arg('source', 'demo_partner'),
  scope: arg('scope'),
  platforms: arg('platforms', 'web').split(','),
  origins: arg('origins', '') ? arg('origins').split(',') : [],
  now: arg('now') ? Date.parse(arg('now')) : Date.now()
});
// 변경 기록(09 §5.2 ②): 레지스터 해시·작성자·시각·근거 문서 ID·계산된 플래그를 한 기록으로 남긴다.
const record = {
  kind: 'rights_flag_change', at: new Date().toISOString(), author: arg('author', 'UNKNOWN'), scope: arg('scope'),
  register_file: arg('register'), register_sha256: crypto.createHash('sha256').update(text).digest('hex'),
  evidence_doc_ids: [...new Set(rows.filter((r) => r.register_scope === arg('scope')).map((r) => r.authority_evidence_doc_id).filter(Boolean))],
  flags: out.drift.map((d) => ({ channel: d.channel, flags: d.computed, matches_register: d.matches })),
  ignored_other_scope: out.ignored.length,
  audience_sources: out.sources
};
if (arg('out')) fs.writeFileSync(arg('out'), JSON.stringify(record, null, 2));
console.log(JSON.stringify(out.sources));
console.error('| channel | 계산된 플래그 | 레지스터 기록 | 일치 | Y/N 기록 정확 | 불허 사유 |\n|---|---|---|---|---|---|');
for (const d of out.drift) console.error(`| ${d.channel} | ${d.computed} | ${d.recorded} | ${d.matches ? 'Y' : 'N'} | ${d.register_claim_correct ? 'Y' : 'N'} | ${d.reasons.join(', ') || '-'} |`);
if (process.argv.includes('--check') && out.drift.some((d) => !d.matches || !d.register_claim_correct)) process.exit(1);
