// shard 증분 집계 → 리포트 DB 절대값 upsert. 같은 창을 몇 번 재실행해도 결과가 같다(idempotent).
// late 데이터: 창을 다시 돌리면 값이 바뀌고 revision이 올라간다. watermark 이전은 확정본.
import { MINUTE_FIELDS, BOUNDARY_FIELDS } from './ingest.mjs';

const MFIELDS = [...MINUTE_FIELDS, 'batches'];
const BFIELDS = [...BOUNDARY_FIELDS, 'batches'];

// 값이 같은 셀은 건드리지 않는다(DO UPDATE ... WHERE). late window 재합산이 매 회차 창 전체를 다시 쓰면
// D1 rows_written이 셀 수 × 회차로 커진다(부하 측정 2026-12-04). 값이 바뀐 셀만 revision을 올리고 merged_at을 갱신한다.
function upsertAbs(table, keys, fields) {
  const cols = [...keys, ...fields, 'merged_at'];
  const ph = cols.map((_, i) => `?${i + 1}`).join(', ');
  const changed = fields.map((f) => `${table}.${f} != excluded.${f}`).join(' OR ');
  return `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${ph})
ON CONFLICT (${keys.join(', ')}) DO UPDATE SET ${fields.map((f) => `${f} = excluded.${f}`).join(', ')},
  revision = ${table}.revision + 1, merged_at = excluded.merged_at
WHERE ${changed}`;
}

function addInto(map, key, base, r, fields) {
  const cur = map.get(key) || { ...base, ...Object.fromEntries(fields.map((f) => [f, 0])) };
  for (const f of fields) cur[f] += r[f];
  map.set(key, cur);
}

export async function mergeWindow({ shards, report, from, to, now, lateWindowSec }) {
  if (from % 900 !== 0 || to % 900 !== 0 || to <= from) throw new Error('window must align to 15 minutes');
  const minute = new Map(); const q15 = new Map(); const bnd = new Map();
  for (const db of shards) {
    const { results } = await db.prepare(`SELECT minute, source_id, platform, client, channel, ${MFIELDS.join(', ')} FROM minute_rollup WHERE minute >= ?1 AND minute < ?2`).bind(from, to).all();
    for (const r of results || []) {
      addInto(minute, `${r.minute}|${r.source_id}|${r.platform}|${r.client}|${r.channel}`, { minute: r.minute, source_id: r.source_id, platform: r.platform, client: r.client, channel: r.channel }, r, MFIELDS);
      const bucket = Math.floor(r.minute / 900) * 900;
      addInto(q15, `${bucket}|${r.source_id}|${r.platform}|${r.client}|${r.channel}`, { bucket, source_id: r.source_id, platform: r.platform, client: r.client, channel: r.channel }, r, MFIELDS);
    }
    // 경계 카운터: late window 안에서 갱신된 경계만 다시 합산(그 밖은 이미 확정되어 리포트에 있음)
    const b = await db.prepare(`SELECT boundary_id, source_id, platform, channel, ${BFIELDS.join(', ')} FROM boundary_rollup WHERE updated_at >= ?1`).bind(now - (lateWindowSec + 3600) * 1000).all();
    for (const r of b.results || []) addInto(bnd, `${r.boundary_id}|${r.source_id}|${r.platform}|${r.channel}`, { boundary_id: r.boundary_id, source_id: r.source_id, platform: r.platform, channel: r.channel }, r, BFIELDS);
  }
  const s1 = upsertAbs('report_minute', ['minute', 'source_id', 'platform', 'client', 'channel'], MFIELDS);
  const s15 = upsertAbs('report_15m', ['bucket', 'source_id', 'platform', 'client', 'channel'], MFIELDS);
  const sb = upsertAbs('report_boundary', ['boundary_id', 'source_id', 'platform', 'channel'], BFIELDS);
  const stmts = [
    ...[...minute.values()].map((r) => report.prepare(s1).bind(r.minute, r.source_id, r.platform, r.client, r.channel, ...MFIELDS.map((f) => r[f]), now)),
    ...[...q15.values()].map((r) => report.prepare(s15).bind(r.bucket, r.source_id, r.platform, r.client, r.channel, ...MFIELDS.map((f) => r[f]), now)),
    ...[...bnd.values()].map((r) => report.prepare(sb).bind(r.boundary_id, r.source_id, r.platform, r.channel, ...BFIELDS.map((f) => r[f]), now))
  ];
  const watermark = Math.min(to, Math.floor((now / 1000 - lateWindowSec) / 60) * 60);
  stmts.push(report.prepare(`INSERT INTO merge_state (name, watermark_minute, last_run_at, last_window_from, last_window_to) VALUES ('rollup', ?1, ?2, ?3, ?4)
ON CONFLICT (name) DO UPDATE SET watermark_minute = MAX(merge_state.watermark_minute, excluded.watermark_minute), last_run_at = excluded.last_run_at, last_window_from = excluded.last_window_from, last_window_to = excluded.last_window_to`).bind(watermark, now, from, to));
  // D1 batch는 문 개수 제한이 있으므로 나눠 보낸다(각 묶음은 절대값 upsert라 부분 실패 후 재실행해도 안전)
  for (let i = 0; i < stmts.length; i += 50) await report.batch(stmts.slice(i, i + 50));
  return { minuteRows: minute.size, q15Rows: q15.size, boundaryRows: bnd.size, watermark };
}
