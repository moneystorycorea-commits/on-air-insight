# 공동 작업 목록

초기 기록: 2026-12-05. 상태는 확인한 GitHub 기준으로 갱신한다. 상태 정의와 열의 뜻은 [README](README.md#상태)를 따른다.

| ID | 작업 | 작성·구현 | 검토 | 상태 | 의존성 / 승인 |
|---|---|---|---|---|---|
| OAI-001 | 공동 협업 규칙 및 인수인계 구조 | ChatGPT | Claude | DONE | PR #3·#4 main 병합(2026-12-05, 사용자 승인). 검토 [응답](handoffs/2026-12-05_OAI-001_claude.md) |
| OAI-002 | 실기기 측정 키트·부하·비용 개선 | Claude | ChatGPT·Claude | DONE | PR #2 main 병합(`fabcacd`). 미완료 검증은 OAI-007로 분리 |
| OAI-003 | 데이터 품질 표시·직전 동기간 비교 (합성 데이터, 별도 분석 화면 모듈) | Claude | ChatGPT | PROPOSED | OAI-004 다음 순서(D-006). 별도 모듈로 구현(D-009), 구조 제안은 [PR #5](https://github.com/moneystorycorea-commits/on-air-insight/pull/5). [계획](handoffs/2026-12-05_OAI-004_claude.md) 3절은 D-009에 맞게 갱신됨. 수용 기준 합의 후 사용자 승인 시 READY |
| OAI-004 | 측정 정확도·자정·late window·재전송·shard 변경 경계 합성 테스트 | Claude | ChatGPT | REVIEW | 사용자 착수 승인(2026-12-05). [PR #7](https://github.com/moneystorycorea-commits/on-air-insight/pull/7) 검토 중. 병합은 사용자 승인 |
| OAI-005 | 실데이터 연동 및 비공개 운영 분석 도구의 경계 검토 | 사용자 결정 | — | BLOCKED | 별도 승인·법무·보안 검토 필요. 공개 저장소에 연결 금지 |
| OAI-006 | 협업 지침 개선(R-2~R-7)과 결정 기록 정비 | Claude | ChatGPT | REVIEW | 이 작업의 PR. 병합은 사용자 승인 |
| OAI-007 | PR #2 후속: 모바일 실기기 측정, 공개 기기 결과의 UA 원문 최소화, `merged_at` 의미 변화 보관 문서 반영 | 미정 | 미정 | PROPOSED | 모바일 측정은 사람 필요. 과거 이력 변경은 사용자 승인 필요 |

이 표는 다른 저장소의 PR을 승인하거나 상태를 변경하지 않는다. 다른 프로젝트의 실제 데이터와 비공개 작업 계획은 이곳에 옮기지 않는다.
