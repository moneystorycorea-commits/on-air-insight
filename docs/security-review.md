# 보안 검토 (G1 초안)

| 위협 | 현재 대응 | 남은 일 |
|---|---|---|
| 위조 배치(공개 클라이언트) | 허용 source·플랫폼·채널, Origin 필요조건, 값 상한, 시간창 | Origin은 인증이 아님. rate limit 바인딩, 이상치 탐지, 파트너 서버 로그 대조(G2) |
| 서버 연동 위조 | source별 HMAC-SHA256 서명(`hmac_secret_env`), 상수 시간 비교 | 키 회전 절차 |
| 재전송·중복 | 영수증 PK + 단일 트랜잭션, payload 해시 mismatch 409, TTL·시간창 불변식 | 원격 D1 검증 |
| 리포트 무단 조회 | JWT 서명·exp·nbf·iss·aud·role, 32자 미만 비밀이면 전부 거부 | 운영은 Cloudflare Access RS256/JWKS로 교체 |
| tenant 우회 | tenant·채널은 토큰+서버 설정에서만, 요청 파라미터로 확장 불가 | 접근 감사 로그(관리자 개인정보 고지 포함) |
| SQL 주입 | 모든 값 바인딩, 리포트 이름·날짜·채널 허용 목록 | — |
| 차분·희소 셀 공격 | 고객 역할 희소 셀 억제, 고정 리포트, 원시행 export 없음, 기간 ≤31일 | 보완 셀 억제, 교차 필터 제한 |
| 캐시 유출 | API `no-store`, SW는 앱 셸만 캐시(브라우저 테스트) | — |
| 로그 유출 | 수집기 `observability.enabled=false`, 본문·IP 미기록 | 운영 전 Logs 필드 점검 |
| 데모·실데이터 혼입 | `DEMO_MODE` 아니면 수집·리포트 503, `demo_` 외 id 거부 | 실데이터 경로는 별도 코드·승인 |
| 설정 파손 | JSON 파싱 실패·미설정은 fail closed(테스트) | — |
| 권리 만료 | 채널별 `rights_until` 지난 분은 403 | 레지스터와 플래그 동기화 절차 |

테스트: `audience-collector/tests/collector.test.mjs`(권한·악성 입력·fail closed), `analytics-pwa/tests/pwa.e2e.mjs`(캐시·역할).
