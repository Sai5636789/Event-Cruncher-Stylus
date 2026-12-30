# University identity and workspace ownership

Every request belongs to a signed-in person. There are no anonymous or guest workspaces.
University deployment must enable `ECS_AUTH_MODE=shibboleth`. Enabling Shibboleth only on
the frontend does not bind workspaces to users. This backend integration must be enabled too.

For local development only, `ECS_AUTH_MODE=dev` (the default outside production) shows a
username sign-in form on the landing page (`/`), the one sign-in for both ECS and Grammar Cruncher; Grammar Cruncher sends signed-out visitors there and they return afterwards. It issues a signed, expiring (8 hours), revocable session cookie and
then follows exactly the same identity, ownership, revocation and draft code as Shibboleth.
The same username on any browser reaches the same workspace. The server refuses `dev` when
`NODE_ENV=production`, refuses the removed value `guest`, and does not mount the dev sign-in
route in Shibboleth mode.

## Configuration for IT

Set these server-only environment variables through your deployment secret manager:

- `NODE_ENV=production` (the local Compose file reads this from `ECS_NODE_ENV`).
- `ECS_AUTH_MODE=shibboleth`.
- `ECS_ALLOWED_ORIGINS`: exact HTTPS frontend origins, comma separated, without trailing slashes.
- `ECS_SHIB_LOGOUT_PATH`: the local SP logout handler; defaults to `/Shibboleth.sso/Logout`. Only local handler paths are accepted.
- `ECS_SHIB_ISSUER`: the configured university Identity Provider entity ID. The proxy must accept identities only from this issuer. Changing it creates a new identity namespace; plan any migration first.
- `ECS_SHIB_PROXY_SECRET`: an independent random 32-byte secret encoded as 64 lowercase hex characters, shared only between the trusted reverse proxy and the backend. Generate one with `openssl rand -hex 32`. Do not place it in frontend variables, source control, URLs, or request logs.

The server refuses production dev sign-in and refuses Shibboleth mode with missing
configuration. The current Compose setup remains a local development demo; it is
not a complete university deployment. Use a production frontend and the university's
protected reverse proxy rather than publishing the development server.

## Production startup checks

With `NODE_ENV=production` the server refuses to start (exit code 1, every problem listed at once, no
secret values printed) unless all of these hold. Development machines are not held to them.

