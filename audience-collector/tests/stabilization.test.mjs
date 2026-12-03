// G1 최종 안정화 항목(2026-12-03 지시) 회귀 테스트.
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCollect, handleReport, runScheduled } from '../worker/index.mjs';
import { shardIndex } from '../worker/config.mjs';
import { CHANNEL_TABLES } from '../worker/lifecycle.mjs';
import { makeEnv, row, batch, post, token, get, NOW, uuid } from './helpers.mjs';

const T = NOW - 10 * 60_000;
const nowSec = Math.floor(NOW / 1000);
const KEY2 = 'receipt-key-rotated-rotated-rotated-0002';
const report = async (env, path, claims = {}) => {
  const r = await handleReport(get(path, await token(claims)), env, nowSec);
  return { status: r.status, body: await r.json() };
};
const adminClaims = { role: 'admin', tenant: 'demo_admin' };

test('DEMO_MODE와 포털 스위치는 AND: 하나만 켜면 리포트가 열리지 않는다', async () => {
  const q = '/api/v3/reports/overview?from=2026-12-01';
  assert.equal((await report(makeEnv({ DEMO_MODE: 'true', AUDIENCE_PARTNER_PORTAL_ENABLED: 'false' }), q)).status, 503);
  assert.equal((await report(makeEnv({ DEMO_MODE: 'false', AUDIENCE_PARTNER_PORTAL_ENABLED: 'true' }), q)).status, 503);
  assert.equal((await report(makeEnv({ DEMO_MODE: 'true', AUDIENCE_PARTNER_PORTAL_ENABLED: 'true' }), q)).status, 200);
});

test('품질 통계는 source별로 격리된다: 고객은 자기 source만, 귀속 불명 거절은 관리자만', async () => {
  const env = makeEnv();
  await handleCollect(post(batch([row(T, 'demo_a')])), env, NOW); // demo_partner accepted
  await handleCollect(post(batch([row(T, 'demo_zz')])), env, NOW); // demo_partner rejected
  await handleCollect(post(batch([row(T, 'demo_a')], { source_id: 'demo_server', platform: 'android' }), { origin: null }), env, NOW); // demo_server 서명 없음
  await handleCollect(post('{not json'), env, NOW); // 귀속 불명
  await handleCollect(post(batch([row(T, 'demo_a')], { source_id: 'demo_unknown_src' })), env, NOW); // 미등록 source → 귀속 불명
  const stored = env.AUDIENCE_DB_0.raw.prepare('SELECT DISTINCT source_id FROM ingest_stats ORDER BY 1').all().map((r) => r.source_id);
  assert.deepEqual(stored, ['_unattributed', 'demo_partner', 'demo_server']); // 공격자 문자열을 그대로 저장하지 않음
  const cust = (await report(env, '/api/v3/reports/quality?from=2026-12-01')).body.data.pipeline;
  assert.equal(cust.accepted, 1);
  assert.deepEqual(cust.rejected.map((r) => r.reason).sort(), ['channel_not_allowed']);
  const admin = (await report(env, '/api/v3/reports/quality?from=2026-12-01', adminClaims)).body.data.pipeline;
  assert.deepEqual(admin.rejected.map((r) => r.reason).sort(), ['channel_not_allowed', 'signature', 'unknown_source']);
});

