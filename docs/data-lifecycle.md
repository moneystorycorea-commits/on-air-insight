# 데이터 수명주기와 D1 Time Travel (On-Air Insight, 가상 데이터 단계)

**상태: 설계·로컬 검증. 실데이터·원격 D1 없음.** 법무 06 B(“D1은 비개인 집계 중심”)와 09 §5.2를 코드로 옮긴 내용이다.

## 1. D1에 두는 것과 두지 않는 것

| 구분 | 테이블 | 내용 | 개인 연결 가능성 |
|---|---|---|---|
| 수신 영수증 | `batch_receipts` | `receipt_key` = HMAC-SHA256(수신 키, batch_id), `payload_hash`(같은 키 HMAC), `source_id`, 분 단위 수신 시각 | batch_id 원문 없음. 키를 폐기하면 백업 속 값도 다시 계산·대조할 수 없다 |
| 분 집계(shard) | `minute_rollup`, `boundary_rollup` | (분, source, platform, 브라우저 계열, channel)별 합계, 경계별 pre/retained5/joined5/truncated 건수 | 없음(합계) |
| 리포트 | `report_minute`, `report_15m`, `report_boundary`, `connection_15m` | shard 합산 결과 | 없음(합계) |
| 참조 | `schedule`, `delay_register`, `change_events`, `confounders`, `reconciliation`, `path_compare` | 고객 편성·지연·변경 이력, 대조 결과 | 없음 |
| 운영 | `ingest_stats`, `merge_state` | 결과별 건수, watermark | 없음 |

두지 않는 것: 원문 payload, IP, User-Agent 원문, 사용자·기기·광고 ID, 세션 ID, 쿠키, 연속 재생 경로. `audience-collector/tests/lifecycle.test.mjs`가 스키마에 `user/device/ip/session/agent/email/phone` 열이 없음을 확인한다.

## 2. 보관 기간과 Time Travel 잔존

Cloudflare D1 Time Travel은 유료 플랜에서 30일간 어느 시점으로든 복원할 수 있게 하며 끌 수 없다. 그래서 행을 지워도 **최대 30일은 백업에 남는다**. 고지·파기 문구는 “보관 기간 + 30일”로 쓴다.

| 테이블 | 보관(코드 `lifecycle.mjs`) | 백업 잔존 포함 최대 | 비고 |
|---|---|---|---|
| batch_receipts | 24시간 | 31일 | 지연 허용 창 23시간 < 24시간 (불변식 테스트) |
| minute_rollup, boundary_rollup | 48시간 | 32일 | merge 뒤 불필요 |
| report_minute | 30일 | 60일 | |
| ingest_stats | 90일 | 120일 | |
| report_15m, report_boundary, connection_15m | 730일 (제안) | 760일 | 계약·법무 승인 대상 |

## 3. 파기 절차

1. 15분 크론: merge → `purgeAll()`이 테이블별로 `DELETE … WHERE 기준열 <= cutoff`. 멱등이다.
2. **복원 뒤 재파기**: Time Travel로 과거 시점을 복원하면 이미 지운 행이 돌아온다. 복원 작업 절차의 마지막 단계로 `purgeAll()`을 즉시 한 번 실행한다. 테스트는 “지운 행을 다시 넣고 재실행 → 파기 직후 상태와 동일”을 확인한다.
3. 영수증 키 회전: `AUDIENCE_RECEIPT_KEY`를 바꾸고 이전 키를 폐기하면, 백업에 남은 `receipt_key`는 어떤 batch_id와도 다시 대조할 수 없다(crypto-shredding). 회전 시 24시간 동안은 중복 판정이 새 키로만 되므로, 회전은 지연 허용 창(23시간)이 지난 뒤 이전 키를 지우는 순서로 한다. 이전 키 병행 조회(`AUDIENCE_RECEIPT_KEY_PREV`)를 구현했다: 전환 기간에는 이전 키 영수증도 먼저 찾아 duplicate/mismatch를 판정한다. shard 수를 바꿀 때도 `AUDIENCE_SHARDS_PREV`로 같은 방식을 쓴다.
4. 계약 종료·고객 요청에 의한 채널 데이터 삭제: 채널을 `AUDIENCE_PURGED_CHANNELS`에 넣으면 정기 작업이 채널 열이 있는 모든 테이블(`lifecycle.mjs` `CHANNEL_TABLES`)에서 지우고, 수집·리포트도 닫힌다. 이 목록은 D1 밖 설정이라 Time Travel 복원 뒤에도 다음 회차가 다시 지운다(테스트 있음). 30일 Time Travel 잔존은 서면으로 알린다. 계약 종료 후 집계 사용(`post_term_aggregate_use`)이 ALLOWED가 아니면 같은 절차를 따른다.

## 4. 고지 문구 초안 (법무 검토 전)

> 재생 통계는 개인을 식별하지 않는 합계로만 저장합니다. 중복 수신 확인용 값은 복원할 수 없는 해시로 24시간 보관합니다. 저장소의 복구 기능 때문에 삭제한 값도 최대 30일 동안 백업에 남을 수 있으며, 그 뒤 완전히 지워집니다.

## 5. 검토한 대안

| 대안 | 장점 | 단점 | 판단 |
|---|---|---|---|
| A. 현행: D1에 키 해시 영수증 + 집계 | 원자적 중복 방지(D1 batch), 단순 | 30일 백업 잔존을 고지해야 함 | 채택 |
| B. 영수증을 Durable Object 저장소로 분리 | D1 백업에서 영수증 제외 | 객체 수·비용·구현 증가, 원자성이 D1 집계와 분리됨 | 실트래픽 단계에서 재검토 |
| C. 영수증 없이 멱등 키만 클라이언트에 | 서버 보관 최소 | 재전송 중복을 서버가 막을 수 없음 | 기각 |