| Setting | Requirement |
| --- | --- |
| `MYSQL_HOST`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE` | All set explicitly. There are no defaults in production. |
| `MYSQL_USER` | A dedicated user with rights on this one database. Not `root`. |
| `MYSQL_PASSWORD` | At least 12 characters; not a well-known value (`mysql`, `password`, `changeme`, ...) and not the user name. |
| `MYSQL_SSL=true` | Required unless the database is on the same machine (`localhost`, `127.0.0.1`, `::1`). Set `MYSQL_SSL_CA` to the certificate-authority file if it is not publicly trusted. `MYSQL_SSL_REJECT_UNAUTHORIZED=false` is refused. |
| `MYSQL_PORT` | Optional, default 3306. |
| `ECS_AUTH_MODE` | `shibboleth` (or unset). |
| `ECS_SHIB_PROXY_SECRET` | 64 hex characters and not a placeholder (for example all zeros). Generate with `openssl rand -hex 32`. |
| `ECS_LOCAL_ADMIN` | Must not be `true`. |
| `ECS_BIND_HOST` | Must be set deliberately, e.g. `127.0.0.1` or the private address the proxy connects to. `0.0.0.0` is allowed but warns, because only the trusted proxy may reach this port. |

Missing `NAVIGATOR_CLAUDE_API_KEY` / `NAVIGATOR_TOOLKIT_API_KEY` only produce warnings (the AI features
are then unavailable). If production cannot connect to MySQL at startup the process exits, so the host
restarts it or raises an alert instead of serving errors. A dedicated MySQL 8 user cannot log in over
plain TCP with the default `caching_sha2_password`, which is another reason to use `MYSQL_SSL=true`.

## Trusted proxy contract

1. Require a valid university Shibboleth session for ECS, Recording Space, and all
   `/api/` routes. Both apps should use the same HTTPS origin and protected API.
2. Strip all incoming `X-ECS-Shib-User`, `X-ECS-Shib-Session`, `X-ECS-Shib-Auth-Instant`, and `X-ECS-Proxy-Key`
   headers, including duplicate/case variants. After authentication, overwrite them:
   - `X-ECS-Shib-User`: the stable, unique, single-valued university subject from
     Shibboleth's verified server environment. Use the attribute confirmed by IT,
     not a display name or a value supplied by the browser. Preserve its case.
   - `X-ECS-Shib-Session`: the current verified SP session ID (Shibboleth's `Shib-Session-ID` server variable). It must change for a new login. This is required for durable logout revocation.
   - `X-ECS-Proxy-Key`: the server-only shared proxy secret.
   - `X-ECS-Shib-Auth-Instant` (strongly recommended): Shibboleth's `Shib-Authentication-Instant`, the time the
     person actually logged in at the university (ISO 8601). "Sign out everywhere" uses it to also refuse a silent
     re-login with the old university login, including on a hostname ECS had not seen yet. Without it, sign out
     everywhere ends only the sessions ECS has already seen.
3. Never pass through a client's `REMOTE_USER`, username, or similar header as
   verified identity. Keep Shibboleth spoof checking enabled. The app rejects
   missing/incorrect proxy credentials and duplicate identity headers.
4. Keep the Node backend unreachable from public clients. Restrict its listener,
   firewall, and container network to the trusted proxy. Protect the proxy-to-app
   hop with a local/private authenticated channel; use TLS if it crosses hosts.
5. Do not cache authenticated API responses or HTML that contains user data.
   Do not expose request-header dumps or log the proxy secret.
6. Grammar Cruncher with the Recording Space is served at `/grammar/` on the same origin, by the
   `ecs-gc` container behind the client's nginx. Protect `/grammar/` with the same Shibboleth session
   (the proxy forwards everything to the client port, so one rule covers both). The client's nginx removes
   the proxy key, the identity headers and cookies before `/grammar/`, and `ecs-gc` forwards nothing the
   browser sent to the Grammar Cruncher API (`GC_API_URL`) except the request body and its content type.
   The demo bundle in `apps/grammar-cruncher/demo` (mock backend and admin app, no sign-in) is never deployed.

## Expired logins, several hostnames, and sign out everywhere

**Do not redirect API calls to the login page.** Pages may require a session (and redirect to the university
login), but `/api/` should use a *lazy* session: pass the headers when a session exists, pass none when it does
not. ECS then answers `401 WORKSPACE_LOGIN_REQUIRED`. An open ECS page checks its login every 15 seconds (and,
for the local sign-in, exactly when it ends, from `expiresMs`), so it notices with no click. It then reloads itself, which goes through
the university login (or the local Sign in form) and comes back to the same page and draft. That happens at most
once a minute per tab; if the sign-in does not take, the page instead shows "Your login has expired" with a
**Sign in again** button that opens the login in a new tab. The Recording Space keeps that banner, so nothing is
lost there: recordings that are not saved yet are kept in the browser (IndexedDB) and are saved automatically afterwards.
(If the proxy does redirect API calls, the apps still notice, because ECS itself never redirects an API call,
but a lazy `/api/` is cleaner.) An Apache `mod_shib` sketch, to adapt to the real proxy:

```apache
ProxyPreserveHost On                       # ECS chooses the root page by hostname
<Location />
  AuthType shibboleth
  ShibRequestSetting requireSession 1
  Require shib-session
</Location>
<Location /api/>
  AuthType shibboleth
  ShibRequestSetting requireSession 0      # lazy: no redirect for background calls
  Require shibboleth
