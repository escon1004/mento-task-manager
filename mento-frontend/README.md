# Mento Frontend

React + TypeScript + Vite frontend for Mento, built from the mockups in `C:\mento\ui-layout` (spec: `ui-layout/COMPONENTS.md`).

## Run

```powershell
npm install
npm run dev        # http://localhost:5173
npm run build      # type-check + production build to dist/
```

By default the app talks to **mento-backend** (`C:\mento\mento-backend`, `npm run demo` → `http://localhost:4000`). In dev, Vite proxies `/api` there, so start the backend first. Sign in with a seeded account, password `mento1234`: `haneul@example.com` (workspace admin), `daon@example.com` (member), `seojun@partner.example.com` (viewer in 모바일 앱 리뉴얼).

To run with no backend, use the in-memory mock (any seeded email, any 4+ character password; resets on reload):

```powershell
$env:VITE_USE_MOCK = "true"; npm run dev
```

| Env | Default | |
|---|---|---|
| `VITE_USE_MOCK` | off | `true` = in-memory mock API and mock Agent |
| `VITE_API_BASE_URL` | `/api/v1` | API base; keep it relative in dev to use the proxy |
| `VITE_API_PROXY` | `http://localhost:4000` | dev proxy target for `/api` |

## Responsive layout

| Width | Layout |
|---|---|
| ≥ 1280 | Header 64 · left menu 240 · page · Agent panel 380 |
| 768–1279 | Icon-only left menu (64); Agent is a slide-over opened from the header button |
| ≤ 767 | Top bar (☰ drawer, project sheet, notifications) + 5-tab bottom bar; task detail full-screen |

## Routes

`/login` · `/dashboard` · `/projects/new` (modal over the dashboard) · `/kanban` · `/kanban/task/:id` (drawer on desktop, full page on mobile) · `/gantt` · `/my-tasks` · `/members` · `/permissions` · `/settings` · `/agent` (mobile tab)

## Structure

```
src/
  api/
    types.ts      domain types (Project, ProjectMember, Task, ChecklistItem, PermissionMatrix…)
    mockData.ts   seed data matching the mockups (today = 2026-12-06)
    client.ts     `api`: the only thing screens call (httpApi, or the mock below it when VITE_USE_MOCK)
    http.ts       fetch wrapper: Bearer token, refresh-cookie retry on 401, `{error:{code,message}}` → ApiError, SSE reader
    httpApi.ts    real API calls + server DTO → screen type mappers
    agent.ts      AgentClient: httpAgentClient (conversations, SSE, actions) / mockAgentClient
    searchMock.ts mock of the Qdrant hybrid search (keyword + fake semantic + RRF) and its own small corpus
  store/AppContext.tsx   app state + actions (switch project, toggle checklist, move task, change role…)
  components/
    ui/          Button, Avatar, StatusBadge, LabelTag, ProgressBar, RoleBadge, PermissionToggle, TextField, Select, Segmented…
    layout/      AppShell (header, sidebar, mobile top/tab bars, drawer)
    project/     ProjectSwitcher (dropdown / bottom sheet), NewProjectModal
    task/        TaskCard, ChecklistItem, TaskDetail, GanttChart / MobileGantt
    chat/        AgentProvider, ChatHeader, MessageBubble, ChatInput
  pages/         one file per screen
  styles/tokens.css   design tokens from COMPONENTS.md as CSS variables
```

Task progress is always derived: `completed checklist items ÷ total items`; an empty checklist is 100 when done, else 0 (`lib/format.ts → progressOf`).

## Real backend notes

- Errors: 401 → one silent `POST /auth/refresh`, then back to `/login`; 403 / 404 / 5xx / network → a toast; validation and 409 are shown by the screen that sent them; `409 LLM_NOT_CONFIGURED` in the chat links to 설정 > LLM.
- The task list has checklist counts only, so `listTasks` also loads each task's detail (8 at a time) for the boards and progress. Activity is loaded when a task opens.
- `src/api/searchMock.ts` is used only by the mock; delete it together with the mock when it's no longer needed.
