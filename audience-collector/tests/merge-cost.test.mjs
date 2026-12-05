// merge 재실행 비용 회귀 테스트: 값이 같은 셀은 다시 쓰지 않는다(부하 측정 2026-12-04에서 발견).
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCollect, runScheduled } from '../worker/index.mjs';
import { makeEnv, row, batch, post, NOW } from './helpers.mjs';

const T = NOW - 10 * 60_000;
const cell = (env) => env.AUDIENCE_DB_0.prepare("SELECT played_ms, revision, merged_at FROM report_minute WHERE channel = 'demo_a'").first();
const q15 = (env) => env.AUDIENCE_DB_0.prepare("SELECT played_ms, revision, merged_at FROM report_15m WHERE channel = 'demo_a'").first();

test('merge 재실행: 변화 없는 셀은 그대로, 바뀐 셀만 revision·merged_at 갱신', async () => {
  const env = makeEnv();
  assert.equal((await handleCollect(post(batch([row(T, 'demo_a')])), env, NOW)).status, 200);
  await runScheduled(env, NOW);
  const a = await cell(env); const a15 = await q15(env);
  assert.deepEqual([a.played_ms, a.revision, a.merged_at], [30000, 1, NOW]);

  await runScheduled(env, NOW + 900_000); // 데이터 변화 없음
  assert.deepEqual(await cell(env), a);
  assert.deepEqual(await q15(env), a15);

  assert.equal((await handleCollect(post(batch([row(T, 'demo_a')])), env, NOW + 900_000)).status, 200);
  await runScheduled(env, NOW + 1_800_000);
  const c = await cell(env);
  assert.deepEqual([c.played_ms, c.revision, c.merged_at], [60000, 2, NOW + 1_800_000]);
  assert.equal((await q15(env)).revision, 2);
});
