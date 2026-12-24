# Running the backend

The day-to-day side of the self-hosted [backend](https://github.com/typetorch/backend): settings you change without a
redeploy, its own alerts, the audit log, backups, disk space, its own performance, the API docs, and the Open Cloud
key's scopes. Setting it up is in [Fresh setup](../getting-started/fresh-setup.md) and the backend README
([Deploy on Coolify](https://github.com/typetorch/backend#deploy-on-coolify),
[Run it on a VPS without Docker](https://github.com/typetorch/backend#run-it-on-a-vps-without-docker)).

The backend is unversioned: it runs from a checkout or its Docker image, and this page follows its main branch. The
explorer pages named here (Settings, Backend stats, Audit log) are under **Admin**, for users whose roles give the
permission (the admin role holds them all; [Keys, roles and users](#keys-roles-and-users), [The explorer](explorer.md)).

Contents: [Environment](#environment) · [Keys, roles and users](#keys-roles-and-users) ·
[Runtime settings](#runtime-settings) · [Backend alerts](#backend-alerts) ·
[Audit log](#audit-log) · [Backups and restore](#backups-and-restore) · [Disk space](#disk-space) ·
[Moving the backend](#moving-the-backend) · [Backend stats](#backend-stats) · [Deploys on Coolify](#deploys-on-coolify) ·
[API docs for agents](#api-docs-for-agents) · [Open Cloud key scopes](#open-cloud-key-scopes)

## Environment

Everything starts as an environment variable (Coolify's environment, a systemd `EnvironmentFile`, or `--env-file`).
None is required to start. The one to set on a fresh backend is `TYPETORCH_ADMIN_TOKEN`, the
[first admin key](#the-first-admin).

The full list (public URL, proxies, sign-in, Open Cloud, retention, limits, DuckDB): the backend README's
[Settings](https://github.com/typetorch/backend#settings). Values are never printed; the startup line and `/healthz`
only say whether something is set.

## Keys, roles and users

Every caller of the backend holds **permissions**. They come from its **roles**. Machines use **API keys**; people
sign in with Roblox and are **users**. One check before every route decides: `401` without a known credential,
`403 { error, need }` (with the missing permission) without the permission. Model and code: the backend README's
[Permissions, roles and users](https://github.com/typetorch/backend#permissions-roles-and-users).

### Which key is which

Every key is an ordinary API key: listed, given roles and revoked the same way ([API keys](api-keys.md)).

| Key | Who holds it | Role |
|---|---|---|
| Admin API key | your CLI (`TYPETORCH_ADMIN_TOKEN` in the game repo's `.env`) | `admin` |
| Fleet API key | game servers (the signed settings record's `backend` section); `typetorch backend setup` makes it and saves it as `TYPETORCH_API_KEY` in `.env` | `fleet` |
| One per tool | bots, agents, MCP clients, dashboards | the smallest role that does the job |

**Keys from the environment.** At start, the backend saves each of these that is set as an API key (only its SHA-256):

| Variable | Saved as | Role |
|---|---|---|
| `TYPETORCH_ADMIN_TOKEN` | admin (from env) | `admin` |
| `TYPETORCH_API_KEY` | fleet (from env) | `fleet` |
| `TYPETORCH_API_KEY_PREVIOUS` (needs `TYPETORCH_API_KEY`) | fleet previous (from env) | `fleet` |
| `TYPETORCH_LOOKUP_TOKEN` | lookup (from env) | `lookup` |

- Each is 32+ characters, and all must differ.
- Once saved, the key works whether or not the variable stays set. Removing a variable revokes nothing.
- A new value becomes a new key, and the key from that variable's earlier value is revoked.
- A revoked value never works again, even while the variable still holds it.
- "admin (from env)" never works on the game routes. Keep every admin key out of game servers.
- [Ingest nodes](emergency-scale-ups.md#5-several-ingest-servers-optional) have no key table: they check the variables
  themselves and need `TYPETORCH_API_KEY` and `TYPETORCH_ADMIN_TOKEN`.

### The first admin

`typetorch init` does this for you. By hand, on a fresh backend:

1. Set `TYPETORCH_ADMIN_TOKEN` on the backend to a random value (`openssl rand -hex 32`) and start it.
2. Put the same value in the game repo's `.env` as `TYPETORCH_ADMIN_TOKEN`.
3. Run `bun run typetorch backend setup --url <backend>`. It makes the game servers' fleet API key and adds the owners in
   `typetorch.json` as users with the admin role.

Sign in to the explorer with that key, or with Roblox once [it is set up](explorer.md#sign-in-and-roles).

### Locked out

| What happened | Fix |
|---|---|
| No admin key or admin user works | set `TYPETORCH_ADMIN_TOKEN` on the backend to a **fresh** random value, restart, and put it in the game repo's `.env`. This revokes the key from the earlier value |
| API key login was turned off | the CLI's key still works as a Bearer: `PATCH /v1/admin/settings` with `{ "tokenLogin": true }` |
| The admin allow list or another saved setting shuts you out | set `TYPETORCH_RUNTIME_SETTINGS=off` and redeploy ([Runtime settings](#runtime-settings)) |

### Rotate a key

| Key | How |
|---|---|
| Fleet API key | `bun run typetorch backend setup --new-key`: makes a new key, re-signs the record, pings the servers, saves it in `.env`, then revokes the old one. If the old one came from the backend's environment, remove the variable there and revoke "fleet (from env)" on the Access tab |
| Admin API key | `bun run typetorch apikeys regenerate <id> --keep-old 1`, then put the new key in `.env` as `TYPETORCH_ADMIN_TOKEN` within the hour. Or set a new `TYPETORCH_ADMIN_TOKEN` on the backend and in `.env`, and restart |
| Any other | `bun run typetorch apikeys regenerate <id\|name> --keep-old 24`, give the new key to the tool ([Regenerate a key](api-keys.md#regenerate-a-key)) |

Revoking a key ends the explorer sessions and app tokens made with it. **With ingest nodes**, a fleet key must also be
set on each node: run `backend setup --new-key --ingest none`, set the new value as `TYPETORCH_API_KEY` on the nodes and
restart them, then `backend setup --ingest <url>`. Change the nodes' `TYPETORCH_ADMIN_TOKEN` before you revoke "admin
(from env)": they fetch the erased players with it.

### Roles

Built-in roles exist on every backend. `admin` and `fleet` are fixed. The other four can have their permissions
changed, but can't be deleted or renamed:

| Role | Permissions | Can edit | Who has it |
|---|---|---|---|
| `admin` | all | no | your CLI's key, owners (as users) |
| `fleet` | `ingest:write` | no | game servers' keys |
| `viewer` | `explorer:read`, `analytics:sql` | yes | read-only API keys (MCP), users who only read |
| `analyst` | `explorer:read`, `analytics:sql`, `identity:resolve` | yes | notebooks, agents that also resolve pids to UserIds |
| `support` | `identity:resolve`, `players:read` | yes | support bots |
| `lookup` | `identity:resolve` | yes | scripts that only map pids to UserIds |

A **custom role** is a name (`a-z 0-9 . _ -`, 1 to 32 characters, not a built-in name), a description and any
permissions from the list below. Create, change and delete custom roles on the explorer's Settings, Access, Roles tab,
or with `POST /v1/admin/roles`, `PATCH` and `DELETE` on `/v1/admin/roles/<name>`. A role that API keys or users still
hold can't be deleted (409). A change to a role's permissions applies to everyone who holds it on their next request.

### Permissions

| Permission | What it allows |
|---|---|
| `ingest:write` | game data in: events, error logs, identities, the game side of the fleet API, notification intents (a Bearer key only) |
| `identity:resolve` | `GET /v1/identity/resolve` (pid <-> UserId) |
| `players:read` | one player's allowed rows and summary ([API keys: per-player endpoints](api-keys.md#per-player-endpoints)) |
| `explorer:read` | every read the explorer makes, the named queries, the MCP server (`/v1/mcp`) |
| `analytics:sql` | free-form SQL (`POST /v1/sql`) |
| `sensitive:read` | admin-only details: server IPs, private ban reasons, notification per-player views, the server's settings and storage, alert rules, the audit log |
| `settings:write` | change runtime settings, send a test alert, preview error drop rules, ack alerts |
| `experiments:write` | change experiments and live events |
| `notify:manage` | the notification admin routes (config, keys, test, send) |
| `maps:manage` | map and animation exports, map overrides |
| `queries:write` | create, edit and delete saved queries |
| `fleet:debug` | remote debug: watches, commands, streams, the live map, the debug audit |
| `data:manage` | erasure, the identity backfill, exports (an API key as a Bearer only), backups, the migration, backend stats |
| `access:manage` | API keys, roles, users, mobile app sessions, the sign-in settings |

`GET /v1/admin/permissions` lists every permission, role and route with the permission it needs.

### Users

A user is a Roblox UserId with one or more roles. People sign in to the explorer and the [mobile app](mobile-app.md)
with Roblox (or typetorch.dev) and get the permissions of their roles. There is one list of users, and each row says
where it came from (`source`):

| Source | Where it is changed | Roles |
|---|---|---|
| `explorer` | the explorer's Access, Users tab, `typetorch users add`, or `typetorch backend setup` (owners) | any |
| `cli` | an older version's owner sync | admin |
| `migrated` | moved in once from an older version ([Upgrading](#upgrading)) | as migrated |

- **Owners:** `typetorch backend setup` adds each owner in `typetorch.json` once, with the `admin` role. It never changes
  or removes a user: after you drop an owner from `typetorch.json`, also run `typetorch users remove`.
- A user's roles apply on any browser.
- **Removing a user** ends their explorer sessions, mobile app tokens and push registrations at once. So does a role
  change that leaves them with no permissions. Other role changes apply on their next request.
- A Roblox account that isn't a user can't sign in.

### Rules for changing access

- `access:manage` is needed to change API keys, roles or users.
- You can only give or take away permissions you hold yourself (no granting up).
- Nobody can revoke or edit the key they call with, or remove their own admin role. The last key or user with
  `access:manage` can't be removed (409).
- Every change is in the [audit log](#audit-log) (`keys.*`, `roles.*`, `users.*`: who, and the roles before and
  after; never a key).

### Who am I

`GET /v1/auth/me` (the same answer as `GET /v1/auth/check`) returns the caller's `permissions` and `roles`, plus `role`
for older clients. An API key also gets `key: { id, name, roles }`.

### The CLI

From the game folder, with an admin API key (`TYPETORCH_ADMIN_TOKEN`) in `.env` and `backend.url` in typetorch.json.

| Command | What |
|---|---|
| `typetorch apikeys create <name> --role <role>[,<role>] [--expires 365d]` | make an API key; prints it once |
| `typetorch apikeys list` | the keys; `--all` shows revoked ones too |
| `typetorch apikeys edit <id> --role <role>[,<role>]` | replace a key's roles |
| `typetorch apikeys regenerate <id\|name> [--keep-old <hours>]` | a new key with the same name, roles and expiry; prints it once |
| `typetorch apikeys revoke <id>` | revoke a key at once |
| `typetorch roles list` | every role, its permissions and how many keys and users hold it, then every permission in words |
| `typetorch roles create <name> --permissions <perm>[,<perm>] [--description <text>]` | a custom role |
| `typetorch roles edit <name> [--permissions ...] [--description ...]` / `roles delete <name>` | change a role's permissions (replaced) or description; not `admin` or `fleet` / delete a custom role no key or user holds |
| `typetorch users list` | the users, their roles and source |
| `typetorch users add <UserId\|username> --role <role>[,<role>] [--note <text>]` | add a Roblox user |
| `typetorch users edit <UserId\|username> [--role ...] [--note ...]` | change a user's roles or note |
| `typetorch users remove <UserId\|username>` | remove one; ends their sessions |

A username is looked up on the backend, which only knows players who joined the game: pass the UserId for anyone else.

```sh
bun run typetorch apikeys create claude-mcp --role viewer --expires 90d
```

`typetorch keys init`, `rotate` and `resign` are for the prod signing keys ([Prod signing](prod-signing.md)), not API keys.

### Over HTTP

All need `access:manage`.

| Route | What |
|---|---|
| `GET` / `POST /v1/admin/keys`, `PATCH` / `DELETE /v1/admin/keys/<id>`, `POST /v1/admin/keys/<id>/regenerate` | list, create (`{ name, roles, expiresDays? }`), change roles, revoke, regenerate (`{ keepOldHours? }`) |
| `GET` / `POST /v1/admin/roles`, `PATCH` / `DELETE /v1/admin/roles/<name>` | roles; built-in ones can't be deleted |
| `GET` / `POST /v1/admin/users`, `PATCH` / `DELETE /v1/admin/users/<userId>` | users (`{ userId, roles, note? }`); `DELETE` ends their sessions |
| `GET /v1/admin/permissions` | the permission list, the roles, the route table |

### Upgrading

**To API keys only** (2026-12). The backend now has only users, roles, permissions and API keys. Update it before the CLI.

Before you deploy:

- **Remove old variable names** (`TT_ANALYTICS_*`, `TT_FLEET_*`, `TT_SERVER_PARTS`, `TYPETORCH_FLEET_*`) from Coolify. One
  that is set without its new name stops the start
  ([old to new](https://github.com/typetorch/backend#settings)).
- **Keep `TYPETORCH_ADMIN_TOKEN` at its current value** for this deploy, or the explorer sessions and app tokens made with
  it end.
- **Keep the variables set for one release.** After a rollback the older build reads them again, **and a value you revoked
  works again there**: change revoked values before rolling back. Explorer sessions have to sign in again.
- The values must all differ, and `TYPETORCH_API_KEY_PREVIOUS` needs `TYPETORCH_API_KEY`.

What changes:

- Trusted browsers are gone: `typetorch backend bless` only says so, and the backend's routes answer 410. Remove
  `TYPETORCH_CENTRAL_LOGIN_UNBLESSED` (ignored, with a warning).
- The CLI no longer sends the owners after each settings write. An older CLI still may (`PUT /v1/access`); it changes
  nothing.
- In the game repo's `.env` (CLI 0.20), rename `TYPETORCH_FLEET_TOKEN` to `TYPETORCH_ADMIN_TOKEN`,
  `TYPETORCH_FLEET_INGEST_TOKEN` or `TYPETORCH_FLEET_KEY` to `TYPETORCH_API_KEY`, and `ROBLOX_API_KEY` to
  `OPENCLOUD_API_KEY`. `typetorch doctor` lists the old ones.

**To users and roles:**

- The Viewers setting and `TYPETORCH_WEB_VIEWERS` are gone: their UserIds became users with the viewer role once, at the
  first start. Remove the variable on Coolify.

## Runtime settings

A running container can't re-read its environment, so the explorer's **Settings** page changes a short list of settings
while the server runs. The environment gives the default, a value saved on the page wins, and **Reset to env** goes
back. A change applies to the next request; nothing restarts.

| Section | Settings |
|---|---|
| Alerts | the alert webhook (a secret: never shown again), its format, the levels sent; **Send test alert** (3 a minute) |
| Backend alerts | the master switch, repeat window, hourly cap, and per rule on / off, level and thresholds ([below](#backend-alerts)) |
| Access | the admin allow list and API key login. API keys, roles and users are on the **Access** tab ([above](#keys-roles-and-users)) |
| Rate limits | ingest per address and per server, error logs per address, new servers per minute, and the busy 503's limits (raw backlog, requests in flight; [Emergency scale-ups](emergency-scale-ups.md#first-the-game-keeps-running)) |
| Retention | analytics history, raw archives, error logs, the audit log, the deploy history; error kinds and rows per day; error drop rules (the Errors page edits them) |
| API keys | requests a minute per [named key](api-keys.md), the events support keys may read |
| Notifications | pause, dry run, the send rate, the daily cap clock, when presence goes stale, per-kind switches ([Notifications](notifications.md)) |
| Hotfix drafts | `hotfixDrafts` (off by default; `TYPETORCH_HOTFIX_DRAFTS`): a prod alert records a draft with its evidence ([Hotfix drafts](fleet-and-alerts.md#hotfix-drafts)) |

- **Lockout guards:** an allow list that wouldn't include your own address is refused (409); turning off API key
  login is refused (409) unless Sign in with Roblox is set up and you are signed in with Roblox right now. Locked out anyway: set
  `TYPETORCH_RUNTIME_SETTINGS=off` and redeploy (the saved file is kept but ignored, the page is read-only).
- **Not editable** there (change the environment and redeploy): the keys and tokens, the OAuth client, the Open Cloud
  key, the public URL, the proxy settings, the data folder, the port.
- Saved in `<data dir>/runtime-settings.json` (mode 0600; it holds the webhook URL, so treat backups of it as secret).
- API (admin): `GET /v1/admin/settings`, `PATCH /v1/admin/settings` (`{ "<key>": value | null }`, null = back to the
  environment), `POST /v1/admin/settings/test-alert`.

Every key and bound: the backend README's
[Runtime settings](https://github.com/typetorch/backend#runtime-settings-the-settings-page).

## Backend alerts

Next to the kernel's alerts, the backend watches its own data once a minute: error spikes, a new error after a deploy,
a drop in players online, a players-online milestone (`ccuMilestone`, info), a silent fleet, stopped ingest, slow requests, memory, event loop lag, 5xx answers, low disk
and a disk filling up. They go to the Fleet page's alerts and the same webhook. The rules, their defaults and the
`TYPETORCH_ALERT_*` variables: [Live servers and alerts](fleet-and-alerts.md#backend-alerts).

- Edit them on the Settings page's **Backend alerts** section (each rule shows what it saw on its last run).
- `GET /v1/admin/alert-rules` (admin) answers each rule's state (`ok`, `waiting`, `firing`, `off`, `unavailable`), when
  it last fired, and the raised, deduped and throttled counts since the start.
- They need the fleet part (`TYPETORCH_PARTS` includes `fleet`, the default).
- Two more come from the optional ingest queue, on the main server (`TYPETORCH_ROLE=main`): `queue_bucket_down`
  (critical, when the queue bucket can't be reached for a minute) and `queue_file_bad` (warning, a queued file that can't be
  loaded, skipped for 10 minutes). [Several ingest servers](emergency-scale-ups.md#5-several-ingest-servers-optional).

## Audit log

Every state-changing admin action is a row in the fleet SQLite file: sign-ins and failed sign-ins, sign-outs and
lockouts, settings changes (old and new values; the webhook URL only as set / not set), API keys, roles and
users, mobile app sign-ins, alert acks, erasure (counts only), backups, live events, remote debug watches and commands, the CLI's release
starts and marks, experiment changes prepared on the Experiments page, and any other write by a signed-in caller.

- Each entry: the time, who (`key <name> (<id>)`, `roblox user <id> (<name>)`, `typetorch.dev user <id> (<name>)`,
  ...), the roles, how (`bearer` or `cookie`), the address, the action, the outcome (`ok`, `failed`,
  `refused`), the HTTP status and the details.
- **Never a secret:** tokens, keys, secrets and the webhook URL become `[redacted]`.
- Kept `TYPETORCH_AUDIT_KEEP_DAYS` days (365; the `auditKeepDays` runtime setting), at most 200,000 rows.
- The **Audit log** page filters by actor, action and outcome; `GET /v1/admin/audit?actor=&action=&outcome=&since=&until=`
  (admin) pages through it.

## Backups and restore

A backup is consistent and safe while the server runs: SQLite by `VACUUM INTO`, DuckDB copied and the Parquet day files
hard-linked between the warehouse's jobs, the notifications database, plus the small state files (access list,
runtime settings, the settings copy, the instance key, the notification signing keys, erasure and
audit folders).

| Variable | Default | What |
|---|---|---|
| `TYPETORCH_BACKUP_HOURS` | `24` | hours between local backups (`0` = only on demand) |
| `TYPETORCH_BACKUP_DIR` | `<data dir>/backups` | where they go (the same volume by default: mount another one, or download) |
| `TYPETORCH_BACKUP_KEEP` | `3` | how many are kept |

- **Back up now** and **Download backup** are on the Settings page. `GET /v1/admin/backups` shows the schedule, the last
  outcome and the local backups; `POST` makes one now.
- The download (`POST /v1/admin/backups/download`, admin) streams a tar of a fresh backup, without the alert webhook URL,
  the instance key and the notification signing keys (after restoring one, run `typetorch notify key rotate` again):

  ```sh
  curl -X POST -H "Authorization: Bearer $TYPETORCH_ADMIN_TOKEN" -o backup.tar https://backend.example.com/v1/admin/backups/download
  ```

- During a deploy handover a backup answers 503 (the other container holds DuckDB).
- **Restore:** stop the app, move the old database files and day folders aside, copy the backup in, start the app. The
  exact steps: the backend README's [Backups and restore](https://github.com/typetorch/backend#backups-and-restore).

## Disk space

The server measures the data folder's disk every 10 minutes. Under `TYPETORCH_DISK_WARN_PERCENT` (15) percent free it
warns, under `TYPETORCH_DISK_CRITICAL_PERCENT` (5) it is critical (`0` turns a level off). The level shows on the
Overview's Storage card and the Settings page's **Backups and disk** card, in `GET /v1/storage` and
`GET /v1/admin/backups`, and in `/healthz` with an admin API key. With the fleet part on, a `disk_low` alert goes out
like any fleet alert. To make room: shorter retention on the Settings page, fewer local backups, or a bigger volume.

## Moving the backend

The steps for a new server, moving analytics to Cloudflare Basin and back, and several ingest servers are in
[Emergency scale-ups](emergency-scale-ups.md#3-move-to-another-server). The operator facts:

- **Export API** (`/v1/admin/export/*`): read-only, one export at a time, 120 requests a minute. It takes an API key
  with `data:manage` as a Bearer: no browser session, no app token.
- **Migration** (`/v1/admin/migrate`): `GET` is the status; `POST` starts, pauses, resumes, cancels or resolves
  a page. Both need `data:manage`.
- **Both servers run the same backend version**, because one version pins one DuckDB. Update the old server first.
- **Never copy the data folder** to move a server. The move copies rows through the APIs, and a backup is the safe copy
  ([Backups and restore](#backups-and-restore)).

## Backend stats

The **Backend stats** page (`GET /v1/admin/stats?window=1m|5m|15m|1h`, admin) shows the backend process itself, like
Roblox's Performance tab for a game server:

- tiles for the last 10 seconds: requests (and 5xx) per second, DuckDB queries per second, rows inserted per second,
  request latency p50 / p90 / p99, memory, CPU, event loop lag, uptime;
- charts over the last 2 minutes (per second) or 60 minutes (per minute);
- a table per route group (ingest, fleet, queries, SQL, sign-in, admin, explorer files, ...) over a picked window.

It updates every 2 s (Pause stops it). Everything is in memory and bounded; long-held streams and long-polls are counted
as requests but left out of the latency percentiles.

The same numbers are in `GET /v1/admin/stats?window=1m|5m|15m|1h` (admin). Two blocks were added for the busy 503 and the
ingest queue:

- `ingest`: `busy` (refusals since the start), `inflight` (ingest requests being handled now) and `lastBusyAt`.
- `queue` (only when `TYPETORCH_ROLE` isn't `all`): `role`, `pendingFiles`, `pendingBytes`, `lastLoadAt`, `files`,
  `errors`, `lastError`, `lastErrorAt`, `bucket`, `truncated`, `identities`. A node reports its own numbers in its
  `GET /healthz` with its `TYPETORCH_ADMIN_TOKEN` (`queue`, `ingest`).

Details: [Several ingest servers](https://github.com/typetorch/backend#several-ingest-servers-optional) and
[Limits and the busy 503](https://github.com/typetorch/backend#limits-and-the-busy-503) in the backend README.

## Deploys on Coolify

Rolling updates work: deploy as usual. DuckDB lets one process open the database, so the two containers hand over:

1. The new container starts in **handover** while the old one holds the data folder. `/healthz` answers 200, the fleet
   API, error logs, sign-in and the explorer work; what needs DuckDB (ingest, queries, SQL, erasure) answers 503 with
   `Retry-After: 5`. It gives up after `TYPETORCH_HANDOVER_SECONDS` (600) and exits 1.
2. The old container stops within seconds on `SIGTERM`: running requests finish, raw files are synced, DuckDB and
   SQLite close.
3. The new container opens DuckDB within a second and takes over.

Game servers ride over the gap: the framework re-sends a batch that got 503 after at least its `Retry-After` (framework
0.7.2+; older ones use their own backoff), and the kernel's fleet sender retries. Details: [Deploys on Coolify (rolling updates)](https://github.com/typetorch/backend#deploys-on-coolify-rolling-updates).

## API docs for agents

| Route | What |
|---|---|
| `GET /openapi.json` | an OpenAPI 3.1 spec of every route (roles, parameters, bodies, the query names) |
| `GET /docs` | Swagger UI over it; **Authorize** takes an API key, or uses your explorer session. Each route shows the permission it needs (`x-permission`) |
| `GET /llms.txt` | what this server is, for an LLM agent, with links to the spec, the backend README, these docs and the source |

They hold no data or settings and need no credentials, but answer 404 outside `TYPETORCH_ADMIN_ALLOW_IPS` like the
explorer. Point an agent at `https://<backend>/llms.txt`, and give it a named [API key](api-keys.md) in the narrowest
role that does the job (`viewer` to read, `analyst` to also resolve pids, `lookup` for ids only), never an admin key.

## Open Cloud key scopes

Every Roblox feature of the backend uses one Open Cloud key, `OPENCLOUD_API_KEY`, on the game's universe
(`TYPETORCH_UNIVERSE_ID`). Give it only the scopes for the features you use; without a scope the feature is off, and its
route or page says which scope is missing.

| Feature | Scope | Also needs |
|---|---|---|
| Right to erasure: map a UserId to its pids | `universe-datastores.objects:read` | `ROBLOX_WEBHOOK_SECRET` ([Privacy](analytics.md#privacy-and-right-to-erasure)) |
| Right to erasure: delete the DataStore link too | `universe-datastores.objects:delete` | `TYPETORCH_ERASURE_DELETE_LINK=1` |
| Identity backfill (`POST /v1/identity/backfill`) | `universe-datastores.objects:list` and `:read` | |
| Live events: "Do servers have it?" | `universe-datastores.objects:read` | ([Live events](live-events.md)) |
| Remote debug instant wake, live map wake | `universe-messaging-service:publish` | kernel 0.5.1+ / 0.5.7+ ([Live debug](live-debug.md)) |
| Roblox server logs per JobId | `universe:read` | kernel 0.5.6+ sends the place version |
| Roblox page acquisition, Demographics cards | `universe.analytics:read` | ([The explorer](explorer.md#roblox-parity)) |
| Map export | `universe.place.luau-execution-session:read` and `:write` | ([Recordings and maps](recordings-and-maps.md#export)) |
| Map "out of date" check | `asset:read` | falls back to the place version the fleet reports |
| Roblox crash dumps | `universe.crash-dump:read` (Roblox may allow it on personal keys only) | `OPENCLOUD_OBSERVABILITY_KEY` if set, else `OPENCLOUD_API_KEY`; `TYPETORCH_UNIVERSE_ID` ([crash dumps](fleet-and-alerts.md#roblox-crash-dumps)) |
| Experience notifications | `user.user-notification:write` | `OPENCLOUD_NOTIFY_KEY` if set, else `OPENCLOUD_API_KEY` ([Notifications](notifications.md)) |

The key is sent only in the `x-api-key` header to Roblox and never logged. The game repo's own Open Cloud key (deploys,
the settings record) is separate: [Security model](security.md#keys-and-tokens).

The TypeTorch mobile app has its own Open Cloud key, kept only on the phone. The backend never receives it, and the app
never sends its key to a backend: [The mobile app](mobile-app.md#open-cloud-key).
