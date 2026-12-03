# On-Air Insight

방송사용 B2B 라디오 재생 품질(QoE)·편성 경계 분석 제품입니다. 운영 주체는 NOWON(가칭)입니다.

> **상태: G1, 합성(가상) 데이터 전용.** 운영 배포, 실데이터 수집, 방송사 연락, 계약 체결은 사업주 승인 없이 하지 않습니다. 이 저장소에는 배포 설정과 비밀값이 없고, CI는 테스트만 실행합니다.

## 출처

- `moneystorycorea-commits/fm-radio` PR #55의 head `43dfe33`에서 B2B 코드·테스트·문서만 옮겼습니다. 이 저장소의 첫 커밋이 그 스냅샷이고, 원본 PR은 증적으로 보존하며 병합하지 않습니다.
- Republic of Radio(소비자 앱)의 코드, 데이터(`fm_radio_events`·`fm_radio_ops`), 방송 스트림 주소, 운영 비밀키, 배포 설정, Git 이력은 옮기지 않았습니다. 같은 개발자가 만든 제품이라는 사실과 권리관계는 숨기지 않습니다. 브랜드를 나눈다고 기존 권리 문제가 해결되지는 않습니다.

## 구성

| 경로 | 내용 |
|---|---|
| `audience-sdk/` | L3 재생 측정기(1분 버킷, 기기 안 편성 경계 판정), 배치 전송기, HTML audio 어댑터 |
| `audience-collector/` | 수집 Worker(`/v3/collect`), 리포트 엔진(`/api/v3/reports/*`, S1~S7), D1 마이그레이션, 권리 레지스터 → 서버 플래그 |
| `audience-byo/` | L2 기존 이벤트(BYO-events) 변환기, GA4형 매핑 예시 |
| `analytics-pwa/` | 관리자·방송사 데모 PWA (모든 화면 `DEMO / 가상 데이터`) |
| `scripts/` | 합성 시나리오, 로컬 데모 서버, 로컬 workerd D1 검증, rollup 원장 검증, 비용 추정, 권리 설정 생성, 저장소 위생 검사 |
| `docs/` | 아키텍처, 지표 사전, 데이터 수명주기, SDK 데이터 처리 명세서, 권리 플래그, 보안·법무 패키지, 릴리스 게이트 |

## 실행

Node 22.5 이상(내장 `node:sqlite` 사용).

```bash
npm ci
npm test                 # 단위 테스트 (SDK·수집기·리포트 엔진·권리·보관·BYO)
npx playwright install chromium
npm run test:e2e         # PWA 수용 기준 A1~A11 (브라우저)
npm run verify:d1        # 실제 workerd + 로컬 D1 (Miniflare, Cloudflare 계정 불필요)
npm run verify:rollups   # 원장 = 1분/15분/일 집계
npm run check:hygiene    # 스트림 주소·비밀값·배포 설정·demo_ 외 id 검사
npm run demo             # http://localhost:8790/ 합성 데이터 데모
```

문서 목차는 [docs/README.md](docs/README.md)에 있습니다.
