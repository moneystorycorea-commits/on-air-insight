import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCollect, handleReport, runScheduled } from '../worker/index.mjs';
import { hmacHex } from '../worker/validate.mjs';
import { shardIndex } from '../worker/config.mjs';
import { makeEnv, row, batch, post, token, get, NOW, uuid } from './helpers.mjs';

const T = NOW - 10 * 60_000;
const rollup = (env, i = 0) => env[`AUDIENCE_DB_${i}`].raw.prepare('SELECT SUM(played_ms) p, SUM(batches) b FROM minute_rollup').get();
const receipts = (env, i = 0) => env[`AUDIENCE_DB_${i}`].raw.prepare('SELECT COUNT(*) n FROM batch_receipts').get().n;

test('정상 배치는 영수증 1건과 분 집계로 반영된다', async () => {
  const env = makeEnv();
  const r = await handleCollect(post(batch([row(T, 'demo_a'), row(T, 'demo_b', { played_ms: 20000 })])), env, NOW);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { status: 'accepted' });
  assert.equal(r.headers.get('Cache-Control'), 'no-store');
  assert.equal(rollup(env).p, 50000);
  assert.equal(receipts(env), 1);
});

test('같은 배치 10회 순차 + 10회 동시 재전송에도 집계는 1회만 반영된다', async () => {
  const env = makeEnv();
  const b = batch([row(T, 'demo_a')]);
  for (let i = 0; i < 10; i += 1) assert.equal((await handleCollect(post(b), env, NOW)).status, 200);
  const rs = await Promise.all(Array.from({ length: 10 }, () => handleCollect(post(b), env, NOW)));
  assert.ok(rs.every((r) => r.status === 200));
  assert.equal(rollup(env).p, 30000);
  assert.equal(rollup(env).b, 1);
});

test('같은 batch_id에 내용이 다르면 409로 거부하고 집계는 바뀌지 않는다', async () => {
  const env = makeEnv();
  const b = batch([row(T, 'demo_a')]);
  await handleCollect(post(b), env, NOW);
  const r = await handleCollect(post({ ...b, rows: [row(T, 'demo_a', { played_ms: 59000 })] }), env, NOW);
  assert.equal(r.status, 409);
  assert.equal(rollup(env).p, 30000);
});

test('원자성: 집계 쓰기 중 DB 실패 시 영수증도 남지 않고, 재시도하면 정확히 1회 반영된다', async () => {
  const env = makeEnv();
  const db = env.AUDIENCE_DB_0;
  let n = 0;
  db.failNext = (sql) => sql.startsWith('INSERT INTO minute_rollup') && ++n === 2; // 두 번째 행에서 실패
  const b = batch([row(T, 'demo_a'), row(T, 'demo_b')]);
  const r1 = await handleCollect(post(b), env, NOW);
  assert.equal(r1.status, 503);
  assert.equal(receipts(env), 0);
  assert.equal(rollup(env).p, null);
  db.failNext = null;
  assert.equal((await handleCollect(post(b), env, NOW)).status, 200);
  assert.equal(rollup(env).p, 60000);
  assert.equal(receipts(env), 1);
});

test('fail closed: 수집 플래그 OFF, DEMO_MODE OFF, 설정 파손이면 아무것도 쓰지 않는다', async () => {
  for (const over of [{ AUDIENCE_COLLECTION_ENABLED: 'false' }, { DEMO_MODE: 'false' }, { AUDIENCE_SOURCES: '{bad' }]) {
    const env = makeEnv(over);
    const r = await handleCollect(post(batch([row(T, 'demo_a')])), env, NOW);
    assert.equal(r.status, 503, JSON.stringify(over));
    assert.equal(rollup(env).p, null);
  }
});

test('권리 만료 채널·허용 외 채널·실제처럼 보이는 id는 거부한다', async () => {
  const env = makeEnv();
  const cases = [
    [row(T, 'demo_d'), 403, 'rights_expired'],
    [row(T, 'demo_z'), 403, 'channel_not_allowed'],
    [row(T, 'kbs1'), 403, 'demo_only']
  ];
  for (const [r, status, err] of cases) {
    const res = await handleCollect(post(batch([r])), env, NOW);
    assert.equal(res.status, status);
    assert.equal((await res.json()).error, err);
  }
  assert.equal((await handleCollect(post(batch([row(T, 'demo_a')], { source_id: 'kbs' })), env, NOW)).status, 403);
});

