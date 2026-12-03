# 이전 기록: fm-radio PR #55 → on-air-insight

| 항목 | 값 |
|---|---|
| 원본 | `moneystorycorea-commits/fm-radio` PR #55, head `43dfe33` (보존, 병합하지 않음) |
| 대상 | `moneystorycorea-commits/on-air-insight` (Private) |
| 이전 커밋 | `c14f618` (main). 옮긴 파일 내용은 원본과 바이트 단위로 같다(복사 후 `cmp`로 확인) |
| 승인 | 사업주 지시 2026-12-03 |
| Git 이력 | 옮기지 않음(스냅샷 1커밋) |

## 옮긴 것 (원본 경로 → 대상 경로)

| 원본 | 대상 |
|---|---|
| `audience-sdk/**` (src 5, tests 3, fixtures 1) | 같은 경로 |
| `audience-collector/**` (worker 8, tests 9, migrations 2, rights 2) | 같은 경로. `wrangler.staging.jsonc` 제외 |
| `audience-byo/**` (src 1, tests 1, fixtures 1) | 같은 경로 |
| `analytics-pwa/**` (6) | 같은 경로 |
| `docs/b2b/*.md` (10) | `docs/*.md` |
| `scripts/` B2B 7종: build-rights-config, estimate-audience-costs, generate-audience-fixtures, generate-onair-scenario, serve-audience-demo, verify-audience-d1-local, verify-audience-rollups | `scripts/` |
| `rights-register.template.csv` | 같은 경로 |

## 옮기지 않은 것

- 소비자 앱(Republic of Radio) 코드: `index.html`, `js/`, `api/`, `android/`, 소비자용 Worker, 테스트, 빌드 스크립트
- 데이터: `fm_radio_events`, `fm_radio_ops` 및 모든 운영 로그·분석 데이터
- 방송 스트림 주소·채널 목록(`channels` 관련 파일)
- 비밀값·자격증명, 배포 설정(`wrangler*.jsonc`, `vercel.json`, `.vercelignore`, Cloudflare·Vercel 워크플로)
- 원본 `package.json`, `.github/workflows/web-tests.yml`(이 저장소용으로 새로 작성)

## 새로 만든 것

`package.json`·`package-lock.json`(B2B 전용, devDependencies: playwright, miniflare), `README.md`, `.gitignore`, `.github/workflows/ci.yml`(테스트만, 비밀값·배포 없음), `scripts/check-repo-hygiene.mjs`(스트림 주소·비밀값·배포 설정·이메일·전화·demo_ 외 id 검사), 이 문서.

## 검사

`npm run check:hygiene`가 CI 첫 단계로 매번 실행된다. 이전 시점 수동 검사: URL 호스트는 localhost·테스트용 가짜 호스트·Cloudflare 문서뿐이고, 스트림 형식(m3u8·pls·icecast)·개인 키·토큰·이메일·전화 형식 없음.
