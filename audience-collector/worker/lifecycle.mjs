// 보관·파기 정책(docs/b2b/data-lifecycle.md). 정리 작업은 멱등이며, 백업 복원 직후에도 다시 돌려 같은 상태를 만든다.
// D1 Time Travel(유료 30일)은 삭제 뒤에도 백업에 남는다: 실제 잔존 = 아래 보관 기간 + 30일. 고지 문구에 반영해야 한다.
export const RETENTION = {
  batch_receipts: { col: 'received_min', unit: 's', keep: 24 * 3600 },
  minute_rollup: { col: 'minute', unit: 's', keep: 48 * 3600 },
  boundary_rollup: { col: 'updated_at', unit: 'ms', keep: 48 * 3600 },
  ingest_stats: { col: 'minute', unit: 's', keep: 90 * 86400 },
  report_minute: { col: 'minute', unit: 's', keep: 30 * 86400 },
  report_15m: { col: 'bucket', unit: 's', keep: 730 * 86400 },      // 제안값, 법무·계약 승인 대상
  report_boundary: { col: 'merged_at', unit: 'ms', keep: 730 * 86400 },  // 경계 카운터(비개인 합계)
  connection_15m: { col: 'bucket', unit: 's', keep: 730 * 86400 }
};
export const TIME_TRAVEL_DAYS = 30;

export async function purgeAll(db, now, tables = Object.keys(RETENTION)) {
  const out = {};
  for (const t of tables) {
    const r = RETENTION[t];
    const cutoff = r.unit === 'ms' ? now - r.keep * 1000 : Math.floor(now / 1000) - r.keep;
    try {
      const res = await db.prepare(`DELETE FROM ${t} WHERE ${r.col} <= ?1`).bind(cutoff).run();
      out[t] = res.meta ? res.meta.changes : null;
    } catch (e) {
      if (!/no such table/i.test(String(e.message))) throw e; // 리포트 전용 테이블이 없는 shard
      out[t] = 'n/a';
    }
  }
  return out;
}