test('악성·이상 입력 거부: 크기, 행 수, 시간, 합계, 키, 스키마', async () => {
  const env = makeEnv();
  const bad = [
    ['x'.repeat(17 * 1024), 413],
    ['{not json', 400],
    [batch(Array.from({ length: 33 }, (_, i) => row(T - i * 60000, 'demo_a'))), 400],
    [batch([row(T, 'demo_a', { played_ms: 60001 })]), 400],
    [batch([row(T, 'demo_a', { played_ms: 40000 }), row(T, 'demo_b', { played_ms: 40000 })]), 400],
    [batch([row(T, 'demo_a', { muted_ms: 40000 })]), 400],
    [batch([row(T, 'demo_a', { starts: 21 })]), 400],
    [batch([row(T, 'demo_a', { played_ms: -1 })]), 400],
    [batch([row(T, 'demo_a', { played_ms: 1.5 })]), 400],
    [batch([{ ...row(T, 'demo_a'), ip: '1.2.3.4' }]), 400],
    [batch([row(T, 'demo_a'), row(T, 'demo_a')]), 400],
    [batch([row(NOW - 24 * 3600_000, 'demo_a')]), 422],
    [batch([row(NOW + 10 * 60_000, 'demo_a')]), 422],
    [{ ...batch([row(T, 'demo_a')]), v: 2 }, 400],
    [{ ...batch([row(T, 'demo_a')]), batch_id: 'not-a-uuid' }, 400],
    [{ ...batch([row(T, 'demo_a')]), user_id: 'u1' }, 400],
    [{ ...batch([row(T, 'demo_a')]), platform: 'android' }, 400]
  ];
  for (const [b, status] of bad) {
    const r = await handleCollect(post(b), env, NOW);
    assert.equal(r.status, status, typeof b === 'string' ? b.slice(0, 20) : JSON.stringify(b).slice(0, 160));
  }
  assert.equal(rollup(env).p, null);
});

test('Origin은 필요조건일 뿐: 다른 Origin·Origin 없음 거부, 서버 source는 HMAC 서명 필요', async () => {
  const env = makeEnv();
  assert.equal((await handleCollect(post(batch([row(T, 'demo_a')]), { origin: 'https://evil.example' }), env, NOW)).status, 403);
  assert.equal((await handleCollect(post(batch([row(T, 'demo_a')]), { origin: null }), env, NOW)).status, 403);
  const sb = batch([row(T, 'demo_a')], { source_id: 'demo_server', platform: 'android' });
  assert.equal((await handleCollect(post(sb, { origin: null }), env, NOW)).status, 401);
  const text = JSON.stringify(sb);
  const sig = await hmacHex('server-hmac-secret', text);
  assert.equal((await handleCollect(post(text, { origin: null, headers: { 'X-Audience-Signature': sig } }), env, NOW)).status, 200);
});

test('shard 라우팅은 결정적이고, merge는 여러 shard 합을 절대값 upsert한다(재실행 동일, late 정정 시 revision 증가)', async () => {
  const env = makeEnv({ AUDIENCE_SHARDS: '4' });
  const batches = Array.from({ length: 40 }, (_, i) => batch([row(T - (i % 5) * 60000, i % 2 ? 'demo_a' : 'demo_b', { played_ms: 1000 + i })]));
  for (const b of batches) {
    assert.equal(shardIndex(b.source_id, b.batch_id, 4), shardIndex(b.source_id, b.batch_id, 4));
    assert.equal((await handleCollect(post(b), env, NOW)).status, 200);
  }
  const used = [0, 1, 2, 3].filter((i) => receipts(env, i) > 0).length;
  assert.ok(used >= 2, 'batches spread over shards');
  const expected = batches.reduce((a, b) => a + b.rows[0].played_ms, 0);
  const total = () => env.AUDIENCE_REPORT_DB.raw.prepare('SELECT SUM(played_ms) p, MAX(revision) rv FROM report_15m').get();
  const totalMinute = () => env.AUDIENCE_REPORT_DB.raw.prepare('SELECT SUM(played_ms) p FROM report_minute').get().p;
  await runScheduled(env, NOW);
  assert.equal(total().p, expected);
  assert.equal(totalMinute(), expected);
  await runScheduled(env, NOW); // 재실행
  assert.equal(total().p, expected);
  assert.equal(total().rv, 1);
  await handleCollect(post(batch([row(T, 'demo_a', { played_ms: 5000 })])), env, NOW + 60_000); // late 데이터
  await runScheduled(env, NOW + 60_000);
  assert.equal(total().p, expected + 5000);
  assert.equal(total().rv, 2);
});

