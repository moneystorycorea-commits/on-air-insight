# On-Air Insight (B2B, 가칭 NOWON) — 작업 공간 안내

**상태: G1, 가상 데이터 전용. 운영 배포·실데이터 수집·고객 공개 금지.**

| 경로 | 내용 |
|---|---|
| `audience-sdk/` | 재생 측정기(1분 버킷)·배치 전송기(2분)·HTML audio 어댑터. 기존 앱(`js/app.js`)에 **연결하지 않음** |
| `audience-collector/` | 수집 Worker(`/v3/collect`), 리포트 API(`/api/v3/reports/*`), D1 마이그레이션, 로컬/스테이징 설정 |
| `analytics-pwa/` | On-Air Insight 데모 PWA S1~S7 (모든 화면 `DEMO / 가상 데이터`) |
| `audience-byo/` | L2 기존 이벤트(BYO-events) 변환기와 GA4형 매핑 예시 |
| `audience-collector/rights/` | 권리 레지스터 → 서버 플래그 변환(09 §5.2) |
| `scripts/*audience*` | fixture 생성, rollup 검증, 실제 workerd 로컬 D1 검증, 비용 추정, 로컬 데모 서버 |
| `rights-register.template.csv` | 권리 레지스터 템플릿(법무 v1.1). 기본값 `UNKNOWN` |
| `scripts/generate-onair-scenario.mjs` | 결정적 합성 시나리오(P8 §3): 2 테넌트, 35일 |

기존 공개 빌드(`scripts/build-dist.js`)는 허용 목록 방식이라 위 디렉터리는 `dist/`로 나가지 않는다.

## 실행

```bash
npm run test:audience                 # SDK·수집기·리포트 엔진·권리·BYO 단위 테스트 (node:sqlite D1 에뮬레이터)
npm run test:audience:e2e             # 데모 PWA 브라우저 테스트 (Playwright Chromium)
npm i --no-save miniflare@4 && node scripts/verify-audience-d1-local.mjs   # 실제 workerd + 로컬 D1
node scripts/verify-audience-rollups.mjs --shards 4
node scripts/estimate-audience-costs.mjs --participation 0.25 --minutes 60
node scripts/serve-audience-demo.mjs  # http://localhost:8790/  (합성 시나리오, 고객/관리자 역할)
node scripts/build-rights-config.mjs --register audience-collector/rights/demo-register.csv --scope ONAIR_DEMO_A --source demo_onair_a --platforms web,android,car --author demo --check
```

문서: [data-lifecycle](data-lifecycle.md) · [sdk-data-processing-spec](sdk-data-processing-spec.md) · [rights-flags](rights-flags.md) · [architecture](architecture.md) · [metrics-dictionary](metrics-dictionary.md) · [security-review](security-review.md) · [legal-review-packet](legal-review-packet.md) · [release-gates](release-gates.md) · [product-brief](product-brief.md)
