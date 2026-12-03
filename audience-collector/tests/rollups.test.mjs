import test from 'node:test';
import assert from 'node:assert/strict';
import { verify } from '../../scripts/verify-audience-rollups.mjs';
import { generate } from '../../scripts/generate-audience-fixtures.mjs';

test('fixture 원장 = 1분·15분·일 집계 (shard 1·4, 순서 섞기·30% 중복 재전송·merge 재실행)', async () => {
  for (const shards of [1, 4]) {
    const r = await verify({ shards });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.outcomes['200:accepted'], r.batches);
  }
});

test('fixture는 결정적이고 demo_ id만 쓴다', () => {
  const a = generate({ seed: 3, sessions: 10, hours: 1 });
  const b = generate({ seed: 3, sessions: 10, hours: 1 });
  assert.deepEqual(a, b);
  for (const x of a.batches) {
    assert.match(x.source_id, /^demo_/);
    for (const r of x.rows) assert.match(r.channel, /^demo_/);
  }
});
