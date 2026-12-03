// D1 보관·파기(docs/b2b/data-lifecycle.md): 영수증은 키 해시만, 경계 카운터 수신·합산, 파기 멱등성, 백업 복원 뒤 재파기.
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCollect, runScheduled } from '../worker/index.mjs';
import { RETENTION, TIME_TRAVEL_DAYS, purgeAll } from '../worker/lifecycle.mjs';
import { LATE_WINDOW_MS } from '../worker/validate.mjs';
import { makeEnv, post, batch, row, NOW } from './helpers.mjs';

const T = NOW - 5 * 60_000;
const dump = (db) => {
  const out = {};
  for (const { name } of db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) out[name] = db.raw.prepare(`SELECT * FROM ${name}`).all().map((r) => ({ ...r }));
  return out;
};

test('영수증에는 batch_id 원문이 없다(HMAC 키 해시만, 분 단위 시각)', async () => {
  const env = makeEnv();
  const b = batch([row(T, 'demo_a')]);
  assert.equal((await handleCollect(post(b), env, NOW)).status, 200);
  const all = JSON.stringify(dump(env.AUDIENCE_DB_0));
  assert.ok(!all.includes(b.batch_id));
  const rec = env.AUDIENCE_DB_0.raw.prepare('SELECT * FROM batch_receipts').get();
  assert.match(rec.receipt_key, /^[0-9a-f]{64}$/);
  assert.equal(rec.received_min % 60, 0);
  // 키가 없거나 짧으면 쓰지 않는다(fail closed)
  const nokey = makeEnv({ AUDIENCE_RECEIPT_KEY: 'short' });
  assert.equal((await handleCollect(post(batch([row(T, 'demo_a')])), nokey, NOW)).status, 503);
});

test('경계 카운터는 비개인 합계로만 수신·합산되고, 재전송은 한 번만 반영된다', async () => {
  const env = makeEnv();
  const bnd = (o) => ({ boundary_id: 'demo_a:2026-12-01T08:00', channel: 'demo_a', pre: 1, retained5: 1, joined5: 0, truncated: 0, ...o });
  const b1 = batch([], { boundaries: [bnd()] });
  const b2 = batch([], { boundaries: [bnd({ retained5: 0 })] });
  const b3 = batch([], { boundaries: [bnd({ pre: 0, retained5: 0, joined5: 1 })] });
  for (const b of [b1, b1, b2, b3]) assert.equal((await handleCollect(post(b), env, NOW)).status, 200);
  await runScheduled(env, NOW);
  const r = env.AUDIENCE_DB_0.raw.prepare('SELECT pre, retained5, joined5 FROM report_boundary').get();
  assert.deepEqual({ ...r }, { pre: 2, retained5: 1, joined5: 1 });
  const bad = batch([], { boundaries: [bnd({ boundary_id: 'demo_b:2026-12-01T08:00' })] });
  assert.equal((await handleCollect(post(bad), env, NOW)).status, 400); // 채널 접두어 불일치
  const bad2 = batch([], { boundaries: [bnd({ retained5: 1, pre: 0, joined5: 1 })] });
  assert.equal((await handleCollect(post(bad2), env, NOW)).status, 400);
});

test('파기는 멱등이고, Time Travel 복원 뒤 다시 돌리면 같은 상태가 된다', async () => {
  const env = makeEnv();
  for (let i = 0; i < 3; i += 1) await handleCollect(post(batch([row(T - i * 60_000, 'demo_a')])), env, NOW);
  await runScheduled(env, NOW);
  const db = env.AUDIENCE_DB_0;
  const before = dump(db);
  assert.ok(before.batch_receipts.length === 3 && before.minute_rollup.length === 3);
  const later = NOW + 49 * 3600_000; // 영수증 24h·분 집계 48h 경과
  const r1 = await purgeAll(db, later);
  assert.equal(r1.batch_receipts, 3); assert.equal(r1.minute_rollup, 3);
  const after = dump(db);
  assert.equal((await purgeAll(db, later)).batch_receipts, 0); // 멱등
  // 복원(Time Travel로 파기 전 시점 되돌림)을 흉내: 지운 행을 다시 넣는다
  for (const t of ['batch_receipts', 'minute_rollup']) for (const r of before[t]) db.raw.prepare(`INSERT OR REPLACE INTO ${t} (${Object.keys(r).join(',')}) VALUES (${Object.keys(r).map(() => '?').join(',')})`).run(...Object.values(r));
  await purgeAll(db, later);
  assert.deepEqual(dump(db).batch_receipts, after.batch_receipts);
  assert.deepEqual(dump(db).minute_rollup, after.minute_rollup);
  assert.deepEqual(dump(db).report_15m, after.report_15m); // 15분 집계(장기 보관 대상)는 남는다
});

test('보관 정책 불변식: 지연 허용 창 < 영수증 보관, 모든 테이블에 보관 기간이 있다', () => {
  assert.ok(LATE_WINDOW_MS < RETENTION.batch_receipts.keep * 1000);
  assert.equal(TIME_TRAVEL_DAYS, 30);
  for (const t of ['batch_receipts', 'minute_rollup', 'boundary_rollup', 'report_minute', 'report_15m', 'report_boundary', 'connection_15m', 'ingest_stats']) assert.ok(RETENTION[t], t);
});

test('D1 스키마에 사용자·기기·IP·세션 식별 열이 없다', () => {
  const db = makeEnv().AUDIENCE_DB_0;
  const cols = [];
  for (const { name } of db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) for (const c of db.raw.prepare(`PRAGMA table_info(${name})`).all()) cols.push(`${name}.${c.name}`);
  assert.deepEqual(cols.filter((c) => /user|device|\bip\b|_ip$|session|ua$|agent|email|phone/i.test(c)), []);
});
