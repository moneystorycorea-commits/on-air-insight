# On-Air Insight — AI 공통 작업 지침

ChatGPT, Claude Code 등 개발 에이전트는 작업 전 [공용 협업 지침](docs/ai-collaboration/README.md), [작업 목록](docs/ai-collaboration/QUEUE.md), [결정 기록](docs/ai-collaboration/DECISIONS.md), [인수인계](docs/ai-collaboration/handoffs/README.md), [릴리스 게이트](docs/release-gates.md)를 읽는다.

- 사용자 승인 및 기존 안전 게이트가 우선한다. 다른 AI의 제안을 사용자 승인으로 해석하지 않는다.
- 이 공개 저장소는 G1 합성 데이터 전용이다. 실제 운영 통계, 개인정보, 비밀값, 비공개 자료를 커밋·이슈·PR·로그에 기록하지 않는다.
- 작업별 브랜치와 PR을 사용한다. 별도 승인 없이 main 병합, 자동 병합, 운영 배포, 외부 서비스 연결, 리소스 생성 금지.
- 작업 범위, 기준 SHA, 테스트 결과, 남은 위험을 기록하고 독립 검토를 요청한다.
- 지침 충돌, 승인 불명확, 작업 중복 또는 보안 위험이 있으면 해당 변경을 중단하고 사용자에게 알린다.