</Location>
RequestHeader unset X-ECS-Shib-User
RequestHeader unset X-ECS-Shib-Session
RequestHeader unset X-ECS-Shib-Auth-Instant
RequestHeader unset X-ECS-Proxy-Key
RequestHeader set X-ECS-Shib-User "%{eppn}e" "expr=-n %{ENV:eppn}"            # the attribute IT confirms
RequestHeader set X-ECS-Shib-Session "%{Shib-Session-ID}e" "expr=-n %{ENV:Shib-Session-ID}"
RequestHeader set X-ECS-Shib-Auth-Instant "%{Shib-Authentication-Instant}e" "expr=-n %{ENV:Shib-Authentication-Instant}"
RequestHeader set X-ECS-Proxy-Key "<ECS_SHIB_PROXY_SECRET>"
```

**Several hostnames** (for example `language-tools.rc.ufl.edu`, `ecs.rc.ufl.edu`, `grammar-cruncher.rc.ufl.edu`):

- Send each hostname to its port, as requested from UF IT: `ecs` → 3000, `grammar-cruncher` → 3001,
  `language-tools` → 3003, with the original `Host` header. All three ports are the same client container and
  every one serves the whole platform, including `/api/` and `/grammar/`, so no page ever calls another hostname.
  Only the root page differs: 3000 opens ECS, 3001 Grammar Cruncher, 3003 the landing page (`ECS_HOST_ROOTS`
  can choose it by hostname instead). List every origin in `ECS_ALLOWED_ORIGINS` (see `docker/vm/.env.example`).
- Each hostname has its own Shibboleth session, so moving between them may pass through the university login
  (usually without a password). Logging out on one hostname ends only that one; **Sign out everywhere** ends
  every session of the account, on every hostname and device.
- **Identity:** ECS identifies a person by the identity provider plus `X-ECS-Shib-User`. All hostnames must put
  the **same** identifier there (for example UFID or eduPersonPrincipalName), not a pairwise or targeted ID,
  which differs per registration and would make one student look like several people. Check what each
  registration receives on `https://<hostname>/Shibboleth.sso/Session` after signing in.
- Until that is confirmed, keep `ECS_HOME_ORIGIN` set (for example `https://language-tools.rc.ufl.edu`): pages
  opened on the other hostnames move to the same path there, so all student work happens under one login and one
  account whatever the identifiers are. `/api/` is not redirected. Once all hostnames are confirmed to receive the
  same identifier, `ECS_HOME_ORIGIN` may be left empty.

Official background:
- https://shibboleth.atlassian.net/wiki/spaces/SP3/pages/2065335333/ApplicationIntegration
- https://shibboleth.atlassian.net/wiki/spaces/SP3/pages/2065335299/SpoofChecking

## Ownership behavior

`workspace_identities` maps a SHA-256 hash of `[issuer, subject]` to one workspace.
The raw university identifier is not stored in this mapping. The same verified
identity restores that workspace across browsers/devices. A different identity
gets a separate workspace. The only credential is the verified university session.
Workspaces created by the earlier guest mode have no identity, are unreachable, and are not
automatically adopted or merged; an explicit, separately authorized migration would be needed
for old demo work.

Every private request checks the current identity. Mutations also require the
client's expected workspace ID, preventing an old tab from saving A's draft into
B's account. That ID is a consistency check, never an authentication credential.

The clients recheck identity on focus and periodically. Workspaces hide when the tab
is hidden or the page is left (not on a plain window blur, which file pickers and
dialogs trigger) and are shown again only after verification. Login loss or
an identity mismatch locks the page; reload opens the currently signed-in user's
workspace. Private Recording Space drafts are autosaved to the server, not persisted
in browser local storage in Shibboleth mode. Legacy browser draft caches are removed
on entry to university mode. Failed saves remain in memory until retry or reload;
network failure never falls back to anonymous access.

## Logout and expiration

Both apps have a **Log out** control. `POST /api/workspace/logout` requires an
explicit same-site JSON action, valid authentication, and the expected workspace
ID. It revokes access on the server before returning success. The apps clear
application-owned private local/session storage, stop draft autosaving, unmount
private UI, and notify matching tabs on the same origin. They leave a non-sensitive
signed-out marker so refresh/back cannot automatically reopen a workspace. An
explicit **Start new workspace** / **Open sign in** action is required to continue.

- Development sessions expire after **eight hours** (absolute; reload does not extend it) and
  restart-bound unless `ECS_DEV_SESSION_SECRET` is set. Logout stores a hash of the session in
  `workspace_session_revocations`, so replaying the old cookie fails. Signing in again with the same
  username restores the same workspace and drafts.
