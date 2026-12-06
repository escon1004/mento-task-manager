# Mento 업무 관리 시스템: UI 시안

여러 프로젝트를 만들고, 프로젝트마다 팀원을 할당하고 권한을 나눠, 칸반·간트로 일정을 관리하는 서비스의 화면 시안입니다.
Task마다 체크리스트를 두고, 체크리스트 완료 비율로 진행률을 자동 계산합니다.

빌드: `powershell -ExecutionPolicy Bypass -File build.ps1`
(일부만: `-Only kanban,gantt`, 모바일 전체: `-Only mobile`, 영역 라벨 제거: `-NoLabels`)

## 폴더 구조

```
ui-layout/
├── components/   화면 틀: header, sidebar, chat (데스크톱) / m-topbar, m-tabbar (모바일)
├── pages/        가운데 페이지 영역 820×836 (login 은 1440×900 단독)
│   └── mobile/   모바일 페이지 375×628 (m-login, m-task-detail 은 375×812 단독)
├── overlays/     화면 전체 위에 겹치는 드롭다운·모달·시트
├── ui/           UI 컴포넌트 정의 (영역별 폴더)
├── build.ps1     조립 + PNG 렌더링
├── screens/      ← 자동 생성: 데스크톱 화면, mobile/, mobile-overview.png
└── catalog.png   ← 자동 생성: UI 컴포넌트 카탈로그
```

## 화면 목록

| 화면 | 데스크톱 | 모바일 | 핵심 내용 |
|---|---|---|---|
| 로그인 | `login` | `m-login` | 이메일·비밀번호, SSO. 계정은 관리자 초대로만 생성 |
| 대시보드 | `dashboard` | `m-dashboard` | 지표 4개, 팀원별 진행률, 프로젝트 진행률, 마감 임박 Task |
| 프로젝트 선택 | `project-switcher` | `m-project-switcher` | 좌측 메뉴(모바일은 상단) 프로젝트명 → 검색 드롭다운, 프로젝트별 내 역할 표시 |
| 새 프로젝트 | `project-new` | (드롭다운의 버튼) | 이름, 설명, 기간, 색상, 팀원 할당 + 역할 지정 |
| 칸반 보드 | `kanban` | `m-kanban` | 할 일·진행중·검토·완료, 카드 끌어 옮기기, 지연 표시. 모바일은 단계 탭으로 한 열씩 |
| Task 상세 | `task-detail` | `m-task-detail` | 속성, 진행률(자동), 체크리스트, 활동·댓글. 데스크톱 드로어 / 모바일 전체 화면 |
| 간트 차트 | `gantt` | `m-gantt` | 계획 기간 + 진행률 막대, 지연 연장, 오늘선, 선행 관계, 마일스톤 |
| 팀원 관리 | `members` | `m-members` | 프로젝트 멤버·전체 팀원 탭, 프로젝트 역할, 업무량, 초대, 이번 주 팀원 일정 |
| 권한 관리 | `permissions` | (데스크톱 권장) | 역할 × 권한 토글, 관리자 고정, 저장 전 변경 표시 |
| 설정 > LLM | `settings-llm` | `m-settings-llm` | OpenAI 호환 채팅 모델(Base URL·API 키·모델 ID·Temperature·최대 토큰) + 임베딩 모델(Base URL·키·모델 ID·차원 자동 감지), 연결 테스트, 관리자만 변경 |
| 설정 > 검색 | `settings-search` | `m-settings-search` | Qdrant 연결(URL·키·컬렉션), 하이브리드 검색(기본 방식 하이브리드/의미/키워드, 색인 대상, BM25 토큰화, 후보 수), 색인 상태·전체 재색인, 검색 테스트(데스크톱만) |
| 설정 > 메모리 | `settings-memory` | `m-settings-memory` | 장기 메모리 켜기/끄기(워크스페이스 관리자), 기억 목록(전체·나만 보기·프로젝트 필터, 검색, 종류 배지 선호·결정·사실, 출처 대화, 마지막 사용, 삭제) |
| Agent | 우측 패널 | `m-agent` | 선택한 프로젝트 기준으로 일정 질문·알림·조정 제안 |

## 프로젝트와 권한 구조

- **프로젝트**: 여러 개를 만들 수 있고, 좌측 메뉴 맨 위 선택기로 바꿉니다. 아래 모든 메뉴(대시보드~권한 관리)는 선택한 프로젝트 기준입니다.
- **팀원**: 워크스페이스에 한 번 등록(초대)하고, 프로젝트마다 할당합니다. 한 사람이 프로젝트마다 다른 역할을 가질 수 있습니다.
- **역할**: 관리자(모든 권한, 변경 불가) / 매니저(일정·Task 전체 관리) / 멤버(담당 Task 작업) / 뷰어(조회만). 역할별 권한은 프로젝트마다 따로 설정합니다.

