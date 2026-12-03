// 배치 수신: 영수증 INSERT + 분 집계·경계 카운터 증가를 D1 batch() 하나(단일 트랜잭션)로 처리한다.
// - 새 배치: 모두 반영. 같은 batch_id 재수신: 영수증 PK 위반으로 batch 전체 롤백 → 증가 0.
//   해시가 같으면 duplicate(200), 다르면 mismatch(409).
// - 영수증에는 batch_id 원문 대신 HMAC(수신 키, batch_id)만 둔다. 수신 키를 교체·폐기하면 D1 Time Travel 백업에 남은
//   영수증도 batch_id와 다시 연결할 수 없다(docs/b2b/data-lifecycle.md).
// 근거: Cloudflare D1 Worker API — "If a statement fails or D1 cannot commit the transaction, none of the changes in the batch take effect."
import { canonical, hmacHex } from './validate.mjs';

export const FS_COLS = ['fs0', 'fs1', 'fs2', 'fs3', 'fs4', 'fs5', 'fs6', 'fs7'];
export const MINUTE_FIELDS = ['played_ms', 'muted_ms', 'idle_long_ms', 'buffering_ms', 'starts', 'attempts', 'qualified5', 'stops', ...FS_COLS, 'reconnect_attempts', 'reconnect_ok'];
export const BOUNDARY_FIELDS = ['pre', 'retained5', 'joined5', 'truncated'];

const upsertInc = (table, keys, fields) => {
  const cols = [...keys, ...fields, 'batches', 'updated_at'];
  const ph = cols.map((c, i) => (c === 'batches' ? '1' : `?${i + 1 - (cols.indexOf('batches') < i ? 1 : 0)}`));
  return `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${ph.join(', ')})
ON CONFLICT (${keys.join(', ')}) DO UPDATE SET ${fields.map((f) => `${f} = ${f} + excluded.${f}`).join(', ')}, batches = batches + 1, updated_at = excluded.updated_at`;
};
const MINUTE_KEYS = ['minute', 'source_id', 'platform', 'client', 'channel'];
const BOUNDARY_KEYS = ['boundary_id', 'source_id', 'platform', 'channel'];
export const ROLLUP_SQL = upsertInc('minute_rollup', MINUTE_KEYS, MINUTE_FIELDS);
export const BOUNDARY_SQL = upsertInc('boundary_rollup', BOUNDARY_KEYS, BOUNDARY_FIELDS);

const isConstraintError = (e) => /UNIQUE|PRIMARY KEY|constraint/i.test(String(e && (e.message || e)));

export async function ingestBatch(db, body, { now, receiptKey }) {
  if (!receiptKey || receiptKey.length < 32) return { status: 503, outcome: 'receipt_key_missing' };
  const rk = await hmacHex(receiptKey, body.batch_id);
  const hash = await hmacHex(receiptKey, canonical(body));
  const client = body.client || 'unknown';
  const stmts = [
    db.prepare('INSERT INTO batch_receipts (receipt_key, source_id, payload_hash, received_min) VALUES (?1, ?2, ?3, ?4)')
      .bind(rk, body.source_id, hash, Math.floor(now / 60_000) * 60),
    ...body.rows.map((r) => {
      const fs = r.fs_hist || [0, 0, 0, 0, 0, 0, 0, 0];
      return db.prepare(ROLLUP_SQL).bind(r.minute, body.source_id, body.platform, client, r.channel,
        r.played_ms, r.muted_ms, r.idle_long_ms || 0, r.buffering_ms, r.starts, r.attempts, r.qualified5, r.stops, ...fs, 0, 0, now);
    }),
    ...(body.boundaries || []).map((b) => db.prepare(BOUNDARY_SQL).bind(b.boundary_id, body.source_id, body.platform, b.channel,
      b.pre, b.retained5, b.joined5, b.truncated, now))
  ];
  try {
    await db.batch(stmts);
    return { status: 200, outcome: 'accepted' };
  } catch (e) {
    if (!isConstraintError(e)) return { status: 503, outcome: 'db_error' }; // 재시도 가능
    const prev = await db.prepare('SELECT payload_hash FROM batch_receipts WHERE receipt_key = ?1').bind(rk).first();
    if (!prev) return { status: 503, outcome: 'db_error' };
    if (prev.payload_hash === hash) return { status: 200, outcome: 'duplicate' };
    return { status: 409, outcome: 'mismatch' };
  }
}

export async function countOutcome(db, outcome, now) {
  try {
    await db.prepare('INSERT INTO ingest_stats (minute, outcome, n) VALUES (?1, ?2, 1) ON CONFLICT (minute, outcome) DO UPDATE SET n = n + 1')
      .bind(Math.floor(now / 60_000) * 60, outcome).run();
  } catch (e) { /* 운영 카운터 실패는 응답에 영향 없음 */ }
}
