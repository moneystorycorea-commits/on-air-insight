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

// 채널 단위 파기(계약 종료·권리 철회·삭제 요청). 채널 열이 있는 모든 테이블에서 지운다. 영수증에는 채널이 없고 24시간 뒤 지워진다.
// 파기 대상 목록은 D1 밖 설정(AUDIENCE_PURGED_CHANNELS)에 두므로, D1을 Time Travel로 되돌려도 다음 정기 작업이 다시 지운다.
export const CHANNEL_TABLES = ['minute_rollup', 'boundary_rollup', 'report_minute', 'report_15m', 'report_boundary', 'connection_15m', 'schedule', 'delay_register', 'change_events', 'confounders', 'reconciliation', 'path_compare'];
export async function purgeChannels(db, channels) {
  const out = {};
  if (!channels.length) return out;
  for (const t of CHANNEL_TABLES) {
    try {
      const r = await db.prepare(`DELETE FROM ${t} WHERE channel IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(channels)).run();
      out[t] = r.meta ? r.meta.changes : null;
    } catch (e) {
      if (!/no such table/i.test(String(e.message))) throw e;
      out[t] = 'n/a';
    }
  }
  return out;
}