test('범위는 (source, channel) 조합 단위: 권리 없는 조합의 데이터는 같은 채널이어도 보이지 않는다', async () => {
  const env = makeEnv();
  await handleCollect(post(batch([row(T, 'demo_b', { attempts: 2, starts: 2 })])), env, NOW);
  await runScheduled(env, NOW);
  // demo_server는 demo_b 권리가 없다. 리포트 DB에 그런 행이 있어도(오염·이관 실수) 열리면 안 된다
  env.AUDIENCE_DB_0.raw.prepare(`INSERT INTO report_15m (bucket, source_id, platform, client, channel, played_ms, muted_ms, idle_long_ms, buffering_ms, starts, attempts, qualified5, stops,
    fs0, fs1, fs2, fs3, fs4, fs5, fs6, fs7, reconnect_attempts, reconnect_ok, batches, revision, merged_at) VALUES (?, 'demo_server', 'android', 'app', 'demo_b', 1, 0, 0, 0, 999, 999, 0, 0, 0,0,0,0,0,0,0,0, 0, 0, 1, 1, 0)`).run(Math.floor(T / 900_000) * 900);
  const q = (await report(env, '/api/v3/reports/qoe?from=2026-12-01&channel=demo_b', adminClaims)).body.data;
  assert.deepEqual(q.by_platform.map((p) => [p.platform, p.attempts]), [['pwa', 2]]);
});

test('shard 하나라도 없으면 merge하지 않고(부분 집계 비공개), 상태를 경고로 표시한다', async () => {
  const env = makeEnv({ AUDIENCE_SHARDS: '2' });
  for (let i = 0; i < 6; i += 1) await handleCollect(post(batch([row(T - i * 60_000, 'demo_a')])), env, NOW);
  const n0 = env.AUDIENCE_DB_0.raw.prepare('SELECT COUNT(*) n FROM minute_rollup').get().n;
  const n1 = env.AUDIENCE_DB_1.raw.prepare('SELECT COUNT(*) n FROM minute_rollup').get().n;
  assert.ok(n0 > 0 && n1 > 0, `두 shard에 모두 데이터 ${n0}/${n1}`);
  const db1 = env.AUDIENCE_DB_1; delete env.AUDIENCE_DB_1;
  const r = await runScheduled(env, NOW);
  assert.equal(r.health.ok, false);
  assert.equal(env.AUDIENCE_REPORT_DB.raw.prepare('SELECT COUNT(*) n FROM report_15m').get().n, 0);
  const ov = (await report(env, '/api/v3/reports/overview?from=2026-12-01')).body;
  assert.equal(ov.data.kpis.data_status, '경고');
  assert.equal(ov.meta.quality.merge_health.ok, false);
  assert.equal(ov.meta.quality.merge_health.shards, '1/2');
  // shard 응답 실패도 같은 처리
  env.AUDIENCE_DB_1 = db1; db1.failNext = () => true;
  assert.equal((await runScheduled(env, NOW)).health.ok, false);
  db1.failNext = null;
  const ok = await runScheduled(env, NOW);
  assert.equal(ok.health.ok, true);
  const played = env.AUDIENCE_REPORT_DB.raw.prepare('SELECT SUM(played_ms) p FROM report_15m').get().p;
  assert.equal(played, 6 * 30000);
});

test('권리는 측정 시각과 수신 시각 둘 다에서 유효해야 한다', async () => {
  const env = makeEnv();
  const src = JSON.parse(env.AUDIENCE_SOURCES);
  src.demo_partner.channels.demo_a.rights_until = new Date(NOW - 30 * 60_000).toISOString(); // 30분 전 만료
  env.AUDIENCE_SOURCES = JSON.stringify(src);
  const r = await handleCollect(post(batch([row(NOW - 60 * 60_000, 'demo_a')])), env, NOW); // 측정은 만료 전, 도착은 만료 후
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, 'rights_expired');
});

