# 릴리스 게이트 (G1 → G2 → G3)

표기: ✅ 통과(근거 있음) · ⏳ 미실행 · ❌ 실패 · 🔒 승인 필요

| 게이트 | 기준 | 상태 | 근거 |
|---|---|---|---|
| 측정 정확도(합성) | 60분 오차 ≤1%, paused/stall/sleep 분리 | ✅ | `audience-sdk/tests/meter.test.mjs` |
| 측정 정확도(실기기) | 브라우저 백그라운드·Android Media3 | ⏳ | G2 |
| 중복 | 같은 배치 10회 순차·동시 → 1회 | ✅ 에뮬레이터 / ✅ 로컬 workerd D1 | `collector.test.mjs`, `verify-audience-d1-local.mjs` |
| 원자성 | 중간 실패 시 receipt·rollup 불일치 0 | ✅ 에뮬레이터 / ✅ 로컬 D1 batch 롤백 | 같음 |
| 원자성(원격 D1) | Cloudflare 계정 D1 | 🔒⏳ | 리소스 생성 승인 필요 |
| 집계 | fixture 원장 = 1m/15m/일, 재실행·late 정정 | ✅ | `verify-audience-rollups.mjs`, `rollups.test.mjs` |
| 신선도 | p95 ≤3분 | ⏳ | 스테이징 부하 측정 필요 |
| 개인정보 | 플래그 OFF·철회·권리 만료 → 0 전송/거절 | ✅ (SDK·수집기 단위) | 테스트 |
| 권한 | JWT 누락/변조/만료, tenant 변경 거부 | ✅ (HS256 데모) / ⏳ Access | `collector.test.mjs` |
| 악성 입력 | 크기·시각·허용값·합계 | ✅ / rate limit ⏳ | 같음 |
| PWA 수용 기준 A1~A11 (P8 §6) | DEMO 띠(화면·인쇄·CSV), 규칙 7종 정확 발동, 희소 셀, car 산출 안 함, 전후 구간, 대조 판정, 금지 용어, 400px, 테넌트 분리, SW 셸만, L2 장기 ID 없음 | ✅ 합성 | `pwa.e2e.mjs`(A1·A7·A8·A9·A10 + 화면 표시), `insight.test.mjs`(A2~A6·A9), `convert.test.mjs`(A11) |
| 리포트 SQL(실제 D1) | 합성 시나리오를 workerd 로컬 D1에 싣고 Node 결과와 동일 | ✅ 로컬 | `verify-audience-d1-local.mjs` |
| 권리 플래그(09 §5.2) | ALLOWED만, 변경 기록, 즉시 차단, scope 분리, doc_id만 | ✅ 합성 | `rights.test.mjs` |
| 보관·파기 | 키 해시 영수증, 멱등 파기, 복원 뒤 재파기 | ✅ 로컬 / Time Travel 실제 복원 ⏳ | `lifecycle.test.mjs`, [data-lifecycle.md](data-lifecycle.md) |
| 안정화(2026-12-03) | AND 스위치, 품질 격리, 조합 범위, shard 점검, 시작 성공률 경계, 전송 경합, 수신 시점 권리·경계 시간, 키 회전·shard 변경, 재연결 NOT_AVAILABLE, 계약 종료 파기·재파기 | ✅ 합성 | `stabilization.test.mjs`, `concurrency.test.mjs` |
| 저장소 분리 | B2B만 이전, 배포 설정·비밀값 없음 | ✅ | `migration-record.md`, `check:hygiene` |
| 실기기 측정 | Chrome·Safari·Android 합성 음원, 백그라운드·잠금·절전·단절·재접속 | ✅ PC·갤럭시(삼성 인터넷). 아이폰 Safari는 사업주 결정으로 제외(2026-12-05), 미검증으로 표시 | `docs/device-test-procedure.md`, 결과 `docs/device-results/` |
| 부하·비용 | DAU 1만·3만·10만 상당 처리량·D1 쓰기 행·CPU·저장량·p95 | ✅ 로컬 / ⏳ 원격 | `docs/load-measurement.md`. 원격 D1 지연은 승인 필요 |
| 법무 | 권리·개인정보·국외이전 서면 검토 | 🔒 | — |
| 실데이터 | 사업주·법무·고객 승인 | 🔒 | G3 |
