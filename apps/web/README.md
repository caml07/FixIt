# FixIt web workspace

React, TypeScript, Vite, React Router and Socket.IO client. This integrated academic candidate uses REST 0.7.0. Historical feature branches remain independently reviewable. See the [web guide](../../docs/026.Web-Guide.md), [runbook](../../RUNBOOK.md) and [gates](../../docs/011.Gates.md) for current behavior and evidence. This package can run against synthetic preview fixtures or the real same-origin API without changing its components.

## Runtime modes

### Synthetic preview

The default Vite development mode keeps Auth and Tickets on synthetic fixtures. Chat uses its local preview service and disposable MongoDB:

```sh
git fetch origin
git worktree add --detach ../fixit-chat-preview origin/feat/chat
(cd ../fixit-chat-preview/services/chat && npm ci)
(cd apps/web && npm ci)
FIXIT_CHAT_DIR="$(realpath ../fixit-chat-preview/services/chat)" bash apps/web/scripts/preview-local.sh
```

Open `http://localhost:5173`. The preview script starts MongoDB in a disposable Podman container, fixture endpoints on loopback port 4001, Chat on loopback port 4000, and Vite on port 5173. Stop with Ctrl+C. Its data is ephemeral; it does not touch AWS or institutional accounts. Never expose synthetic credentials or the preview server outside localhost.

### Real local services

Set the following in `apps/web/.env.local` when a local NGINX reverse proxy is running. The committed `.env.example` documents the names and safe local defaults; `.env.local` is ignored by Git.

```dotenv
VITE_AUTH_MODE=real
VITE_TICKETS_MODE=real
FIXIT_AUTH_TARGET=https://localhost:8443
FIXIT_CHAT_TARGET=https://localhost:8443
FIXIT_PUBLIC_ORIGIN=https://localhost:8443
```

The browser should use one origin (`https://localhost:8443`). NGINX routes `/api/v1/auth` to Auth, `/api/v1/tickets` and `/api/v1/categories` to Tickets, `/api/v1/tickets/:id/messages` and `/socket.io` to Chat (history route before the general Tickets route), and never exposes `/internal/v1`. `FIXIT_PUBLIC_ORIGIN` must match the origin configured in Auth and Tickets. Vite's proxy is for local development only; it is not the deployment reverse proxy.

The UI now:

- Uses real Auth session/login/password activation/logout envelopes and distinguishes an expired session (401) from an unavailable Auth service (5xx).
- Loads role-scoped ticket lists: `mine` for reporters, `available` plus `assigned` for support agents, and `all` for administrators. It follows list cursors and does not fabricate reporter/assignee identities that the summary contract does not expose.
- Fetches the authorized full ticket and audit timeline before rendering ticket details. The Activity rail is backed by `GET /tickets/{id}/events`, not seeded history.
- Loads Chat history from the real messages endpoint with cursor pagination, offers older messages and reconciles history on reconnect. It joins the room only after assignment; message retries retain the client idempotency key.
- Sends a fresh session-bound CSRF token for every browser mutation. Ticket status and priority changes include `expectedVersion`; status uses the contract's `to` field.
- Uploads evidence one file at a time with `expectedVersion`, and exposes authorized downloads. Upload UI follows the reporter/open-ticket rule and file limits.
- Presents recovery views for 401, 403, 404, 409, 413, 415, 422, 429, 501, 502, 503 and 504. A lost/502/503/504 mutation response is treated as unconfirmed; the UI asks the user to inspect the ticket rather than retrying automatically.

In real mode, `/users` uses the administrative Auth endpoints for listing, provisioning, password reset, disable, reactivate and role change between REPORTER and SUPPORT_AGENT (expectedRole, session revocation and audit; active assignments block demotion). Temporary credentials stay in component memory and the initial Admin is protected. The preview retains its synthetic sample-user workflow. Reporter-owned OPEN tickets can be edited; Admin can reassign ASSIGNED/IN_PROGRESS tickets to another active Support Agent with a reason. Both forms submit the version observed when opened and require review after a conflict. Backend authorization remains authoritative.

## Verification

```sh
cd apps/web
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npm audit --omit=dev --audit-level=high
```

Focused adapter tests cover role scopes, pagination, CSRF, `expectedVersion`, multipart uploads, timeline mapping and HTTP error preservation. Component tests cover common recovery views. The real browser-through-NGINX flow is a separate local-integration gate and must pass before this branch is described as fully integrated.

The synthetic browser smoke test can be run with `preview-local.sh` in a separate terminal:

```sh
npx playwright install chromium
npm run e2e
```

Set `FIXIT_CHROMIUM_PATH` to use an already-installed Chromium. `FIXIT_URL` defaults to `http://localhost:5173`. E2E creates synthetic tickets and messages only.

## Boundaries and evidence

See [019](../../docs/019.Local-Verification.md) for versioned results. Rina’s a32a4d8 identified the 1,000-message failure and repeated cursor risk. The 30 Nov local candidate instead loads the newest 50 messages, supports one older page per explicit action, deduplicates by ID and stops repeated cursors. Reconnect/post-send reconciliation reads up to 20 pages until its previous REST anchor; a longer gap replaces stale ranges with a contiguous recent window and permits manual paging. Requests cancelled on room change/disconnect. This is not an unlimited history scan or a guarantee of delivery for ephemeral notices.

- `feat/ui` contains the browser adapter and UI only. It does not import or modify the implementation of Auth, Tickets or Chat services.
- `apps/web/src/lib/api.ts` is the shared envelope/error/CSRF boundary. `apps/web/src/lib/tickets.ts` maps the Tickets contract into UI view models; REST 0.7.0 retains its operations.
- The ticket summary contract deliberately omits version and user identity fields. Summary rows therefore use `version: null`; mutations always load the full authorized ticket before using `expectedVersion`.
- The API does not expose a human-readable ticket reference. The UI derives `FX-` plus the first eight UUID characters as a stable display key; the UUID remains the authoritative identifier.
- Ticket detail and timeline requests are independently authorized. A resource that Tickets does not expose is rendered as 404 rather than leaking whether it exists.
- A 503/502/504 after a mutation does not imply rollback. The UI never retries a mutation automatically.
- Admin user provisioning, real-time notifications, editing and reassignment are verified in the local integration branch. Remaining contract flows and formal team acceptance are separate checks.
- This package does not provision AWS. The integrated Cloud runtime was verified separately; see [025](../../docs/025.Cloud-Final-Checkpoint.md).
- `npm run e2e` refreshes the synthetic desktop/mobile captures under `.impeccable/review/`; those images are review artifacts, not production data.

## Installable web app

The production build includes a manifest, icons and a service worker. It caches
the offline page and fingerprinted static assets only; API responses are not
stored in Cache Storage. Requests and chat require a connection. The offline
page is available after the service worker has installed successfully. Updates
wait for the user to choose **Update now**, so they can save their work first.
Push notifications and offline writes are not included.

Run `npm run build` and then `node integration/pwa-browser.mjs` from this
directory to exercise registration, update confirmation, offline fallback and
the cache boundary in Chromium. Set `FIXIT_CHROMIUM_PATH` if using a locally
installed browser.
Installation and the full application flow still need testing on iPhone,
Android and desktop using an accessible HTTPS deployment. The service worker
is registered only in production builds.