- University logout stores a hash of `[issuer, subject, SP-session-ID]` in
  `workspace_session_revocations` and then redirects to the configured SP logout
  handler. That session stays revoked across server restarts, even if the redirect
  fails or an old SP cookie is replayed. A new verified SP session can restore the
  same user's saved workspace. University workspace data is never deleted by logout.
  Do not purge revocation records while an SP session could still be replayed.
- A failed revocation request leaves private UI hidden and provides **Retry logout**;
  it does not report successful logout. An already expired/revoked session can finish
  the browser cleanup without recovering private work.
- Tabs recheck authentication periodically and on focus/history restore in both modes.
  Tabs on different local demo ports are separate origins, so browser storage events
  do not cross those ports; server revocation still blocks them immediately, and
  their UI clears on the next verification. Deploy both apps on the same HTTPS
  origin for immediate browser-side notifications and unified private-storage cleanup.

IT must configure the SP logout handler and test real session termination. Ending
this application's/SP session does **not** imply that every other university SSO
application is logged out; IdP-wide logout depends on university policy and SAML
logout support. See the official
[LogoutInitiator documentation](https://shibboleth.atlassian.net/wiki/spaces/SP3/pages/2065334687/LogoutInitiator).
This change does not implement instructor roles, change sharing-token policies,
or fix unrelated dependency/upload-limit findings.

## Acceptance checks before enabling real users

- With A's session still in the browser, login as B: no A work appears.
- A logs out, B logs in in the same browser: B receives B's workspace.
- An old A tab attempts a private read/save under B's session: reject; do not save
  A's content to B. After verification, remove A's UI from view.
- Missing/expired login, forged identity headers, wrong proxy key, and direct API
  requests all fail. Shibboleth failure never creates an anonymous workspace.
- The same subject on another device restores its existing server work.
- Concurrent first logins create only one workspace for the identity.
- After logout, replay the old dev cookie (development) or the old SP session (university): both fail. A new SP session restores the same user's saved data.
- Confirm static frontend URLs, proxy routing, HTTPS, logout, and session expiration
  using the actual university attributes/configuration. Local synthetic checks do
  not replace this production acceptance check.

## AI and upload resource protection

All six student AI endpoints (`navigator-chat`, `face-validation`, `wobble-evaluate`,
`generate-video`, `simulate`, and `anthropic`) now require the same authenticated
workspace as worksheet/recording requests. Authentication runs before multipart
parsing and before any provider call. Development sign-in is a local-development
feature; university production requires the trusted Shibboleth identity/session.
The corpus-generation endpoint retains its separate instructor guard (currently
local development only; production instructor roles are a separate task).

MySQL `request_rate_buckets` enforces shared, atomic fixed-window budgets across
replicas and restarts, with no permissive fallback if the database is unavailable:

Limits are sized for a class of about 100 students working at the same time. There are four kinds of work, each with
its own budget and its own waiting line:

| Kind | What | Worked on at once | Per workspace | Per course | All users combined |
| --- | --- | --- | --- | --- | --- |
| AI | Spin (Engine 1), Engine 2 and the other AI calls | 8 (one per workspace) | 10/minute, 100/day | 120/minute, 3,000/day | 300/minute, 20,000/day |
| Recorded takes | *Record your lines* and the Recording Space uploads | 16 | 40/minute, 2,000/day | — | 3,000/minute, 200,000/day |
| Media steps | PowerPoint build steps, the MP4 steps, exports | 6 | 120/minute, 10,000/day | — | 6,000/minute, 500,000/day |
| Uploads | Worksheet attachments, corpus files | 8 | 20/minute, 500/day | — | 600/minute, 20,000/day |
| Local instructor generation | | | 4/minute, 30/day | — | Shares the AI budget |

**Waiting instead of refusing.** When every slot of a kind is taken, a request waits in line (first come, first served,
see `server/fairQueue.js`) for up to 20 seconds, then answers `429` with `code: "SERVICE_BUSY"`, its place
(`position`, "You are number 12 in line…") and `Retry-After`. Its place is kept for 45 seconds, so when the browser asks
again (it does so by itself: `client/src/project/whenFree.js`) it keeps its place instead of going to the end; a place
nobody comes back for is dropped. A shared limit for the current minute (the course's or everyone's) is answered the same
way. A person's own limits, and daily limits, are real refusals.

**The voice service** (Chatterbox) makes one line at a time. All requests for speech on this server — the skits' draft
voices and the Recording Space's reference voice — wait in one shared line in front of it (`server/voiceQueue.js`), and
only `ECS_TTS_CONCURRENCY` (default 1) are sent at once; raise it when the service runs more workers (for example on a
GPU). The 4-minute limit per line counts only the time the service works on it, and a line that is stopped or closed while
waiting is never sent. A draft-voice request waits up to 20 seconds, then answers with its place (`queue: "voice"`), and
the browser asks again; the MP4 makes the slides that need no new voice while its voices wait.

Every value can be changed with `ECS_LIMIT_<NAME>`, for example `ECS_LIMIT_AI_COURSE_DAY=5000`,
`ECS_LIMIT_TAKE_CONCURRENT=24` or `ECS_LIMIT_WAIT_MS=15000` (names as in `DEFAULT_LIMITS` in
`server/requestProtection.js`, written in capitals with underscores); `ECS_AI_CONCURRENCY` and `ECS_UPLOAD_CONCURRENCY`
still work. Daily windows use UTC. The AI budgets must be reviewed against the provider budget. Provider requests have
finite timeouts, output-token caps, no SDK automatic retries, and cancellation when the client disconnects. Instructor
criteria generation retains its bounded format/category repair attempts. The app's request quotas do not replace a
provider-side spending/token budget.

**Restarts.** On `SIGTERM` (Docker stop, or Watchtower installing a new image) the server stops taking new work, lets
every request already running finish for up to `ECS_SHUTDOWN_GRACE_MS` (default 2 minutes), then closes the database and
exits (`server/gracefulShutdown.js`). Requests that still arrive are answered "the server is restarting" (`429`,
`SERVICE_BUSY`), and while it is down the browser treats a lost connection or a gateway `502`/`503`/`504` as a wait too,
so Spin, slides, videos, draft voices and recordings carry on by themselves once it is back. The image runs `node` itself
(not `npm`) so the signal reaches the server; compose sets `stop_grace_period: 130s`, and Watchtower `WATCHTOWER_TIMEOUT:
130s` and `WATCHTOWER_SCHEDULE` (default `0 0 7 * * *`: new images are installed at 07:00 UTC, the middle of the night in
Gainesville, never during a class). On start the server clears locks and half-made files left by a crash. Dev sign-ins
survive a restart (the signing secret is kept in `<storage>/.dev-session-secret` unless `ECS_DEV_SESSION_SECRET` is set).

**Database connections.** The server keeps up to `ECS_DB_POOL` (default 30) MySQL connections; requests beyond that wait
for one (up to `ECS_DB_QUEUE`, default 500) instead of failing. MySQL's default `max_connections` is 151. The usage limits
count the current minute in the server's memory and each day in MySQL with one atomic statement per window, so no shared
row stays locked while other requests wait.

**Storage.** Every 6 hours (`ECS_CLEANUP_HOURS`) the server removes what can be made again and is no longer needed
(`server/storageCleanup.js`): video pieces older than `ECS_SEGMENT_KEEP_DAYS` (default 3), older videos of the same kind
for the same version (a new video also replaces them at once), work folders and uploads left by a crash, and Recording
Space reference voices nobody has played for `ECS_SPEECH_CACHE_DAYS` (default 60). It never removes a skit, a version, a
take, a picture, a PowerPoint or the newest video of a live draft. It writes `DISK SPACE LOW` to the log when the skit
storage has less than `ECS_DISK_MIN_FREE_GB` (default 5) GB or 10% free.

**Deleting a draft** removes, at once and for good (`server/draftPurge.js`): its worksheet answers and attachments, its
Recording Space script and recorded voice takes, its course link and checks, and its skit with every version, draft
voice, recorded line, picture, PowerPoint and MP4 file. A skit that another of the person's live drafts still has
open is kept. If the skit is being generated at that moment, the draft is hidden at once and the rest is removed by the
next storage cleanup, which also clears drafts deleted before this existed.

| Upload | Per file | Combined file bytes | File count |
| --- | --- | --- | --- |
| Worksheet/description attachments | 10 MiB | 25 MiB | 10 |
| Navigator attachments | 10 MiB | 15 MiB | 5 |
| Recording audio (including an Original/Retake pair) | 20 MiB | 40 MiB | 2 |
| Corpus upload | 10 MiB | 10 MiB | 1 |

Multipart field counts, field-name lengths, part counts, and individual field
values (64 KiB) are bounded too. The upload storage checks aggregate bytes while
streaming, before creating a final in-memory buffer. Oversize/count/field errors
return JSON HTTP 413; unsupported recording types return 415; malformed forms
return 400. Audio accepts WebM, Ogg, WAV, MP3, MP4, AAC, and M4A recorder types.
Compressed HTTP request bodies are rejected. Standard JSON retains its 100 KiB
limit; Recording Space draft JSON retains its existing 2 MiB limit.

ZIP/Office attachments are checked before extraction: at most 400 entries,
10 MiB per expanded entry, a shared 30 MiB expansion budget per Navigator request,
and limited nesting. Both declared lengths and actual bounded inflation are
checked; executable-prefix, encrypted, ZIP64, and unsupported-compression archives
are not accepted for AI extraction. Existing corpus documents are checked again
when read. Multer and adm-zip were updated for the upload/archive parser fixes.

IT should additionally enforce matching request-body/rate limits and connection
limits at the reverse proxy. These controls bound application requests and known
archive expansion paths; they do not replace OS/container memory limits, sandboxing
complex document parsers, malware scanning, storage quotas, or the remaining
independent dependency-security findings.

## Drafts: work belongs to the account, not the browser tab

Like conversations in Claude, each saved piece of work is a **draft** owned by the signed-in
account. A draft holds the six worksheet answers and attachments, short and long descriptions,
the Recording Space script and Speech Acts, and the Cycle 1 project linked to it.

- **Any tab or device** signed in as the same person sees the same drafts. Open one by link
  (`?draft=<id>`), or pick it from the drafts bar (switch, New draft, Rename, Copy link, Delete).
  Closing every tab loses nothing; a tab opened without a link resumes the draft that tab last
  had open, or otherwise the most recently changed draft. A first-time account gets one draft.
- **Ownership is checked on the server for every request.** `X-ECS-Recording-Context` carries the
  draft id; it must be a live draft of the authenticated workspace, otherwise the request gets 404
  (`DRAFT_NOT_FOUND`) and nothing is read or written. A link to someone else's draft id opens
  nothing. The id is a data selector, never a credential.
- **Deleting hides the draft** and ends access to it; its data is kept in the database for an
  administrator to restore (`UPDATE workspace_drafts SET deleted_at = NULL ...`). Up to 200 live
  drafts per account.
- **Earlier per-tab work** is converted automatically on first use: every context found in the
  worksheet, Recording Space, preview and Cycle 1 tables becomes a draft titled "Earlier draft".
  Work from the older browser-wide shared draft remains downloadable from Recording Space.
- **Two tabs on the same draft** are allowed. Recording Space saves detect a newer save from
  another tab (HTTP 409, local copy retained). Worksheet answers are last-write-wins.
- Instructor criteria and settings remain shared by everyone.
- Recording Space shares the ECS API, sign-in and drafts. In development the ports match the request
  to UF IT: ECS on 3000, Grammar Cruncher with the Recording Space on 3001, the landing page (the
  sign-in) on 3003; the session cookie is shared across ports of `localhost`. In production Grammar
  Cruncher is served under `/grammar/` on every hostname, behind the same Shibboleth proxy.

Tables: `workspace_drafts` (owner, id, title, timestamps, `deleted_at`); content tables are
keyed by `(workspace_id, context_id)` where `context_id` is the draft id.

### Testing the account rules

`ECS_INTEGRATION=1 node --test accounts.integration.test.js` (in `server/`) starts the real
server in dev and Shibboleth modes against a temporary MySQL database and checks sign-in,
ownership, drafts, logout/replay, account switching, and refusal of unsafe settings.
