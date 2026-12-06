# Mento: AI Agent가 함께 일하는 업무 관리 시스템

여러 프로젝트를 만들고, 팀원을 할당하고, 칸반과 간트로 일정을 관리하는 웹 서비스입니다.
오른쪽 Agent 패널에 "이번 주 지연된 Task 알려줘", "그거 담당자한테 알림 보내줘"처럼 말하면 Agent가 프로젝트 데이터를 찾아보고 답합니다.
데이터를 바꾸는 일은 사용자가 확인 버튼을 누른 뒤에만 실행합니다.

![대시보드](ui-layout/screens/dashboard.png)

> 시연용 프로젝트입니다. Docker 없이 Node.js 프로세스와 SQLite만으로 돌아가고, 시연 기준일은 `2026-12-06`으로 고정되어 있습니다.

---

## 목차

- [주요 기능](#주요-기능)
- [화면](#화면)
- [전체 구성](#전체-구성)
- [빠르게 실행하기](#빠르게-실행하기)
- [시드 계정](#시드-계정)
- [Agent와 MCP](#agent와-mcp)
- [하이브리드 검색 (Qdrant)](#하이브리드-검색-qdrant)
- [LLM 설정](#llm-설정)
- [권한 모델](#권한-모델)
- [계산 규칙](#계산-규칙)
- [Claude Code에서 MCP로 다루기](#claude-code에서-mcp로-다루기)
- [테스트](#테스트)
- [폴더 구조](#폴더-구조)
- [보안 메모](#보안-메모)
- [로드맵](#로드맵)

---

## 주요 기능

| 영역 | 내용 |
|---|---|
| 프로젝트 | 여러 프로젝트를 만들고 좌측 선택기로 전환합니다. 프로젝트마다 기간, 색상, 마일스톤이 있습니다 |
| 팀원·권한 | 워크스페이스에 한 번 초대하고 프로젝트마다 역할(관리자, 매니저, 멤버, 뷰어)을 줍니다. 역할별 권한 14개는 프로젝트마다 다르게 켜고 끌 수 있습니다 |
| 칸반 | 할 일 → 진행중 → 검토 → 완료. 카드를 끌어 옮기고, 지연된 카드는 따로 표시합니다 |
| 간트 | 계획 기간과 진행률 막대, 지연 연장, 오늘선, 선행 관계, 마일스톤을 보여 줍니다 |
| 체크리스트 | Task마다 체크리스트를 두고, 완료 비율로 진행률을 자동 계산합니다 |
| 대시보드 | 지표 4개, 팀원별 진행률·업무량, 마감 임박·지연 Task, 휴가자를 보여 줍니다 |
| Agent 채팅 | 실시간 스트리밍 답변(SSE)과 마크다운을 지원합니다. 도구 실행 상태 표시, Task 카드, 확인 버튼(일정 조정·알림)이 있습니다 |
| 대화 기억 | 최근 20개 메시지를 넘기고, 길어지면 앞부분을 요약합니다. 선호·결정·사실은 장기 메모리에 저장하고 설정에서 보고 지울 수 있습니다 |
| 검색 | Qdrant 하이브리드 검색(의미 검색 + BM25 키워드)을 씁니다. Qdrant가 없으면 SQLite 키워드 검색으로 대신합니다 |
| 설정 | LLM(OpenAI 호환 주소·키·모델, 임베딩), 검색(Qdrant 연결·재색인), 메모리를 설정할 수 있습니다 |
| 알림 | 매일 09:00(와 서버 시작 시) 지연·마감 알림을 보내고, Agent가 제안한 알림을 사용자가 확인하면 보냅니다 |
| 반응형 | 데스크톱, 태블릿, 모바일(하단 탭 5개) 레이아웃을 지원합니다 |

## 화면

| 칸반 | 간트 |
|---|---|
| ![칸반](ui-layout/screens/kanban.png) | ![간트](ui-layout/screens/gantt.png) |
| **Task 상세** | **팀원 관리** |
| ![Task 상세](ui-layout/screens/task-detail.png) | ![팀원](ui-layout/screens/members.png) |
| **권한 관리** | **설정 > LLM** |
| ![권한](ui-layout/screens/permissions.png) | ![LLM 설정](ui-layout/screens/settings-llm.png) |
| **설정 > 검색** | **설정 > 메모리** |
| ![검색 설정](ui-layout/screens/settings-search.png) | ![메모리 설정](ui-layout/screens/settings-memory.png) |

모바일 화면:

![모바일](ui-layout/screens/mobile-overview.png)

> 위 이미지는 `ui-layout/`의 SVG 시안을 PNG로 렌더링한 것입니다. 실제 앱은 이 시안을 기준으로 구현했습니다.

## 전체 구성

```mermaid
flowchart LR
    U[브라우저<br/>React + Vite :5174] -->|REST + SSE /api/v1| B[Backend<br/>NestJS :4000]
    B --> DB[(SQLite<br/>Prisma)]
    B -->|하이브리드 검색·색인| Q[(Qdrant<br/>local 또는 Cloud)]
    B -->|임베딩| L[LLM 서버<br/>OpenAI 호환]
    B -->|POST /v1/messages<br/>사용자 위임 토큰| A[Agent<br/>LangChain.js :4100]
    A -->|채팅 모델| L
    A -->|MCP Streamable HTTP| M[MCP 서버<br/>:4200 /mcp]
    M -->|REST, 사용자 권한 그대로| B
    C[Claude Code / Desktop] -.->|/mcp/direct<br/>localhost 전용| M
```

| 패키지 | 역할 | 기술 |
|---|---|---|
| [`mento-frontend`](mento-frontend) | 웹 화면 (데스크톱·모바일) | React 18, Vite, TypeScript, react-markdown |
| [`mento-backend`](mento-backend) | REST API, 권한, 알림, 검색 색인, Agent 대화 중계·메모리 | NestJS 11, Prisma 6, SQLite, Zod, Qdrant JS client |
| [`mento-agent`](mento-agent) | 상태를 저장하지 않는 Agent. 대화 맥락은 백엔드가 매번 보냅니다 | LangChain.js 1.x (`createAgent`), `@langchain/mcp-adapters`, ChatOpenAI(baseURL) |
| [`mento-mcp`](mento-mcp) | 프로젝트 데이터를 Agent에게 도구로 제공합니다(25개) | TypeScript MCP SDK, Streamable HTTP |
| [`ui-layout`](ui-layout) | 화면 시안(SVG)과 컴포넌트 정의, PNG 빌드 스크립트 | SVG, PowerShell |

**설계 원칙**

- **권한은 백엔드 한 곳에서 판단합니다.** Agent와 MCP는 요청한 사용자의 짧은 위임 토큰(5분)으로 백엔드를 호출하므로, 사용자가 화면에서 못 하는 일은 Agent도 못 합니다.
- **쓰기는 항상 제안 → 확인 순서입니다.** MCP 쓰기 도구는 제안(15분 유효)만 만들고, 사용자가 확인을 눌러야 백엔드가 `X-Mento-Confirm` 헤더를 붙여 적용합니다. Agent가 바꾼 기록은 `Agent(김하늘 요청)이 …`로 남습니다.
- **Agent는 상태를 저장하지 않습니다.** 대화 기록, 요약, 장기 메모리는 백엔드가 저장합니다. 그래서 Agent 프로세스를 재시작해도 대화가 이어집니다.
- **외부 서비스가 없어도 시연할 수 있습니다.** LLM이 없으면 내장 mock Agent가 답하고, Qdrant가 없으면 SQLite 검색으로 대신합니다.

## 빠르게 실행하기

필요한 것: **Node.js 20 이상** (22 LTS 권장). Docker는 필요 없습니다.

```powershell
# 1) Backend: 설치 → DB 생성·시드 → 실행 (:4000)
cd mento-backend
npm install
npm run demo:reset
npm run demo
```

```powershell
# 2) Frontend (:5174, /api/v1 은 Vite proxy 로 :4000 에 연결)
cd mento-frontend
npm install
npm run dev
```

브라우저에서 `http://localhost:5174`을 열고 [시드 계정](#시드-계정)으로 로그인합니다.
이 상태에서는 Agent가 **mock 모드**로 답합니다(백엔드 내장 규칙 기반 Agent).

### 실제 LLM으로 Agent 실행하기

```powershell
# 3) MCP 서버 (:4200)
cd mento-mcp
npm install
copy .env.example .env
npm start
```

```powershell
# 4) Agent (:4100). .env 의 INTERNAL_TOKEN 은 백엔드 .env 와 같은 값이어야 합니다
cd mento-agent
npm install
copy .env.example .env
npm start
```

1. `mento-backend/.env`에서 `AGENT_MODE=llm`으로 바꾸고 백엔드를 재시작합니다.
2. 화면의 **설정 > LLM**에서 OpenAI 호환 서버를 연결합니다. OpenRouter, OpenAI, Ollama, vLLM, LM Studio 모두 됩니다.
   - 예: Ollama → Base URL `http://localhost:11434/v1`, 모델 `qwen2.5:7b`, 임베딩 `bge-m3`
3. 오른쪽 Agent 패널에 "지연된 task 알려줘"를 입력합니다.

| 포트 | 프로세스 |
|---|---|
| 5174 | Frontend (Vite dev) |
| 4000 | Backend API (`/api/v1`, Swagger: `/api/v1/docs`) |
| 4100 | Agent |
| 4200 | MCP (`/mcp`: Agent용, `/mcp/direct`: 로컬 MCP 클라이언트용) |
| 6333 | Qdrant (선택) |

> `npm run demo:reset`은 DB를 지우고 시드를 다시 넣습니다. 설정 화면에서 저장한 LLM·Qdrant 설정도 함께 지워지니 주의하세요.

## 시드 계정

모든 계정의 비밀번호는 `mento1234`입니다. **시연용 데이터입니다.**

| 계정 | 이름 | 역할 |
|---|---|---|
| `haneul@example.com` | 김하늘 | 워크스페이스 관리자, "모바일 앱 리뉴얼" 관리자 |
| `minsu@example.com` | 박민수 | 매니저 |
| `daon@example.com` | 정다온 | 멤버 |
| `seojun@partner.example.com` | 한서준 | 뷰어 (외부 파트너) |
| `minji@example.com` | - | 프로젝트 비멤버 (접근 차단 확인용) |

시드 프로젝트 **"모바일 앱 리뉴얼"**:
- Task 48개, 지연 2건(API 연동 D+2, QA 시나리오 작성 D+1), 마일스톤 릴리즈 12.14
- 업무 과다 2명(최유진, 박민수), 휴가 중 1명(이지은, 12.04~12.08)

## Agent와 MCP

### 대화 한 번의 흐름

```mermaid
sequenceDiagram
    participant UI as Frontend
    participant BE as Backend
    participant AG as Agent
    participant MCP as MCP
    UI->>BE: POST /projects/{id}/agent/conversations/{cid}/messages (SSE)
    BE->>AG: POST /v1/messages {history 20, summary, memories top5, user, 위임 토큰}
    AG->>MCP: get_context, search_tasks ...
    MCP->>BE: GET /projects/{id}/overview ... (사용자 권한)
    AG-->>BE: SSE tool / delta / done {message, actions, newSummary, memoryCandidates}
    BE-->>UI: SSE 그대로 중계 + 메시지·요약·메모리 저장
    UI->>BE: POST /agent/actions/{actionId} {confirm:true}
    BE->>AG: POST /v1/actions → MCP apply_proposal (X-Mento-Confirm)
```

### MCP 도구 (25개)

| 구분 | 도구 |
|---|---|
| 조회 | `get_context` `list_projects` `get_project_overview` `search_tasks` `get_task` `list_members` `get_member_status` `get_team_schedule` `get_recent_activity` |
| 분석·검색 | `get_timeline` `get_blockers` `get_progress_trend` `search` `search_memory` |
| 제안 (쓰기) | `create_project` `create_task` `update_task` `update_task_status` `add_checklist_items` `toggle_checklist_item` `add_project_member` `propose_reschedule` `notify_assignee` |
| 적용 | `apply_proposal` `apply_reschedule` |

### 메모리

- **단기:** 최근 20개 메시지를 넘기고, 30개를 넘으면 앞부분을 요약해 다음 턴부터 함께 보냅니다.
- **장기:** `user`(나만) / `project`(프로젝트 멤버 공유) 범위가 있습니다.
  - 프로젝트 범위는 `task.editAll` 권한이 있을 때만 저장됩니다. 권한이 없으면 나만 보기로 낮춰 저장합니다.
  - 유사도 0.9 이상이면 새로 만들지 않고 기존 기억을 갱신합니다.
  - 비밀번호, API 키, 개인정보 같은 문자열은 저장하지 않습니다.
  - 180일 동안 쓰지 않은 기억은 정리하고, 대화는 90일 보관합니다.
- 다른 사람 대화에서 나온 기억에는 출처 대화를 보여 주지 않습니다.

## 하이브리드 검색 (Qdrant)

- **색인 대상:** Task 제목·설명, 체크리스트, 댓글, 장기 메모리를 named vector 두 개에 저장합니다.
  - `dense`: 임베딩 모델 벡터
  - `sparse`: TypeScript로 직접 계산한 BM25. 한글은 2글자 단위로 자르고, 토큰은 32비트 해시, `k1=1.2`, `b=0.75`, IDF는 Qdrant `modifier: idf`
- **질의:** Query API로 의미·키워드 후보를 50건씩 가져와 RRF로 합치고, Task 단위로 묶어(`group_by`) 돌려줍니다.
- **운영:**
  - 변경분은 outbox 작업자가 비동기로 색인합니다.
  - 재색인은 새 컬렉션 `mento_tasks_v{n}`을 다 만든 뒤 별칭 `mento_tasks`를 옮기는 방식이라, 재색인 중에도 검색이 됩니다.
  - 장애 시 키워드 전용 → SQLite 순으로 대신합니다.
- **연결:** 설정 > 검색에서 로컬 `qdrant.exe` 또는 **Qdrant Cloud** URL과 API 키를 넣습니다. URL이나 키가 바뀌면 저장하는 순간 재색인이 시작됩니다.

## LLM 설정

- OpenAI 호환 `/chat/completions`, `/embeddings` API면 어디든 연결됩니다.
- API 키는 **AES-256-GCM으로 암호화해 DB에 저장**하고, 화면에는 끝 4자리만 보여 줍니다. 원래 키는 내부 토큰이 있어야 하는 `/internal/llm-config`로 Agent에게만 전달됩니다.
- 내부망 주소(사설 IP, 메타데이터 주소)는 `LLM_ALLOWED_HOSTS`에 넣은 것만 허용합니다(SSRF 방지).
- 임베딩 모델이나 차원이 바뀌면 전체 재색인을 확인한 뒤 진행합니다.

## 권한 모델

- **워크스페이스 역할:** `admin`, `member`
- **프로젝트 역할:** 관리자(모든 권한, 바꿀 수 없음), 매니저, 멤버, 뷰어
- **권한 키 14개:** `member.invite`, `task.create`, `task.editOwn`, `task.editAll`, `project.gantt`, `view.schedule`, `workspace.settings` 등. 역할별 기본값이 있고, 프로젝트마다 권한 관리 화면에서 바꿀 수 있습니다.
- **비멤버:** 프로젝트가 있다는 사실도 드러나지 않게 `404`를 돌려줍니다.

## 계산 규칙

| 항목 | 규칙 |
|---|---|
| 진행률 | `round(완료 체크리스트 / 전체 × 100)`. 체크리스트가 없으면 완료 100, 그 외 0 |
| 지연 | 완료되지 않았고 오늘이 마감일을 지난 Task. 지연 일수는 `D+n`으로 표시 |
| 업무 과다 | 내가 담당한 미완료 Task(할 일·진행중·검토) 6개 이상 (`OVERLOAD_THRESHOLD`) |
| 목록 | 한 번에 최대 1,000건, 페이지 없음 (MCP는 `limit`·`cursor` 지원) |

## Claude Code에서 MCP로 다루기

로컬에서만 열리는 `/mcp/direct` 주소로 Claude Code나 Claude Desktop이 Mento를 직접 다룰 수 있습니다.

```powershell
# mento-mcp/.env
#   MCP_DIRECT_ENABLED=1
#   MCP_DIRECT_EMAIL=haneul@example.com
#   MCP_DIRECT_PASSWORD=<시드 비밀번호>
claude mcp add --transport http mento http://localhost:4200/mcp/direct
```

- **로그인:** MCP 서버가 `.env`의 계정으로 직접 로그인하고, 토큰이 만료되면 다시 로그인합니다.
- **접속 제한:** loopback 주소, `localhost` Host만 받습니다. 브라우저의 다른 출처(Origin)는 거절합니다(DNS rebinding 방지).
- **확인 단계:** 확인 헤더 대신 **MCP 클라이언트의 도구 승인 창**이 그 역할을 합니다(`apply_proposal`에 `destructiveHint: true`).
- **예:** "claude 시연 프로젝트를 만들고 박민수를 매니저로 넣은 뒤 결제 API 점검 Task를 만들어줘"
- 자세한 내용은 [`mento-mcp/README.md`](mento-mcp/README.md)를 보세요.

## 테스트

```powershell
cd mento-backend; npm test   # unit(BM25) + smoke(API 116개) + agent E2E + SSE 타이밍 + 검색 recall@5
cd mento-mcp;     npm test   # 도구 단위 테스트 + /mcp/direct (mock backend)
cd mento-agent;   npm test   # Agent 단위 테스트 (fake LLM)
cd mento-frontend; npm run build
```

- 백엔드 테스트는 모두 일회용 DB와 별도 포트를 씁니다. `.data/mento.db`와 `:4000`은 건드리지 않습니다.
- 실제 백엔드에 붙이는 E2E: `mento-mcp/test/e2e-backend.ts`, `mento-agent/test/e2e-backend.ts`. 비밀번호는 `E2E_PASSWORD` 환경변수로만 받습니다.

## 폴더 구조

```
mento/
├── mento-frontend/   React 앱 (src/api: httpApi·mock 전환, src/components/chat: Agent 패널)
├── mento-backend/    NestJS API (src/modules: 컨트롤러, src/search: Qdrant·BM25, prisma: 스키마·시드, scripts: demo·smoke·e2e)
├── mento-agent/      LangChain.js Agent (src/llmAgent.ts, mock 모드, fake LLM 서버)
├── mento-mcp/        MCP 서버 (src/tools: read·analysis·write·manage, src/directAuth.ts)
└── ui-layout/        SVG 시안 → screens/*.png (build.ps1), COMPONENTS.md
```

패키지마다 README에 실행 방법, 환경변수, API 계약이 정리되어 있습니다.

## 보안 메모

- `.env` 파일은 저장소에 올리지 않습니다. `*.env.example`(자리표시자)과 `mento-backend/.env.demo`(시연 기본값)만 올립니다.
- `.env.demo`의 `JWT_SECRET`, `INTERNAL_TOKEN`, `LLM_SECRET_KEY`는 **공개된 시연용 값**입니다. 실제 키를 저장하기 전에 `.env`에서 길고 무작위인 값으로 바꾸세요.
  - 예: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`
- 비밀번호는 Argon2로 해시합니다. Refresh 토큰은 HttpOnly 쿠키에 담고, DB에는 해시로 저장합니다.
- SSO는 아직 구현하지 않았습니다(`501`).

## 로드맵

- [ ] 개인 액세스 토큰 (MCP 직접 연결을 서비스 계정 로그인 대신 토큰으로)
- [ ] 시연 모드가 아닐 때 기본 비밀값으로는 서버가 시작되지 않게 막기
- [ ] Docker Compose 구성 (PostgreSQL + Qdrant)
- [ ] SSO (OIDC)
- [ ] 체크리스트 일괄 추가 API (`add_checklist_items` 원자화)
- [ ] 도구 실행 기록 서버 저장 ("도구 N개 사용" 기록 유지)

---

이 저장소의 코드와 문서는 Claude(Anthropic) 기반 에이전트 여러 개가 역할을 나눠 함께 만들었습니다. 역할은 아키텍트, 프론트엔드, 백엔드, MCP·Agent입니다.
