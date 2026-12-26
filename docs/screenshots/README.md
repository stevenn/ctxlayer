# Screenshots

These PNGs are rendered by the **Screenshots** gallery in the root
[`README.md`](../../README.md). Keep the filenames stable when refreshing.

| File | Screen (`/app/...`) | Shows |
|---|---|---|
| `admin-upstreams.png` | `admin/upstreams`, one row expanded | Upstream catalogue + per-tool skill/doc attachments |
| `usage.png` | `usage` | Calls / tokens, daily activity, top tools |
| `connect-upstreams.png` | `upstreams` | User self-service connect (OAuth / paste token) |
| `skills.png` | `skills/:id/edit` | A published skill (SKILL.md body) |
| `upstream-config.png` | `admin/upstreams/:id?tab=access` | Visibility rules and per-tool access |
| `artifact.png` | `/a/<id>`, Comments open | A published page with comments and shared data (needs `ARTIFACT_PUBLIC_URL` in `.dev.vars`; publish through MCP) |

## Refreshing

Sign in locally (`bun run dev` → `https://localhost:5173`) and capture at
1200px wide, 100% zoom, light scheme, the whole app window. Overwrite the file
of the same name — no README change needed.

Use fictional data, not a live deploy: the repo is public. The current set
(2026-12-26) shows a local install with invented upstreams, tools, skills and
usage rows.