test('경계 이벤트 시간 제한: 판정 창 전 확정·미래·late window 밖·형식 오류 거부', async () => {
  const env = makeEnv();
  const kst = (ms) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 16);
  const b = (tauMs, o = {}) => batch([], { boundaries: [{ boundary_id: `demo_a:${kst(tauMs)}`, channel: 'demo_a', pre: 1, retained5: 1, joined5: 0, truncated: 0, ...o }] });
  const st = async (x) => (await handleCollect(post(x), env, NOW)).status;
  const tau = Math.floor((NOW - 2 * 60_000) / 60_000) * 60_000; // 2분 전 시작한 경계
  assert.equal(await st(b(tau)), 422); // τ+5분 전이라 아직 확정 불가
  assert.equal(await st(b(tau, { pre: 0, retained5: 0, truncated: 1 })), 200); // 판정 전 종료는 허용
  assert.equal(await st(b(Math.floor((NOW - 10 * 60_000) / 60_000) * 60_000)), 200);
  assert.equal(await st(b(NOW + 3600_000, { pre: 0, retained5: 0, truncated: 1 })), 422); // 미래
  assert.equal(await st(b(NOW - 24 * 3600_000)), 422); // late window 밖
  const bad = batch([], { boundaries: [{ boundary_id: 'demo_a:2026-12-01T8:00', channel: 'demo_a', pre: 1, retained5: 1, joined5: 0, truncated: 0 }] });
  assert.equal(await st(bad), 400);
});

test('영수증 키 회전: 이전 키로 받은 배치의 재전송은 duplicate, 내용이 다르면 409', async () => {
  const env = makeEnv();
  const b = batch([row(T, 'demo_a')]);
  assert.equal((await handleCollect(post(b), env, NOW)).status, 200);
  const oldKey = env.AUDIENCE_RECEIPT_KEY;
  env.AUDIENCE_RECEIPT_KEY = KEY2; env.AUDIENCE_RECEIPT_KEY_PREV = oldKey;
  const r = await handleCollect(post(b), env, NOW + 1000);
  assert.deepEqual([r.status, (await r.json()).status], [200, 'duplicate']);
  const m = await handleCollect(post({ ...b, rows: [row(T, 'demo_a', { played_ms: 1000 })] }), env, NOW + 2000);
  assert.equal(m.status, 409);
  assert.equal(env.AUDIENCE_DB_0.raw.prepare('SELECT SUM(played_ms) p FROM minute_rollup').get().p, 30000);
  // 새 키로 받은 배치는 새 키 영수증으로 중복 판정
  const b2 = batch([row(T, 'demo_b')]);
  await handleCollect(post(b2), env, NOW); const again = await handleCollect(post(b2), env, NOW);
  assert.equal((await again.json()).status, 'duplicate');
  // 전환이 끝나 이전 키를 폐기하면, 백업에 남은 이전 영수증은 어떤 batch_id와도 대조할 수 없다
  delete env.AUDIENCE_RECEIPT_KEY_PREV;
});

test('shard 수 변경: 이전 shard 수를 함께 두면 다른 shard로 가는 재전송도 duplicate', async () => {
  const env = makeEnv({ AUDIENCE_SHARDS: '4' });
  env.AUDIENCE_SHARDS = '1';
  let b;
  do { b = batch([row(T, 'demo_a')]); } while (shardIndex(b.source_id, b.batch_id, 4) === 0);
  assert.equal((await handleCollect(post(b), env, NOW)).status, 200); // shard 0
  env.AUDIENCE_SHARDS = '4'; env.AUDIENCE_SHARDS_PREV = '1';
  const r = await handleCollect(post(b), env, NOW + 1000);
  assert.equal((await r.json()).status, 'duplicate');
  const total = [0, 1, 2, 3].reduce((a, i) => a + (env[`AUDIENCE_DB_${i}`].raw.prepare('SELECT COALESCE(SUM(played_ms),0) p FROM minute_rollup').get().p), 0);
  assert.equal(total, 30000);
  // 이전 shard 바인딩이 없으면 중복을 놓칠 수 있으므로 받지 않는다
  const db0 = env.AUDIENCE_DB_0; delete env.AUDIENCE_DB_0;
  let c; do { c = batch([row(T, 'demo_a')]); } while (shardIndex(c.source_id, c.batch_id, 4) === 0);
  assert.equal((await handleCollect(post(c), env, NOW)).status, 503);
  env.AUDIENCE_DB_0 = db0;
  // merge는 전환 중 이전·새 shard를 모두 읽는다
  const m = await runScheduled(env, NOW);
  assert.equal(m.health.expected, 4);
  assert.equal(env.AUDIENCE_REPORT_DB.raw.prepare('SELECT SUM(played_ms) p FROM report_15m').get().p, 30000);
});

