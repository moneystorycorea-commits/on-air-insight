# 권리 레지스터 ↔ 서버 기능 플래그 (09 §5.2)

**레지스터 형식: `legal_review/rights_register_template.csv` v1.1 (저장소 사본 `rights-register.template.csv`). 데모 행: `audience-collector/rights/demo-register.csv`.**

| 09 §5.2 요구 | 구현 | 검증 |
|---|---|---|
| ① ALLOWED만 켬. UNKNOWN·DENIED·만료·빈칸은 서버에서 꺼짐. 클라이언트 원격 설정만으로 부족 | `rights/register.mjs` `evaluateChannel`: 공통 전제(계약 유형 A/B, 근거 문서 ID, 계약 기간 유효, 검토자·검토일) 없으면 전부 off. 기능별로 `ALLOWED` 접두어만 on. 수집기 `validate.mjs`는 `collection === true`와 `rights_until`을 다시 확인, 리포트는 `dashboard === true`인 채널만 연다 | `rights.test.mjs` ①, `insight.test.mjs` 권리 플래그 |
| ② 레지스터 변경과 플래그 변경을 같은 기록에 | `scripts/build-rights-config.mjs --author --out`: 레지스터 sha256, 작성자, 시각, 근거 문서 ID, 계산된 플래그, 다른 scope 무시 건수, 생성된 `AUDIENCE_SOURCES`를 한 JSON으로. `--check`는 레지스터 기록과 계산값이 다르면 실패 | `rights.test.mjs` ② |
| ③ 채널 단위 즉시 차단 | 환경 변수 `AUDIENCE_BLOCKED_CHANNELS`(쉼표 구분). 수집은 `channel_blocked` 403, 리포트는 채널 범위에서 제외. 레지스터 재생성·재배포를 기다리지 않는다 | `rights.test.mjs` ③, `insight.test.mjs` |
| ④ 다른 `register_scope` 행은 서로의 플래그를 켜지 못함 | `buildSourceConfig`는 `scope` 필수, 다른 scope 행은 무시 목록으로만 보고, 같은 scope 안 채널 중복은 오류 | `rights.test.mjs` ④ |
| ⑤ 계약서·연락처 원문은 저장소에 두지 않음 | 레지스터와 변경 기록에는 `authority_evidence_doc_id` 같은 문서 ID만. 테스트가 기록에 이메일·전화 형식이 없음을 확인 | `rights.test.mjs` ② |

추가 정책: `third_party_sale`은 레지스터 값과 무관하게 플래그 자체를 만들지 않는다(데이터 판매 사업 아님). RoR(`ROR_CONSUMER`) scope 행은 B2B 설정 생성에 쓰이지 않는다.

운영 절차(승인 후): 레지스터 수정 → `build-rights-config.mjs --check --author … --out` → 변경 기록과 생성된 설정을 같은 변경 요청에 첨부 → 승인 → 배포. 항의·철회 시에는 먼저 `AUDIENCE_BLOCKED_CHANNELS`로 끊고, 그 뒤 레지스터를 고친다.
