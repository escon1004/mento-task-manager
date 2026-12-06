# mento-mcp

Mento MCP server: a thin tool layer over the Mento backend REST API. TypeScript, `@modelcontextprotocol/sdk`, Streamable HTTP (stateless) at `POST /mcp`, port 4200.

```powershell
npm install
npm start          # reads .env if present (see .env.example)
npm test           # SDK client tests (/mcp and /mcp/direct); start their own servers with MOCK_BACKEND=1
```

## Request headers (sent by mento-agent)

| Header | Meaning |
|---|---|
| `Authorization: Bearer <token>` | The user's own short-lived token, passed **unchanged** to every backend call. There's no service token, so a viewer can only run read tools. |
| `X-Mento-Project` | Default `projectId` for tools whose `projectId` is omitted |
| `X-Request-Id` | Propagated to the backend and to logs |
| `X-Mento-Confirm: <proposalId>` | Confirm path only. `apply_*` tools refuse to run without it. |

## Tools (25)

- **Read:** `get_context`, `list_projects`, `get_project_overview`, `search_tasks`, `get_task`, `list_members`, `get_member_status`, `get_team_schedule`, `get_recent_activity`
- **Analysis and search:** `get_timeline`, `get_blockers`, `get_progress_trend`, `search`, `search_memory`
- **Proposals:** `update_task_status`, `toggle_checklist_item`, `create_task`, `propose_reschedule`, `notify_assignee`, `create_project` (workspace admin), `update_task`, `add_checklist_items`, `add_project_member`. These only return `{ proposalId, changes, warnings, requiresConfirmation }`; nothing reaches the backend at this point. The caller's permission is checked first, so a viewer never gets a proposal.
- **Apply (confirm path, hidden from the LLM):** `apply_proposal`, `apply_reschedule`. They run the stored backend calls with the user's token, so the backend checks permissions again. Each proposal applies once and expires after 15 minutes. The result lists `created[{ type, id, label, url }]` with frontend link hints; a partly applied proposal is closed too (`status: partial`, `notCreated`).

Search: `search_tasks` with `query` and `search` both call `GET /projects/{id}/tasks/search` (the backend owns Qdrant hybrid search). `mode` is passed through unchanged. `search_knowledge` is not implemented yet.

## External MCP clients: `POST /mcp/direct`

For Claude Code / Claude Desktop on the same PC. Off unless `MCP_DIRECT_ENABLED=1`.

- **Auth:** without an `Authorization` header, mento-mcp logs in with `MCP_DIRECT_EMAIL` / `MCP_DIRECT_PASSWORD` (local `.env` only) and keeps the access token until a minute before it expires (re-login on 401). With the header, that token is used.
- **Local only:** the peer must be loopback, `Host` must be localhost, and a non-local browser `Origin` gets 403. This stops web pages from posting to localhost as the logged-in account.
- **Confirm:** `apply_proposal(proposalId)` runs without `X-Mento-Confirm`. It is annotated `destructiveHint: true`, so the client's tool-approval prompt is the human confirm step. Same checks as `/mcp`: the proposal must exist, be unexpired and unapplied, and belong to the same user.
- **Activity:** writes send `X-Mento-Via: agent`, so the activity log reads "Agent(김하늘 요청)…".
- **Default project:** `X-Mento-Project`, else `MCP_DIRECT_PROJECT`, else the model is told to use `list_projects`.
- `/mcp` (used by mento-agent) keeps the strict `X-Mento-Confirm` rule.

```powershell
claude mcp add --transport http mento http://localhost:4200/mcp/direct
```

Claude Desktop runs only local (stdio) servers from its config file, so it goes through the `mcp-remote` bridge (`claude_desktop_config.json`):

```json
{ "mcpServers": { "mento": { "command": "npx", "args": ["-y", "mcp-remote", "http://localhost:4200/mcp/direct"] } } }
```

Smoke test against a running server and backend (creates "MCP 테스트", then archives and deletes it):

```powershell
$env:E2E_PASSWORD = '<seed password>'; npx tsx test/smoke-direct.ts
```

## Errors

A backend error `{ error: { code, message } }` comes back as an MCP tool error (`isError: true`) with the text `[CODE] Korean message` and `structuredContent.error`.

## Mock backend (`MOCK_BACKEND=1`)

In-process fixtures with the same shapes as the backend (`src/mock/`). Tokens:
- `mock-u1`: 김하늘, admin
- `mock-u2`: 박민수, manager
- `mock-u3`: 정다온, member
- `mock-u6`: 한서준, viewer in p1
