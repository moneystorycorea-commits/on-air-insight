// OAI-004 경계 합성 테스트: KST 자정, late window, 늦은 도착 반영, merge·자정 뒤 재전송, shard 변경.
// 계획: docs/ai-collaboration/handoffs/2026-12-05_OAI-004_claude.md (E-1~E-5).
// 집계 카운터 비교는 정수 일치(허용 오차 0). 합성 데이터와 demo_ id만 쓴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCollect, runScheduled, MERGE_CATCHUP_MS } from '../worker/index.mjs';
import { RETENTION } from '../worker/lifecycle.mjs';
import { kstMidnight, parsePeriod } from '../worker/insight.mjs';
import { LATE_WINDOW_MS } from '../worker/validate.mjs';
import { makeEnv, row, batch, post } from './helpers.mjs';

const M = 60_000; const H = 3600_000; const DAY_S = 86400;
const T0 = Date.UTC(2026, 11, 1, 3, 0, 0); // cron 정각(15분 격자), KST 2026-12-01 12:00

const one = (db, sql, ...args) => db.prepare(sql).bind(...args).first();
const total = async (db, table, col, from, to) => (await one(db, `SELECT COALESCE(SUM(played_ms), 0) s FROM ${table} WHERE ${col} >= ?1 AND ${col} < ?2`, from, to)).s;
const ALL = [0, 4_000_000_000];
async function shardTotal(env, n) { let s = 0; for (let i = 0; i < n; i += 1) s += await total(env[`AUDIENCE_DB_${i}`], 'minute_rollup', 'minute', ...ALL); return s; }
async function collect(env, body, now) { return (await handleCollect(post(body), env, now)).status; }

test('E-1 KST 자정: 00:00 분 버킷은 다음 날짜에 들어가고, 날짜별 1분 합계 = 15분 합계', async () => {
  const env = makeEnv();
  const mid = kstMidnight('2026-12-01') * 1000; // = 2026-11-30T15:00Z
  assert.equal((mid / 1000) % 900, 0, 'KST 자정은 15분 격자 위에 있어 15분 버킷이 날짜를 걸치지 않는다');
  const rows = [-2, -1, 0, 1, 2].map((k) => row(mid + k * M, 'demo_a', { played_ms: 10_000 * (k + 3) }));
  assert.equal(await collect(env, batch(rows), T0), 200);
  await runScheduled(env, T0);
  const db = env.AUDIENCE_DB_0;
  const d30 = [kstMidnight('2026-11-30'), kstMidnight('2026-12-01')];
  const d01 = [kstMidnight('2026-12-01'), kstMidnight('2026-12-01') + DAY_S];
  // 23:58(10s)+23:59(20s) → 11-30, 00:00(30s)+00:01(40s)+00:02(50s) → 12-01
  assert.equal(await total(db, 'report_minute', 'minute', ...d30), 30_000);
  assert.equal(await total(db, 'report_minute', 'minute', ...d01), 120_000);
  assert.equal(await total(db, 'report_15m', 'bucket', ...d30), 30_000);
  assert.equal(await total(db, 'report_15m', 'bucket', ...d01), 120_000);
  // 조회 기간은 [from, to): from = to = 같은 날짜면 그날 00:00~23:59만
  const p = parsePeriod(new URLSearchParams('from=2026-12-01&to=2026-12-01'), '2026-12-01');
  assert.deepEqual([p.from, p.to], d01);
  assert.equal(await total(db, 'report_15m', 'bucket', p.from, p.to), 120_000);
});

test('E-2 late window 경계: now−23시간 정각과 그 뒤는 수락, 1분 앞은 422 stale로 거부되고 ingest_stats에 남는다', async () => {
  const env = makeEnv();
  const edge = T0 - LATE_WINDOW_MS; // 분 정렬. 규칙: minute(ms) < now − LATE_WINDOW_MS 이면 거부
  assert.equal(await collect(env, batch([row(edge + M, 'demo_a')]), T0), 200);
  assert.equal(await collect(env, batch([row(edge, 'demo_a')]), T0), 200, '정확히 경계는 포함');
  const r = await handleCollect(post(batch([row(edge - M, 'demo_a')])), env, T0);
  assert.equal(r.status, 422);
  assert.equal((await r.json()).error, 'stale');
  const st = await one(env.AUDIENCE_DB_0, "SELECT SUM(n) n FROM ingest_stats WHERE outcome = 'rejected:stale' AND source_id = 'demo_partner'");
  assert.equal(st.n, 1);
  assert.equal(await total(env.AUDIENCE_DB_0, 'minute_rollup', 'minute', ...ALL), 60_000, '거부된 행은 원장에 없다');
});

test('E-3a late window 끝자락에서 수락된 행도 다음 merge에서 리포트에 반영된다(원장 = 리포트)', async () => {
  const env = makeEnv();
  await runScheduled(env, T0);
  // cron 사이(T0+1분)에 도착한 행: 수락 시점 기준 late window 안쪽 끝(도착 −23시간 +1분)
  const arrive = T0 + M;
  assert.equal(await collect(env, batch([row(arrive - LATE_WINDOW_MS + M, 'demo_a')]), arrive), 200);
  await runScheduled(env, T0 + 15 * M); // 다음 cron
  const ledger = await shardTotal(env, 1);
  assert.equal(ledger, 30_000);
  assert.equal(await total(env.AUDIENCE_DB_0, 'report_minute', 'minute', ...ALL), ledger, '수락된 행이 리포트 1분 집계에 없다');
  assert.equal(await total(env.AUDIENCE_DB_0, 'report_15m', 'bucket', ...ALL), ledger, '수락된 행이 리포트 15분 집계에 없다');
});

