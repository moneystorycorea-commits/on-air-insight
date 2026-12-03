// 권리 레지스터 → 서버 플래그(09 §5.2 ①~⑤)와 수집 단계 즉시 차단·플랫폼 제한.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { parseCsv, buildSourceConfig, evaluateChannel } from '../rights/register.mjs';
import { handleCollect } from '../worker/index.mjs';
import { makeEnv, post, batch, row, NOW } from './helpers.mjs';

const CSV = new URL('../rights/demo-register.csv', import.meta.url);
const rows = parseCsv(fs.readFileSync(CSV, 'utf8'));
const now = Date.parse('2026-12-01T00:00:00Z');
const build = (scope) => buildSourceConfig(rows, { sourceId: 'demo_onair_a', scope, platforms: ['web', 'android', 'car'], now });

test('① ALLOWED만 켠다: UNKNOWN·빈칸·만료는 모두 꺼짐(fail closed)', () => {
  const { sources } = build('ONAIR_DEMO_A');
  const ch = sources.demo_onair_a.channels;
  assert.equal(ch.demo_fm.collection, true);
  assert.equal(ch.demo_fm.dashboard, true);
  assert.equal(ch.demo_fm.campaign, false);
  for (const c of ['demo_unknown', 'demo_expired']) {
    assert.equal(ch[c].collection, false, c); assert.equal(ch[c].dashboard, false, c); assert.equal(ch[c].rights_until, null, c);
  }
  const blank = evaluateChannel({ ...rows[0], playback_stats_internal: '' }, now);
  assert.equal(blank.caps.collection, false);
  assert.ok(blank.reasons.includes('collection:BLANK'));
  const noDoc = evaluateChannel({ ...rows[0], authority_evidence_doc_id: '' }, now);
  assert.ok(Object.values(noDoc.caps).every((v) => v === false));
});

test('④ register_scope가 다른 행은 다른 scope의 플래그를 켜지 못한다', () => {
  const a = build('ONAIR_DEMO_A');
  const b = build('ONAIR_DEMO_B');
  assert.ok(!('demo_fm_b' in a.sources.demo_onair_a.channels));
  assert.ok(a.ignored.some((x) => x.register_scope === 'ONAIR_DEMO_B'));
  // scope B의 demo_fm 행은 scope B 설정에만 반영된다(A의 플래그와 무관)
  assert.ok('demo_fm' in b.sources.demo_onair_a.channels && 'demo_fm_b' in b.sources.demo_onair_a.channels);
  assert.throws(() => buildSourceConfig(rows, { sourceId: 'x', platforms: [], now }), /scope required/);
  assert.throws(() => buildSourceConfig([...rows, rows[0]], { sourceId: 'x', scope: 'ONAIR_DEMO_A', platforms: [], now }), /duplicate channel/);
});

test('third_party_sale은 레지스터가 ALLOWED여도 정책상 꺼짐(플래그 자체가 없음)', () => {
  const b = build('ONAIR_DEMO_B');
  const ch = b.sources.demo_onair_a.channels.demo_fm_b;
  assert.ok(!('third_party_sale' in ch));
  assert.ok(b.drift.find((d) => d.channel === 'demo_fm_b').reasons.includes('third_party_sale:policy_off'));
});

test('② 변경 기록: 레지스터 해시·작성자·근거 문서 ID를 한 기록으로 남기고, ⑤ 계약서·연락처 원문은 없다', () => {
  const out = '/tmp/onair-change-record.json';
  execFileSync(process.execPath, ['scripts/build-rights-config.mjs', '--register', CSV.pathname, '--scope', 'ONAIR_DEMO_A', '--source', 'demo_onair_a', '--platforms', 'web,android,car', '--author', 'demo-reviewer', '--now', '2026-12-01', '--out', out], { stdio: 'pipe' });
  const rec = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(rec.author, 'demo-reviewer');
  assert.match(rec.register_sha256, /^[0-9a-f]{64}$/);
  assert.ok(rec.evidence_doc_ids.includes('DEMO-DOC-001'));
  assert.ok(rec.ignored_other_scope >= 1);
  assert.ok(!/@|\+82|010-/.test(JSON.stringify(rec)));
  const chk = spawnSync(process.execPath, ['scripts/build-rights-config.mjs', '--register', CSV.pathname, '--scope', 'ONAIR_DEMO_A', '--source', 'demo_onair_a', '--now', '2026-12-01', '--check'], { encoding: 'utf8' });
  assert.equal(chk.status, 1); // demo_expired 행은 레지스터 기록과 계산값이 달라(drift) --check 실패
});

test('③ 채널 즉시 차단·플랫폼 제한·수집 권한 없음은 수집 단계에서 거부된다', async () => {
  const T = NOW - 5 * 60_000;
  const blocked = makeEnv({ AUDIENCE_BLOCKED_CHANNELS: 'demo_b, demo_a' });
  const r1 = await handleCollect(post(batch([row(T, 'demo_a')])), blocked, NOW);
  assert.equal(r1.status, 403);
  assert.equal((await r1.json()).error, 'channel_blocked');
  const env = makeEnv();
  const src = JSON.parse(env.AUDIENCE_SOURCES);
  src.demo_partner.channels.demo_a.platforms = ['web'];
  src.demo_partner.channels.demo_b.collection = false;
  env.AUDIENCE_SOURCES = JSON.stringify(src);
  const r2 = await handleCollect(post(batch([row(T, 'demo_a')], { platform: 'pwa' })), env, NOW);
  assert.equal((await r2.json()).error, 'platform_not_allowed');
  const r3 = await handleCollect(post(batch([row(T, 'demo_b')])), env, NOW);
  assert.equal((await r3.json()).error, 'rights_denied');
  const ok = await handleCollect(post(batch([row(T, 'demo_a')], { platform: 'web' })), env, NOW);
  assert.equal(ok.status, 200);
});
