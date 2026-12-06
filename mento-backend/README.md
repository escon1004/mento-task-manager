# mento-backend

NestJS 11 + Prisma 6 + SQLite API for Mento. Port 4000, base path `/api/v1`.
API contract: `../mento-frontend/docs/API_REQUEST.md`. Generated OpenAPI 3.1: `docs/openapi.json`, served at `/api/v1/openapi.json`, Swagger UI at `/api/v1/docs`.

## Run

```powershell
npm install
npm run demo:reset   # migrate + generate + seed (wipes .data/mento.db)
npm run demo         # migrate, seed only if the DB is new or empty, build if needed, start on :4000
```

> **Before a demo, run `npm run demo:reset`.** The MCP/agent E2E and the frontend share `:4000` / `.data/mento.db`, so demo data drifts as they test (rescheduled tasks, extra conversations and memories).
>
> `prisma generate` is skipped when the generated client already matches the schema. If it does have to run and fails with EPERM (another node process has the engine DLL loaded), demo warns and continues with the existing client.

Other scripts: `npm start` (built `dist`), `npm run dev` (watch), `npm run db:migrate`, `npm run db:seed`, `npm run openapi` (writes `docs/openapi.json`).

Configuration comes from `.env` (copied from `.env.demo`; see `.env.example` for every variable). Every address comes from env:

| Variable | Demo value | Notes |
|---|---|---|
| `PORT` | 4000 | |
| `DATABASE_URL` | `file:../.data/mento.db` | relative to `prisma/` |
| `DEMO_TODAY` | 2026-12-06 | the single `today()`; unset = Asia/Seoul date |
| `AGENT_MODE` | mock | `mock` = built-in scenario answers; anything else proxies to `AGENT_URL` (mock fallback when unreachable) |
| `AGENT_URL` | http://localhost:4100 | mento-agent |
| `INTERNAL_TOKEN` | mento-demo-internal-token | `GET /internal/llm-config` (X-Internal-Token or Bearer) |
| `LLM_SECRET_KEY` | demo key | AES-256-GCM for stored API keys |
| `LLM_ALLOWED_HOSTS` | localhost,127.0.0.1 | SSRF guard exceptions for LLM base URLs |
| `QDRANT_URL` | http://localhost:6333 | hybrid search; unreachable → SQLite keyword fallback |
| `SEARCH_BM25_AVG_LEN` | 40 | BM25 average document length |
| `SEED_PASSWORD` | (empty) | password for every seeded account; empty = `mento1234`. Set it on deployed servers (the seed log then prints `(from SEED_PASSWORD)`) |
| `OVERLOAD_THRESHOLD` / `SCHEDULE_HEAVY_THRESHOLD` | 6 / 4 | |

### Qdrant (optional)

Search works without Qdrant (SQLite fallback, `mode: "keyword"`). For hybrid/semantic search, run Qdrant on :6333. Docker isn't required: download `qdrant-x86_64-pc-windows-msvc.zip` from the Qdrant GitHub releases, unzip, and run `qdrant.exe` (storage goes to `./storage`). The backend builds `mento_tasks_v1` and `mento_memories_v1` behind the aliases `mento_tasks` / `mento_memories` on startup. A full rebuild (`POST /settings/search/reindex`, or an embedding model change) creates `v{n+1}`, swaps the alias and drops the old collection. Dense vectors need an embedding model in 설정 > LLM; until then points are sparse-only (BM25) and get backfilled once one is set.

## Seed accounts

Password for every account: **mento1234** (or `SEED_PASSWORD`, if set)

| Email | Who |
|---|---|
| haneul@example.com | 김하늘: workspace admin, admin of 모바일 앱 리뉴얼 |
| minsu@example.com | 박민수: member |
| daon@example.com | 정다온: member |
| seojun@partner.example.com | 한서준: viewer in 모바일 앱 리뉴얼 |
| minji@example.com | not a member of 모바일 앱 리뉴얼 (404 checks) |

Also seeded: 최유진, and 이지은 (on vacation 12-04 to 12-08). 5 projects; 모바일 앱 리뉴얼 has 48 tasks (dashboard 48/21/17/4, 44%; API 연동 D+2, QA 시나리오 작성 D+1; milestone 릴리즈 12-14), plus the search descriptions and comments from the frontend `searchMock.ts`.

## Tests

```powershell
npm test   # unit + smoke + agent E2E + recall, all on throwaway DBs and ports 4010-4013
```

- `npm run test:unit`: BM25 tokenizer, hashing and vectors
- `npm run test:smoke`: 95 end-to-end checks: auth, dashboard numbers, tasks, RBAC (viewer 403 / non-member 404), MCP endpoints, search, settings, conversations
- `npm run test:agent`: fake mento-agent: 2-turn history, SSE relay, delegated token, memory (downgrade, dedupe, privacy, off switch), summary, agent actions, 409, mock fallback
- `npm run test:recall`: recall@5 for keyword / semantic / hybrid over 10 query pairs (semantic/hybrid need Qdrant; a fake embedding server is started), plus project isolation

## Agent contract (stateless agent)

`POST {AGENT_URL}/v1/messages`, with headers `Authorization: Bearer <5-minute user token, via=agent>`, `X-Request-Id` and `X-Internal-Token`.
Body:

```
{conversationId, projectId, projectName, requestId, today, content,
 user{id, name, role, canProjectMemory}, history[≤20, oldest first, role user|agent],
 summary, needsSummary, memories[≤5], backendUrl}
```

Reply: JSON, or SSE `delta` / `tool` / `error` (relayed to the browser as-is) followed by `done`:

```
{message{content, tasks, actions, model}, newSummary?, memoryCandidates, usedMemoryIds, usage}
```

Actions are stored whole and replayed to `POST {AGENT_URL}/v1/actions {projectId, confirm, action}` from `POST /projects/{id}/agent/actions/{actionId}`. A request with `X-Mento-Via: agent`, or made with the delegated token, is recorded as "Agent(<name> 요청)".
