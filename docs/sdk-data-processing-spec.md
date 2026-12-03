# SDK 데이터 처리 명세서 (고객 App Privacy·Data safety 작성용 초안)

**On-Air Insight Audience SDK v3 · 정의 v0.2 · 가상 데이터 단계 초안. 법무 09 §3.3 요구 항목. 최종 문구는 법무 검토 후 확정.**

이 문서는 SDK를 넣는 방송사(고객)가 Apple App Store “App Privacy”와 Google Play “Data safety” 양식을 채울 때 쓰는 사실 자료다. 고객 앱의 다른 기능은 포함하지 않는다.

## 1. 수집 항목

| 항목 | 예 | 단위·형태 | 비고 |
|---|---|---|---|
| 분 단위 재생 합계 | played_ms, muted_ms, idle_long_ms, buffering_ms | 1분 버킷별 정수 | 미디어 진행량과 단조 시계 중 작은 값 |
| 분 단위 횟수 | starts, attempts, qualified5, stops | 정수 | |
| 첫 소리 지연 분포 | fs_hist 8구간 | 구간별 건수 | 개별 지연값 아님 |
| 편성 경계 판정 | pre, retained5, joined5, truncated | 0/1, 경계 하나당 한 번 | 기기 안에서 판정한 결과만 |
| 채널·플랫폼·브라우저 계열 | demo_fm, web, safari | 허용 목록 값 | UA 원문 아님 |
| 배치 ID | UUID v4 | 배치마다 새로 생성 | 사용자·기기와 연결되지 않음. 서버는 해시만 저장 |

**수집하지 않음**: 이름·연락처·계정 ID, 광고 ID(IDFA/GAID), 기기 ID, 위치, IP 저장, 쿠키, 연속 재생 경로, 검색·탐색 기록, 오디오 내용.

## 2. 전송·저장

| 항목 | 내용 |
|---|---|
| 전송처 | 고객이 승인한 수집 엔드포인트(Cloudflare Workers). 운영 엔드포인트는 미정(🔒) |
| 전송 방식 | HTTPS POST, 2분 주기 또는 종료 시. 호스트 앱이 transport를 주입하며 권장값은 `credentials: 'omit'`, `keepalive: true` |
| 기기 저장 | 없음(메모리만). 경계 판정용 재생 구간은 메모리에 20분만 두고 버린다 |
| 서버 저장 | Cloudflare D1: 비개인 합계만. 상세는 [data-lifecycle.md](data-lifecycle.md) |
| 암호화 | 전송 TLS. 저장은 Cloudflare 기본 저장 암호화. 영수증은 HMAC-SHA256 키 해시 |
| 접근 | 고객 테넌트 범위 JWT. 테넌트 간 합산·비교 기능 없음 |

## 3. 목적·보관·삭제

| 항목 | 내용 |
|---|---|
| 목적 | 고객 자신의 재생 품질 진단, 편성 경계 분석, 서비스 운영 통계. 광고 타기팅·제3자 판매 없음(`third_party_sale`은 정책상 항상 꺼짐) |
| 보관 | 영수증 24시간, 분 집계 48시간, 15분 집계 730일(제안). 백업 잔존 최대 +30일 |
| 삭제 | 개인 단위 데이터가 없어 개인별 삭제 요청 대상 행이 없다. 동의 철회 시 SDK가 즉시 측정·전송을 멈추고 메모리 값을 버린다(`gate()` false, `revoke()`) |
| 동의 | 고객 앱의 동의 설정을 `gate()`로 받는다. 거부·미확인이면 아무것도 기록하지 않는다 |

## 4. 양식 대응표 (고객 판단 보조, 최종 판단은 고객·법무)

| 양식 | 항목 | 권장 답 | 근거 |
|---|---|---|---|
| App Privacy | Data Used to Track You | 없음 | 식별자·교차 앱 추적 없음 |
| App Privacy | Usage Data › Product Interaction | 수집함, Not Linked to You, 목적 Analytics | 재생 합계 |
| App Privacy | Diagnostics › Performance Data | 수집함, Not Linked to You, 목적 App Functionality/Analytics | 버퍼링·첫 소리 지연 분포 |
| App Privacy | Identifiers | 수집 안 함 | 배치 UUID는 배치마다 새로 만들고 사용자와 연결되지 않음 |
| Data safety | App activity › Other actions | 수집함, 공유 안 함, 처리 목적 Analytics | |
| Data safety | App info and performance › Diagnostics | 수집함, 공유 안 함 | |
| Data safety | 전송 중 암호화 | 예 | HTTPS |
| Data safety | 삭제 요청 | 개인 단위 저장 없음을 설명 | §3 |

주의: “수집 안 함” 판단은 SDK 범위에 한정된다. 고객 앱이 같은 화면에서 다른 분석 도구를 쓰면 그 도구의 항목을 별도로 합쳐야 한다. L2(BYO-events)로 고객의 기존 이벤트를 넘겨받는 경우 `user_pseudo_id` 같은 장기 ID는 변환기가 읽지 않으며, 그 사실은 `audience-byo/tests/convert.test.mjs`(A11)가 확인한다.
