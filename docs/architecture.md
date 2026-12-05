# 아키텍처 (v3, G1 · On-Air Insight 가상 데이터 데모)

```text
[플레이어] audience-sdk
  meter: media progress + 단조 시계 → (UTC 분, 채널) 행
  batcher: 2분마다 닫힌 분, 종료·전환·이탈 시 전체 flush / 32행·16KiB / batch_id(UUID v4) 재시도만 재사용 / 메모리 큐
        │ POST /v3/collect (JSON)
        ▼
[audience-collector Worker]
  flag·DEMO_MODE 확인 → 스키마·허용목록·권리만료·시간창·합계 검증 → Origin(필요조건) / HMAC(서버 source)
  shard = FNV1a(source_id:batch_id) mod N   (같은 배치 → 같은 shard)
  권리 플래그(collection) · 채널 즉시 차단(AUDIENCE_BLOCKED_CHANNELS) · 플랫폼 제한
  D1 batch(): INSERT batch_receipts(HMAC 키) + UPSERT minute_rollup + UPSERT boundary_rollup   ← 단일 트랜잭션
        │ cron(15분)
        ▼
  merge: shard 합 → report_minute / report_15m / report_boundary (절대값 upsert, revision, watermark) → purgeAll(lifecycle.mjs)
        │
        ▼
  GET /api/v3/reports/{overview,programs,qoe,diagnostics,compare,quality,paths,governance,live,switches,campaigns}  (insight.mjs)
  JWT(데모 HS256 → 운영 Access RS256) · 토큰 tenant의 (source, channel)만 · dashboard 권리 · 희소 셀 숨김 · no-store

[L2 BYO-events] audience-byo/src/convert.mjs: 고객 GA4형 추출본 → 매핑된 필드만 읽어 분 집계 + 경계 근사 (장기 ID 버림)
[합성 시나리오] scripts/generate-onair-scenario.mjs → 리포트 DB(2 테넌트, 35일)
        │
        ▼
[analytics-pwa] 앱 셸만 SW 캐시, DEMO 배너 고정
```

## 중복·원자성 설계와 검증

- **근거**: Cloudflare D1 Worker API — "If a statement fails or D1 cannot commit the transaction, none of the changes in the batch take effect." (확인 2026-12-03, https://developers.cloudflare.com/d1/worker-api/d1-database/)
- **방식**: 영수증 INSERT를 batch 첫 문으로 둔다. 같은 `batch_id` 재수신은 PK 위반 → 전체 롤백 → 집계 증가 0. 그 뒤 해시 비교로 `duplicate`(200) / `mismatch`(409)를 구분한다. 트리거는 쓰지 않는다.
- **검증**: `scripts/verify-audience-d1-local.mjs`로 실제 workerd + 로컬 D1(Miniflare 4)에서 롤백·동시 10회·mismatch·merge→리포트를 확인(5/5 PASS, 2026-12-03). 원격 D1(Cloudflare 계정)에서는 **미검증**(리소스 생성 승인 필요).
- **불변식**: late window(23h) < 영수증 TTL(24h). 영수증이 지워진 뒤의 재전송은 시간창 밖이라 stale(422)로 거부되어 이중 집계가 불가능하다(테스트 있음).
- **merge 창**: 시작 = 지난 merge 시각 − late window(최대 24시간까지 거슬러 감), 끝 = 다음 15분 격자. 지난 merge 뒤에 수락된 행의 분은 모두 창 안이므로 cron이 늦거나 건너뛰어도 원장과 리포트가 어긋나지 않는다. 불변식: 거슬러 가는 폭 + late window(47h) < shard 분 집계 보관(48h) (`edges.test.mjs` E-3a·E-3c)
- **merge**: shard 분 집계를 읽어 합산 후 절대값 upsert. 재실행해도 같은 값, late 데이터로 값이 바뀌면 `revision`+1. `watermark_minute` 이전은 확정본.

## 저장하지 않는 것

원문 payload, IP, User-Agent, 국가, 기기 식별값, 사용자 ID, 연속 시청 경로, batch_id 원문. 영수증은 HMAC 키 해시만 24시간. D1 Time Travel 30일 잔존과 파기 절차는 [data-lifecycle.md](data-lifecycle.md).

## 의도적으로 하지 않은 것 (후속)

- 고객 앱(웹·Android)에 SDK 연결 — 법무·사업주·고객 승인 후. Android는 Media3 `isPlaying`/position 어댑터를 네이티브에서 구현하고 WebView 이중 기록을 막아야 함.
- Cloudflare Access RS256/JWKS 검증, Rate Limiting 바인딩, 원격 D1/Queue 생성.
- 채널 전환 집계, 공식 광고 로그 결합, 1분 Live 화면(NOT_AVAILABLE 유지).
- P5 §8의 별도 Cloudflare 계정: 저장소는 분리 완료(2026-12-03, 이 저장소). 계정·리소스 생성은 승인 대상.
- 기기 내 지속 큐(IndexedDB) — 승인 전 금지.

## G1 최종 안정화 (2026-12-03)

| 항목 | 구현 | 테스트 |
|---|---|---|
| DEMO·포털 AND | `handleReport`: `DEMO_MODE`와 `AUDIENCE_PARTNER_PORTAL_ENABLED`가 모두 true일 때만 | `stabilization.test.mjs` |
| 품질 통계 격리 | `ingest_stats`에 `source_id`. 고객은 자기 source만, 귀속 불명은 `_unattributed`(관리자 전용) | 같음 |
| (source, channel) 조합 범위 | `tenantScope`가 허용 조합 목록을 만들고 모든 리포트 SQL이 조합으로 거른다 | 같음 |
| shard 점검·부분 집계 방지 | `checkShards`: 설정된 shard가 모두 응답해야 merge. 아니면 건너뛰고 `merge_health`에 기록, 화면 경고 | 같음 |
| 시작 성공률 기간 경계 | SDK가 시작을 시도한 분에 기록(시도 1 ↔ 시작 최대 1, 같은 버킷) | `concurrency.test.mjs` |
| 전송·철회·재동의 경합 | 전송 루프 직렬화, 철회 epoch로 늦게 온 결과 무시, final flush가 진행 중 루프 뒤를 기다림 | 같음 |
| 수신 시점 권리·경계 시간 | 측정 시각과 수신 시각 모두 권리 유효. 경계는 τ+5분 뒤에만 확정, late window 밖 거부 | `stabilization.test.mjs` |
| 키 회전·shard 수 변경 | `AUDIENCE_RECEIPT_KEY_PREV`, `AUDIENCE_SHARDS_PREV`로 이전 조합의 영수증을 먼저 조회 | 같음 |
| 재연결 지표 | SDK 미수집 → `NOT_AVAILABLE`(0 표시 금지), 합성 시나리오에서도 만들지 않음 | 같음 |
| 계약 종료 파기 | `AUDIENCE_PURGED_CHANNELS`(D1 밖 설정) → 매 회차 `purgeChannels`. 복원 뒤에도 다시 지움 | 같음 |
