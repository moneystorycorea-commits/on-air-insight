// 저장소 위생 검사: 합성 데이터 전용 단계에서 들어오면 안 되는 것을 막는다. CI 첫 단계.
//   - 방송 스트림 주소(m3u8·pls·icecast 등), 허용 목록 밖 URL 호스트
//   - 개인 키·토큰·.env·배포 설정(wrangler*.json*, vercel.json)
//   - 이메일·전화번호 형식, 계약서·연락처 원문을 암시하는 파일
//   - 기존 소비자 앱 데이터셋 이름(fm_radio_events, fm_radio_ops)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\n').filter(Boolean);
const SELF = 'scripts/check-repo-hygiene.mjs';
const ALLOWED_HOSTS = new Set(['localhost', '127.0.0.1', 'collector.local', 'x', 'example.invalid', 'evil.example', 'developers.cloudflare.com', 'www.w3.org', 'github.com', 'claude.com', 'claude.ai']);
const problems = [];
const add = (f, why) => problems.push(`${f}: ${why}`);

for (const f of files) {
  if (f === SELF || f === 'package-lock.json') continue;
  const base = path.basename(f);
  if (/^\.env|\.dev\.vars$|^wrangler.*\.json(c)?$|^vercel\.json$|\.pem$|\.p12$|\.key$/.test(base)) add(f, '금지 파일 종류(비밀값·배포 설정)');
  if (!fs.existsSync(f) || fs.statSync(f).size > 2_000_000) continue;
  const text = fs.readFileSync(f, 'utf8');
  for (const m of text.matchAll(/https?:\/\/([a-zA-Z0-9.-]+)/g)) if (!ALLOWED_HOSTS.has(m[1])) add(f, `허용 목록 밖 URL 호스트 ${m[1]}`);
  if (/[\w/-]\.m3u8\b|[\w/-]\.pls\b|https?:\/\/\S*(icecast|shoutcast)|rtmp:\/\//i.test(text)) add(f, '방송 스트림 주소 형식');
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) add(f, '개인 키');
  if (/\b(ghp|github_pat|sk|xox[bap])_[A-Za-z0-9_]{16,}/.test(text) || /\bAKIA[0-9A-Z]{16}\b/.test(text)) add(f, '토큰 형식');
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/.test(text.replace(/noreply@anthropic\.com/g, ''))) add(f, '이메일 형식');
  if (/\b01[016789]-?\d{3,4}-?\d{4}\b/.test(text)) add(f, '전화번호 형식');
  if (/fm_radio_events|fm_radio_ops/.test(text) && !/^docs\/|^README\.md$/.test(f)) add(f, '기존 소비자 앱 데이터셋 참조'); // 문서의 "사용하지 않음" 고지는 허용
}
// 데모 fixture·레지스터의 source·channel id는 demo_ 접두어만
for (const f of files.filter((x) => /fixtures\/.*\.json$|demo-register\.csv$/.test(x) && !/mapping\.json$/.test(x))) { // 매핑 파일은 필드 경로라 제외
  const text = fs.readFileSync(f, 'utf8');
  for (const m of text.matchAll(/"(?:source_id|channel)"\s*:\s*"([^"]+)"/g)) if (!/^demo_/.test(m[1])) add(f, `demo_ 아닌 id ${m[1]}`);
  if (f.endsWith('.csv')) for (const line of text.split('\n').slice(1).filter(Boolean)) { const id = line.split(',')[1]; if (id && !/^demo_/.test(id)) add(f, `demo_ 아닌 channel_id ${id}`); }
}
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log(`hygiene ok (${files.length} files)`);
