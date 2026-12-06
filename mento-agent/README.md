# mento-agent

The Mento Agent service is built on LangChain.js. It uses `createAgent` with `ChatOpenAI`, which works with any OpenAI-compatible server, and `@langchain/mcp-adapters`, and listens on port 4100. It is **stateless**: the backend proxy sends the history, summary and memories with each request and stores what comes back. Its only outbound calls are to the LLM, to mento-mcp, and to `GET /internal/llm-config`.

```powershell
npm install
npm start      # reads .env if present (see .env.example)
npm test       # e2e: mento-mcp (mock backend) + mock agent + llm agent against a fake OpenAI server
npx tsx test/fake-server.ts 4296   # standalone fake OpenAI server for manual tests
# through the real backend (backend AGENT_MODE=llm + mento-mcp + this agent running):
#   E2E_PASSWORD=<seed password> E2E_SET_LLM=1 npx tsx test/e2e-backend.ts
```

## POST /v1/messages

Headers:
- `Authorization: Bearer <user token>`: forwarded to MCP
- `X-Request-Id`
- `Accept: text/event-stream` (default) or `application/json`

Body:

```json
{ "conversationId": "c1", "projectId": "p1", "requestId": "r1", "content": "지연된 거 알려줘",
  "user": { "id": "u1", "name": "김하늘", "role": "admin", "canProjectMemory": true },
  "history": [{ "role": "user", "content": "...", "tasks": [], "actions": [] }],
  "summary": null, "needsSummary": false,
  "memories": [{ "id": "mem2", "scope": "project", "text": "..." }] }
```

SSE events: `delta {text}` … `tool {name, status}` … then `done` (or `error {code, message}`).

```json
{ "message": { "content", "tasks": [{ "taskId", "title", "assigneeId", "badge" }], "actions": [...], "model" },
  "newSummary": "only when needsSummary",
  "memoryCandidates": [{ "scope", "kind", "text" }], "usedMemoryIds": [], "usage": { "inputTokens", "outputTokens" } }
```

- **Prompt order:** system (rules, 참고 기억, 이전 대화 요약) → history (20) → question. Tool results are not put into history.
- **After the answer is streamed:** the agent makes a rolling summary (when `needsSummary`) and one structured-output call that extracts memories.
- **Memory scope:** `project` only when `user.canProjectMemory` is true and the user is not a viewer.
- **Personal data:** phone numbers, emails, keys and passwords are dropped.

## Actions

Actions are self-contained, so the backend stores them with the message and sends them back to `POST /v1/actions`.

- `apply_proposal`: a confirm card with `proposalId`, `changes` and `warnings`
- `propose_reschedule`: a chip with `params.taskId`
- `notify_assignees`: a chip with `params.taskIds`

`POST /v1/actions` takes `{ projectId, confirm, action }` and returns `{ status: done|needs_confirmation|failed, message, changes }`.

- `confirm:false` returns a preview.
- `confirm:true` on `apply_proposal` calls MCP `apply_proposal` with `X-Mento-Confirm`.

## Connecting a model

The model is not set in env. An admin saves it in 설정 > LLM (backend), and the agent reads it from `GET /internal/llm-config` (cached 30 s), so a change applies without a restart. The model must support tool calling.

| Provider | Base URL | API key | Model example |
|---|---|---|---|
| OpenAI | `https://api.openai.com/v1` | required | `gpt-4o-mini` |
| Ollama (local) | `http://localhost:11434/v1` | not needed (any value) | `qwen2.5:7b`, `llama3.1:8b` |
| LM Studio (local) | `http://localhost:1234/v1` | not needed | the loaded model's id |
| vLLM | `http://<host>:8000/v1` | as configured | the served model id |

To use Ollama on the demo PC:

```powershell
ollama pull qwen2.5:7b
```

```powershell
ollama serve
```

Then in 설정 > LLM set Base URL `http://localhost:11434/v1` and model `qwen2.5:7b`, leave the key empty, and press 연결 테스트. If the backend's URL allow-list blocks localhost, add `localhost:11434` to it.

**`LLM_STREAM_USAGE=false`**: by default the agent sends `stream_options: { include_usage: true }` so token usage is logged. Some OpenAI-compatible servers (older Ollama/vLLM/LM Studio builds, some proxies) reject that field with HTTP 400, which shows up as `LLM_UNAVAILABLE`. If that happens, set `LLM_STREAM_USAGE=false` in `.env`; answers still stream, only the usage numbers become 0.

## Modes (`AGENT_MODE`)

- `auto` (default): uses the LLM when 설정 > LLM is configured, otherwise mock.
- `llm`: always the LLM. Returns `LLM_NOT_CONFIGURED` if no model is set.
- `mock`: no LLM. The question is matched to a scenario that calls the real MCP tools and fills a template.
  - Scenarios: 현황, 지연, 업무량, 일정 조정, 팀원 일정, 검색, 담당자 알림
  - Simple "그중 …" follow-ups work.
