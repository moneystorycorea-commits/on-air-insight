# 법무 검토 패키지 목차 (G1 초안, 법률 의견 아님)

이 문서는 변호사 검토용 쟁점·증적 목록이다. 적법성을 판단하지 않는다. 상세 근거는 프로젝트 문서 `05_Radio_Legal_Review.md`, `06_Radio_Privacy_and_Transfer_Package.md`, `08_Radio_Legal_Gates_and_Deal_Playbook.md`, G0 감사 보고서를 따른다.

1. 서비스 흐름: `architecture.md` 다이어그램, 기존 v1 통계 경로(D1~D6, G0 보고서 §6)와 신규 v3 경로 분리
2. 데이터 인벤토리: `metrics-dictionary.md` 필드 표. 저장하지 않는 값 목록
3. 권리 레지스터: `rights-register.template.csv` — 14개 채널 전부 `UNKNOWN`
4. 보관·삭제: 영수증 24h, 분 집계(기간 미정), 15분 집계(제안 24개월), D1 Time Travel 백업, Workers Logs
5. 국외이전: Cloudflare DPA·서브프로세서·데이터 위치, 개인정보 보호법 제28조의8 검토
6. 처리 근거·고지: 현행 `privacy.html`은 "판매·광고 미사용" → 기존 데이터 B2B 사용 불가. 신규 수집은 별도 고지·opt-in 초안 필요
7. 역할: 방송사 자사 플레이어 SDK의 경우 위탁/공동처리 여부, DPA 초안
8. 스토어: Play Data Safety, Apple 5.1 — 앱 연결 전 갱신
9. kill switch: `AUDIENCE_COLLECTION_ENABLED`, 채널별 `rights_until`, 기존 `DISABLED_CHANNELS`
10. 웹 녹음: 운영 호스트 OFF(PR #51), 코드 잔존 — 처리 방침 결정 필요
