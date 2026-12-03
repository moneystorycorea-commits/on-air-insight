-- Audience collector (On-Air Insight) schema v3.1 — 가상 데이터 단계. 수집 shard와 리포트 DB가 같은 스키마를 쓴다.
-- 원칙(docs/b2b/data-lifecycle.md): D1에는 개인정보를 포함하지 않는 집계 중심. 원문 payload·IP·UA·사용자/기기 ID 없음.
-- D1 Time Travel(유료 30일)로 삭제 뒤에도 백업에 남으므로, 짧게 둘 값(영수증)은 키 해시로만 저장한다.

-- 배치 영수증: 중복 수신 판정용. batch_id 원문 대신 HMAC(수신 키, batch_id)만 저장한다(키 폐기 시 백업 속 값도 연결 불가).
-- 시각은 분 단위로 낮춘다. 보관 24시간(정리 작업이 삭제).
CREATE TABLE IF NOT EXISTS batch_receipts (
  receipt_key  TEXT PRIMARY KEY,     -- HMAC-SHA256(AUDIENCE_RECEIPT_KEY, batch_id)
  source_id    TEXT NOT NULL,
  payload_hash TEXT NOT NULL,        -- HMAC-SHA256(같은 키, 정규화 payload)
  received_min INTEGER NOT NULL      -- epoch 초, 분 단위 절사
);
CREATE INDEX IF NOT EXISTS idx_receipts_received ON batch_receipts(received_min);

-- 분 집계(증분). client는 브라우저 계열 등 거친 값만(chrome/safari/firefox/samsung/app/other/unknown).
CREATE TABLE IF NOT EXISTS minute_rollup (
  minute INTEGER NOT NULL, source_id TEXT NOT NULL, platform TEXT NOT NULL, client TEXT NOT NULL, channel TEXT NOT NULL,
  played_ms INTEGER NOT NULL DEFAULT 0, muted_ms INTEGER NOT NULL DEFAULT 0, idle_long_ms INTEGER NOT NULL DEFAULT 0,
  buffering_ms INTEGER NOT NULL DEFAULT 0, starts INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
  qualified5 INTEGER NOT NULL DEFAULT 0, stops INTEGER NOT NULL DEFAULT 0,
  fs0 INTEGER NOT NULL DEFAULT 0, fs1 INTEGER NOT NULL DEFAULT 0, fs2 INTEGER NOT NULL DEFAULT 0, fs3 INTEGER NOT NULL DEFAULT 0,
  fs4 INTEGER NOT NULL DEFAULT 0, fs5 INTEGER NOT NULL DEFAULT 0, fs6 INTEGER NOT NULL DEFAULT 0, fs7 INTEGER NOT NULL DEFAULT 0,
  reconnect_attempts INTEGER NOT NULL DEFAULT 0, reconnect_ok INTEGER NOT NULL DEFAULT 0,
  batches INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
  PRIMARY KEY (minute, source_id, platform, client, channel)
);

-- 편성 경계 카운터(증분). 기기 안에서 판정한 건수 합계만. boundary_id는 고객 승인 시각표의 id.
CREATE TABLE IF NOT EXISTS boundary_rollup (
  boundary_id TEXT NOT NULL, source_id TEXT NOT NULL, platform TEXT NOT NULL, channel TEXT NOT NULL,
  pre INTEGER NOT NULL DEFAULT 0, retained5 INTEGER NOT NULL DEFAULT 0, joined5 INTEGER NOT NULL DEFAULT 0, truncated INTEGER NOT NULL DEFAULT 0,
  batches INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
  PRIMARY KEY (boundary_id, source_id, platform, channel)
);

-- 리포트 DB: shard 합산(절대값 upsert). 재실행해도 같은 값.
CREATE TABLE IF NOT EXISTS report_minute (
  minute INTEGER NOT NULL, source_id TEXT NOT NULL, platform TEXT NOT NULL, client TEXT NOT NULL, channel TEXT NOT NULL,
  played_ms INTEGER NOT NULL, muted_ms INTEGER NOT NULL, idle_long_ms INTEGER NOT NULL, buffering_ms INTEGER NOT NULL,
  starts INTEGER NOT NULL, attempts INTEGER NOT NULL, qualified5 INTEGER NOT NULL, stops INTEGER NOT NULL,
  fs0 INTEGER NOT NULL, fs1 INTEGER NOT NULL, fs2 INTEGER NOT NULL, fs3 INTEGER NOT NULL, fs4 INTEGER NOT NULL, fs5 INTEGER NOT NULL, fs6 INTEGER NOT NULL, fs7 INTEGER NOT NULL,
  reconnect_attempts INTEGER NOT NULL, reconnect_ok INTEGER NOT NULL,
  batches INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1, merged_at INTEGER NOT NULL,
  PRIMARY KEY (minute, source_id, platform, client, channel)
);
CREATE TABLE IF NOT EXISTS report_15m (
  bucket INTEGER NOT NULL, source_id TEXT NOT NULL, platform TEXT NOT NULL, client TEXT NOT NULL, channel TEXT NOT NULL,
  played_ms INTEGER NOT NULL, muted_ms INTEGER NOT NULL, idle_long_ms INTEGER NOT NULL, buffering_ms INTEGER NOT NULL,
  starts INTEGER NOT NULL, attempts INTEGER NOT NULL, qualified5 INTEGER NOT NULL, stops INTEGER NOT NULL,
  fs0 INTEGER NOT NULL, fs1 INTEGER NOT NULL, fs2 INTEGER NOT NULL, fs3 INTEGER NOT NULL, fs4 INTEGER NOT NULL, fs5 INTEGER NOT NULL, fs6 INTEGER NOT NULL, fs7 INTEGER NOT NULL,
  reconnect_attempts INTEGER NOT NULL, reconnect_ok INTEGER NOT NULL,
  batches INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1, merged_at INTEGER NOT NULL,
  PRIMARY KEY (bucket, source_id, platform, client, channel)
);
CREATE TABLE IF NOT EXISTS report_boundary (
  boundary_id TEXT NOT NULL, source_id TEXT NOT NULL, platform TEXT NOT NULL, channel TEXT NOT NULL,
  pre INTEGER NOT NULL, retained5 INTEGER NOT NULL, joined5 INTEGER NOT NULL, truncated INTEGER NOT NULL,
  batches INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1, merged_at INTEGER NOT NULL,
  PRIMARY KEY (boundary_id, source_id, platform, channel)
);
CREATE TABLE IF NOT EXISTS merge_state (
  name TEXT PRIMARY KEY, watermark_minute INTEGER NOT NULL, last_run_at INTEGER NOT NULL,
  last_window_from INTEGER NOT NULL, last_window_to INTEGER NOT NULL
);
-- 수신 품질 카운터(운영 지표, 개인 정보 없음). source별로 나눠 고객 간 통계가 섞이지 않게 한다.
CREATE TABLE IF NOT EXISTS ingest_stats (
  minute INTEGER NOT NULL, source_id TEXT NOT NULL, outcome TEXT NOT NULL, n INTEGER NOT NULL,
  PRIMARY KEY (minute, source_id, outcome)
);
-- merge 직전 shard 상태 점검 결과. 하나라도 빠지거나 실패하면 merge하지 않는다(부분 집계 공개 방지).
CREATE TABLE IF NOT EXISTS merge_health (
  name TEXT PRIMARY KEY, ok INTEGER NOT NULL, checked_at INTEGER NOT NULL,
  expected INTEGER NOT NULL, healthy INTEGER NOT NULL, detail TEXT NOT NULL
);