test('재연결 지표는 수집하지 않으므로 0이 아니라 NOT_AVAILABLE', async () => {
  const env = makeEnv();
  await handleCollect(post(batch([row(T, 'demo_a')])), env, NOW);
  await runScheduled(env, NOW);
  const q = (await report(env, '/api/v3/reports/qoe?from=2026-12-01')).body.data;
  assert.ok(q.by_platform.length && q.by_platform.every((p) => p.reconnect_success === 'NOT_AVAILABLE' && !('reconnect_attempts' in p)));
});

test('계약 종료 채널 파기: 모든 채널 테이블에서 지우고, Time Travel 복원 뒤에도 다음 회차가 다시 지운다', async () => {
  const env = makeEnv();
  for (const ch of ['demo_a', 'demo_b']) await handleCollect(post(batch([row(T, ch)], {})), env, NOW);
  await handleCollect(post(batch([], { boundaries: [{ boundary_id: `demo_b:${new Date(NOW - 20 * 60_000 + 9 * 3600_000).toISOString().slice(0, 16)}`, channel: 'demo_b', pre: 1, retained5: 1, joined5: 0, truncated: 0 }] })), env, NOW);
  await runScheduled(env, NOW);
  const db = env.AUDIENCE_DB_0;
  const count = (ch) => CHANNEL_TABLES.reduce((a, t) => a + db.raw.prepare(`SELECT COUNT(*) n FROM ${t} WHERE channel = ?`).get(ch).n, 0);
  const snapshot = Object.fromEntries(CHANNEL_TABLES.map((t) => [t, db.raw.prepare(`SELECT * FROM ${t}`).all().map((r) => ({ ...r }))]));
  assert.ok(count('demo_b') >= 4);
  env.AUDIENCE_PURGED_CHANNELS = 'demo_b';
  await runScheduled(env, NOW + 60_000);
  assert.equal(count('demo_b'), 0);
  assert.ok(count('demo_a') > 0);
  // Time Travel 복원 흉내: 파기 전 행을 되살린다
  for (const [t, rows] of Object.entries(snapshot)) for (const r of rows) db.raw.prepare(`INSERT OR REPLACE INTO ${t} (${Object.keys(r).join(',')}) VALUES (${Object.keys(r).map(() => '?').join(',')})`).run(...Object.values(r));
  assert.ok(count('demo_b') >= 4);
  await runScheduled(env, NOW + 120_000);
  assert.equal(count('demo_b'), 0);
  // 파기된 채널은 수집·리포트 모두 닫힌다
  const r = await handleCollect(post(batch([row(T, 'demo_b')])), env, NOW);
  assert.equal((await r.json()).error, 'channel_purged');
  assert.equal((await report(env, '/api/v3/reports/overview?from=2026-12-01&channel=demo_b')).status, 403);
});

test('시작 성공률: 시도와 시작이 같은 분에 기록되어 기간을 어떻게 잘라도 1을 넘지 않는다', async () => {
  const env = makeEnv();
  // SDK가 시도 분에 시작을 기록하므로 같은 분 행에 함께 온다(기간 경계 = 분 경계)
  await handleCollect(post(batch([row(T, 'demo_a', { attempts: 1, starts: 1 }), row(T + 60_000, 'demo_a', { attempts: 1, starts: 0 })])), env, NOW);
  await runScheduled(env, NOW);
  const q = (await report(env, '/api/v3/reports/qoe?from=2026-12-01')).body.data.by_platform[0];
  assert.ok(q.start_success <= 1);
  assert.equal(q.start_success, 0.5);
  void uuid;
});