test('영수증은 24시간 뒤 삭제되고, 그 시점의 재전송은 stale로 거부된다(중복 집계 불가)', async () => {
  const env = makeEnv();
  const b = batch([row(T, 'demo_a')]);
  await handleCollect(post(b), env, NOW);
  await runScheduled(env, NOW + 24 * 3600_000 + 1);
  assert.equal(receipts(env), 0);
  const r = await handleCollect(post(b), env, NOW + 24 * 3600_000 + 1);
  assert.equal(r.status, 422);
  assert.equal(rollup(env).p, 30000);
});

test('리포트 권한: 토큰 없음·변조·만료·다른 iss 거부, tenant 밖 채널 403, governance는 admin만', async () => {
  const env = makeEnv();
  const nowSec = Math.floor(NOW / 1000);
  const ok = await token();
  const q = '/api/v3/reports/overview?from=2026-12-01';
  assert.equal((await handleReport(get(q), env, nowSec)).status, 401);
  assert.equal((await handleReport(get(q, ok.slice(0, -2) + 'xx'), env, nowSec)).status, 401);
  assert.equal((await handleReport(get(q, await token({ exp: nowSec - 1 })), env, nowSec)).status, 401);
  assert.equal((await handleReport(get(q, await token({ iss: 'other' })), env, nowSec)).status, 401);
  assert.equal((await handleReport(get(q, await token({ role: 'owner' })), env, nowSec)).status, 401);
  assert.equal((await handleReport(get(`${q}&channel=demo_c`, ok), env, nowSec)).status, 403);
  assert.equal((await handleReport(get('/api/v3/reports/governance?from=2026-12-01', ok), env, nowSec)).status, 403);
  assert.equal((await handleReport(get('/api/v3/reports/governance?from=2026-12-01', await token({ role: 'admin', tenant: 'demo_admin' })), env, nowSec)).status, 200);
  assert.equal((await handleReport(get('/api/v3/reports/overview?from=2026-10-01&to=2026-12-01', ok), env, nowSec)).status, 400);
  assert.equal((await handleReport(get('/api/v3/reports/overview?from=2026-12-01%27--', ok), env, nowSec)).status, 400);
  assert.equal((await handleReport(get('/api/v3/reports/raw_export?from=2026-12-01', ok), env, nowSec)).status, 404);
  assert.equal((await handleReport(get(q, ok), makeEnv({ DEMO_MODE: 'false' }), nowSec)).status, 503);
  assert.equal((await handleReport(get(q, ok), makeEnv({ AUDIENCE_JWT_SECRET: 'short' }), nowSec)).status, 401);
});

test('리포트 내용: 수집기를 거친 값이 리포트에 그대로 반영되고, DEMO 배너·메타·NOT_AVAILABLE을 붙인다', async () => {
  const env = makeEnv();
  for (let i = 0; i < 6; i += 1) await handleCollect(post(batch([row(T - i * 60000, 'demo_a')]), {}), env, NOW);
  await handleCollect(post(batch([row(T, 'demo_b', { starts: 0, attempts: 1 })])), env, NOW);
  await runScheduled(env, NOW);
  const nowSec = Math.floor(NOW / 1000);
  const r = await handleReport(get('/api/v3/reports/qoe?from=2026-12-01', await token()), env, nowSec);
  const body = await r.json();
  assert.equal(r.headers.get('Cache-Control'), 'no-store');
  assert.equal(body.meta.banner, 'DEMO / 가상 데이터 — 실제 방송사·청취 데이터 아님');
  assert.deepEqual(body.meta.channels, ['demo_a', 'demo_b']);
  for (const k of ['period', 'coverage', 'quality', 'definitions_version', 'delay']) assert.ok(body.meta[k], k);
  const p = body.data.by_platform.find((x) => x.platform === 'pwa');
  assert.equal(p.attempts, 7); assert.equal(p.starts, 6);
  assert.equal(p.buffering_ratio, +(7000 / (7 * 30000 + 7000)).toFixed(4));
  for (const name of ['live', 'switches', 'campaigns']) {
    const x = await (await handleReport(get(`/api/v3/reports/${name}?from=2026-12-01`, await token()), env, nowSec)).json();
    assert.equal(x.data.status, 'NOT_AVAILABLE', name);
  }
  const prog = await (await handleReport(get('/api/v3/reports/programs?from=2026-12-01', await token()), env, nowSec)).json();
  assert.deepEqual(prog.data.rows, []); // 편성 이력이 없으면 경계 표도 없다(임의 수치 없음)
});