## 반응형 기준

| 구간 | 너비 | 레이아웃 |
|---|---|---|
| Desktop | 1280px 이상 | 헤더 + 좌측 메뉴 240 + 페이지 + 우측 Agent 패널 380 |
| Tablet | 768–1279px | 좌측 메뉴는 아이콘만(64), Agent 패널은 헤더 버튼으로 여는 슬라이드 패널 |
| Mobile | 767px 이하 | 상단 바(☰ 드로어 + 프로젝트 선택 + 알림) + 하단 탭 5개(홈·칸반·간트·팀원·Agent) |

모바일에서 바뀌는 점:
- 내 작업, 권한 관리, 설정은 ☰ 드로어로 옮깁니다.
- 칸반은 단계 탭과 좌우 스와이프로 한 열씩 보고, 카드를 길게 눌러 옮깁니다.
- 간트는 왼쪽 목록 열을 없애고 막대 위에 Task 이름을 씁니다. 하루 폭은 24px입니다.
- 표(팀원 목록)는 행 목록으로, 드로어(Task 상세)는 전체 화면으로, 드롭다운(프로젝트 선택)은 하단 시트로 바꿉니다.

## 디자인 토큰

| 분류 | 토큰 | 값 | 용도 |
|---|---|---|---|
| Color | primary | `#6366F1` | 주요 버튼, 활성 메뉴·탭, 진행 바, 사용자 말풍선 |
| | primary-soft / primary-text | `#EEF2FF` / `#4338CA` | 활성 배경 / 활성 글자, 링크 |
| | header-bg | `#1F2937` | 헤더 |
| | surface / canvas | `#FFFFFF` / `#F4F5F7` | 카드·패널 / 페이지 배경 |
| | border | `#E5E7EB` | 테두리, 구분선 |
| | text-strong / text / muted | `#111827` / `#374151` / `#6B7280` | 제목 / 본문 / 보조 |
| | 상태 | 할 일 `#F3F4F6`, 진행중 `#E0E7FF`, 검토 `#FEF3C7`, 완료 `#D1FAE5`, 지연 `#FEE2E2` | 상태 배지 배경 |
| | 라벨 | 기획 보라, 디자인 분홍, 프론트 하늘, 백엔드 노랑, QA 초록 | Task 라벨, 간트 그룹 색 |
| Radius | | 4 / 8 / 10–12 / pill | 아이콘·라벨 / 버튼·입력 / 카드 / 배지 |
| Type | | 22·700 / 15·600 / 13–14 / 11–12 | 페이지 제목 / 패널 제목 / 본문 / 보조 (모바일 제목 20) |

## UI 컴포넌트 (`ui/`)

| 영역 | 컴포넌트 | 파일 | 상태·변형 |
|---|---|---|---|
| Common | Button | `common/button.svg` | primary, secondary, ghost, disabled, icon |
| | Avatar | `common/avatar.svg` | sm 24 / md 32 / lg 40, online·offline |
| | StatusBadge | `common/badge.svg` | 할 일, 진행중, 검토, 완료, 지연 |
| | Card, Skeleton | `common/card.svg`, `common/skeleton.svg` | |
| Header | Logo, SearchBar, HeaderActions | `header/*.svg` | 검색 default·focused, 새 알림 점 |
| Left Menu | ProjectSwitcher | `sidebar/project-switcher.svg` | closed, 항목 selected·default, 새 프로젝트 |
| | MenuItem, MenuSectionLabel | `sidebar/*.svg` | default, hover, active |
| Page | PageTitle, StatCard, ChartPanel, DataTable | `page/*.svg` | |
| Task | TaskCard | `task/task-card.svg` | default, delayed |
| | ProgressBar | `task/progress-bar.svg` | 진행, 지연, 완료, 0% |
| | ChecklistItem | `task/checklist-item.svg` | done, todo, hover(끌기), add |
| | GanttBar | `task/gantt-bar.svg` | 진행, 완료, 지연 연장, 마일스톤, 선행 관계, 오늘선 |
| Team | RoleBadge | `team/role-badge.svg` | 관리자, 매니저, 멤버, 뷰어 (▾ 드롭다운) |
| | PermissionToggle | `team/permission-toggle.svg` | on, off, locked, changed |
| Auth | TextField | `auth/text-field.svg` | default, focused, error |
| Agent Chat | ChatHeader, MessageBubble, ChatInput | `chat/*.svg` | agent·user·typing, empty·focused |
