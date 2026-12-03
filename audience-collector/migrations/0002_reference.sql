-- 고객 제공 참조 데이터(리포트 DB). 모두 개인정보 없음. 데모에서는 합성 값만 넣는다.

-- 편성 이력: 프로그램 구간. 경계 = 프로그램 시작. 시각은 UTC epoch 초(표시는 KST).
CREATE TABLE IF NOT EXISTS schedule (
  channel TEXT NOT NULL, boundary_id TEXT NOT NULL, starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, title TEXT NOT NULL,
  PRIMARY KEY (channel, boundary_id)
);
CREATE INDEX IF NOT EXISTS idx_schedule_time ON schedule(channel, starts_at);

-- 지연 레지스터(P5 §6.2)
CREATE TABLE IF NOT EXISTS delay_register (
  channel TEXT NOT NULL, platform TEXT NOT NULL, stream_path TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('MEASURED', 'ESTIMATED', 'UNKNOWN')),
  delay_sec REAL, uncertainty_sec REAL, method TEXT, sample_n INTEGER, measured_at TEXT, valid_until TEXT, measured_by TEXT, note TEXT,
  PRIMARY KEY (channel, platform, stream_path)
);

-- 변경 이벤트(P5 §9.1)와 혼재 요인 메모
CREATE TABLE IF NOT EXISTS change_events (
  change_id TEXT PRIMARY KEY, channel TEXT NOT NULL, at INTEGER NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL,
  treated_platform TEXT NOT NULL, control_platform TEXT NOT NULL, window_days INTEGER NOT NULL DEFAULT 14
);
CREATE TABLE IF NOT EXISTS confounders (channel TEXT NOT NULL, at INTEGER NOT NULL, note TEXT NOT NULL);

-- 연결(C0): L1 서버 로그 경로에서만 나오는 값. 15분 단위 연결 초 합.
CREATE TABLE IF NOT EXISTS connection_15m (
  bucket INTEGER NOT NULL, platform TEXT NOT NULL, channel TEXT NOT NULL, connected_ms INTEGER NOT NULL,
  PRIMARY KEY (bucket, platform, channel)
);

-- 서버 로그 대조(P5 §7)
CREATE TABLE IF NOT EXISTS reconciliation (
  rec_id TEXT PRIMARY KEY, channel TEXT NOT NULL, label TEXT NOT NULL, period_from INTEGER NOT NULL, period_to INTEGER NOT NULL,
  sdk_value REAL NOT NULL, server_value REAL NOT NULL, unit TEXT NOT NULL,
  same_population INTEGER NOT NULL, same_period INTEGER NOT NULL, same_definition INTEGER NOT NULL,
  decomposition TEXT NOT NULL, note TEXT
);

-- 도입 경로 비교(S7): 같은 합성 세션을 L1/L2/L3로 계산한 결과
CREATE TABLE IF NOT EXISTS path_compare (
  channel TEXT NOT NULL, question TEXT NOT NULL, path TEXT NOT NULL, value TEXT NOT NULL, label TEXT NOT NULL, caveat TEXT NOT NULL,
  PRIMARY KEY (channel, question, path)
);