test('E-3c cron이 2시간 밀려도 그 사이 끝자락으로 수락된 행이 빠지지 않고, 창 폭은 분 집계 보관 안에 있다', async () => {
  const env = makeEnv();
  await runScheduled(env, T0);
  for (const k of [1, 40, 100]) { // 다음 merge 전, 도착 시각마다 late window 끝자락
    const at = T0 + k * M;
    assert.equal(await collect(env, batch([row(at - LATE_WINDOW_MS, 'demo_a')]), at), 200);
  }
  await runScheduled(env, T0 + 2 * H); // cron 지연·건너뜀
  assert.equal(await total(env.AUDIENCE_DB_0, 'report_minute', 'minute', ...ALL), 90_000);
  assert.ok(MERGE_CATCHUP_MS + LATE_WINDOW_MS < RETENTION.minute_rollup.keep * 1000, 'merge 창이 shard 분 집계 보관 기간을 넘으면 안 된다');
});

test('E-3b 늦은 도착: 다음 merge에서 값이 바뀌고 revision이 정확히 1 오르며, 같은 늦은 배치 재전송은 바꾸지 않는다', async () => {
  const env = makeEnv();
  const minute = T0 - 2 * H;
  assert.equal(await collect(env, batch([row(minute, 'demo_a')]), T0 - H), 200);
  await runScheduled(env, T0);
  const cell = () => one(env.AUDIENCE_DB_0, "SELECT played_ms, revision FROM report_minute WHERE channel = 'demo_a'");
  assert.deepEqual({ ...(await cell()) }, { played_ms: 30_000, revision: 1 });
  const late = batch([row(minute, 'demo_a', { played_ms: 20_000, starts: 0, attempts: 0 })]);
  assert.equal(await collect(env, late, T0 + 5 * M), 200);
  await runScheduled(env, T0 + 15 * M);
  assert.deepEqual({ ...(await cell()) }, { played_ms: 50_000, revision: 2 });
  assert.equal((await (await handleCollect(post(late), env, T0 + 20 * M)).json()).status, 'duplicate');
  await runScheduled(env, T0 + 30 * M);
  assert.deepEqual({ ...(await cell()) }, { played_ms: 50_000, revision: 2 });
  assert.equal((await one(env.AUDIENCE_DB_0, "SELECT revision FROM report_15m WHERE channel = 'demo_a'")).revision, 2);
});

test('E-4 merge 뒤·KST 자정 뒤 재전송: 리포트 값과 revision이 바뀌지 않는다', async () => {
  const env = makeEnv();
  const mid = kstMidnight('2026-12-02') * 1000; // 2026-12-01T15:00Z
  const b = batch([row(mid - M, 'demo_a'), row(mid - 2 * M, 'demo_b')]); // KST 23:59, 23:58
  assert.equal(await collect(env, b, mid - 30_000), 200);
  await runScheduled(env, mid - 15 * M + 15 * M); // 자정 정각 cron
  const snap = async () => (await env.AUDIENCE_DB_0.prepare('SELECT minute, channel, played_ms, revision FROM report_minute ORDER BY minute, channel').all()).results;
  const before = await snap();
  assert.equal(before.length, 2);
  for (const at of [mid + 5 * M, mid + 3 * H, mid + 20 * H]) { // 자정 뒤, 영수증 보관(24시간) 안
    assert.equal((await (await handleCollect(post(b), env, at)).json()).status, 'duplicate');
    await runScheduled(env, Math.ceil(at / (15 * M)) * 15 * M);
  }
  assert.deepEqual(await snap(), before);
});

test('E-5 하루 중간 shard 수 변경(1 → 4, 이전 shard 함께 조회): 원장 = 1분 = 15분 합계, 재전송은 중복', async () => {
  const env = makeEnv({ AUDIENCE_SHARDS: '4' });
  env.AUDIENCE_SHARDS = '1'; // 앞 절반: shard 1개(리포트 DB는 별도)
  const sent = []; let expected = 0;
  for (let k = 0; k < 8; k += 1) {
    const b = batch([row(T0 - 6 * H + k * 7 * M, k % 2 ? 'demo_a' : 'demo_b', { played_ms: 1_000 * (k + 1) })]);
    assert.equal(await collect(env, b, T0 - 3 * H), 200); sent.push(b); expected += 1_000 * (k + 1);
  }
  await runScheduled(env, T0 - 3 * H);
  env.AUDIENCE_SHARDS = '4'; env.AUDIENCE_SHARDS_PREV = '1'; // 뒷 절반: shard 4개, 이전 shard 수를 함께 둔다
  for (let k = 0; k < 8; k += 1) {
    const b = batch([row(T0 - 2 * H + k * 11 * M, k % 2 ? 'demo_a' : 'demo_b', { played_ms: 2_000 * (k + 1) })]);
    assert.equal(await collect(env, b, T0), 200); expected += 2_000 * (k + 1);
  }
  for (const b of sent) assert.equal((await (await handleCollect(post(b), env, T0)).json()).status, 'duplicate');
  await runScheduled(env, T0);
  const used = [];
  for (let i = 0; i < 4; i += 1) used.push(await total(env[`AUDIENCE_DB_${i}`], 'minute_rollup', 'minute', ...ALL));
  assert.ok(used.filter((x) => x > 0).length >= 2, `shard 분산 확인: ${used}`);
  assert.equal(await shardTotal(env, 4), expected);
  assert.equal(await total(env.AUDIENCE_REPORT_DB, 'report_minute', 'minute', ...ALL), expected);
  assert.equal(await total(env.AUDIENCE_REPORT_DB, 'report_15m', 'bucket', ...ALL), expected);
});
