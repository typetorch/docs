# Running the backend

The day-to-day side of the self-hosted [backend](https://github.com/typetorch/backend): settings you change without a
redeploy, its own alerts, the audit log, backups, disk space, its own performance, the API docs, and the Open Cloud
key's scopes. Setting it up is in [Fresh setup](../getting-started/fresh-setup.md) and the backend README
([Deploy on Coolify](https://github.com/typetorch/backend#deploy-on-coolify),
[Run it on a VPS without Docker](https://github.com/typetorch/backend#run-it-on-a-vps-without-docker)).

The backend is unversioned: it runs from a checkout or its Docker image, and this page follows its main branch. The
explorer pages named here (Settings, Backend stats, Audit log) are under **Admin**, for members whose groups give the
permission (owners hold them all; [Keys, groups and members](#keys-groups-and-members), [The explorer](explorer.md)).

Contents: [Environment](#environment) · [Keys, groups and members](#keys-groups-and-members) ·
[Runtime settings](#runtime-settings) · [Backend alerts](#backend-alerts) ·
[Audit log](#audit-log) · [Backups and restore](#backups-and-restore) · [Disk space](#disk-space) ·
[Moving the backend](#moving-the-backend) · [Backend stats](#backend-stats) · [Deploys on Coolify](#deploys-on-coolify) ·
[API docs for agents](#api-docs-for-agents) · [Open Cloud key scopes](#open-cloud-key-scopes)

## Environment

Everything starts as an environment variable (Coolify's environment, a systemd `EnvironmentFile`, or `--env-file`).
The server refuses to start without the two required ones:

| Variable | What |
|---|---|
| `TYPETORCH_API_KEY` | the fleet key: game servers send data with it, it reads nothing. 32+ characters. `TYPETORCH_FLEET_KEY` is the same setting under a newer name: set one of them (both with different values = the server won't start) |
| `TYPETORCH_ADMIN_TOKEN` | the admin key, for the CLI and the explorer's token login. 32+ characters, different from the fleet key |

Both show up as built-in keys in [Keys, groups and members](#keys-groups-and-members).

The full list (public URL, proxies, sign-in, Open Cloud, retention, limits, DuckDB): the backend README's
[Settings](https://github.com/typetorch/backend#settings). Values are never printed; the startup line and `/healthz`
only say whether something is set.

## Keys, groups and members

Every caller of the backend holds **permissions**. They come from the **groups** it is in. Machines use **keys**;
people sign in with Roblox and are **members**. One check before every route decides: `401` without a known
credential, `403 { error, need }` (with the missing permission) without the permission. Model and code: plans/38 and
the backend README's [Permissions, groups and members](https://github.com/typetorch/backend#permissions-groups-and-members).

### Which key is which

| Key | Id in the key list | Where it is set | Who uses it | Group |
|---|---|---|---|---|
| Admin key | `env:admin` | `TYPETORCH_ADMIN_TOKEN` | your CLI (the game repo's `.env`) and the explorer's token login | admin |
| Fleet key | `env:fleet` (`env:fleet-previous` during a rotation) | `TYPETORCH_API_KEY` or `TYPETORCH_FLEET_KEY` (+ `_PREVIOUS`) | game servers send data with it (the signed settings record's `backend` section) | fleet |
| Lookup key | `env:lookup` | `TYPETORCH_LOOKUP_TOKEN` (optional) | scripts and agents that turn a pid into a UserId | lookup |
| Named keys `ttk_<id>_<secret>` | their id | made with the CLI or on the Settings page, Access, Keys | bots, agents, MCP clients, dashboards | the groups you give them |

- The `env:*` keys are listed but can't be revoked from the API: change the variable in the backend's environment and
  redeploy.
- The admin key never works on the game routes, even though the admin group holds `ingest:write`. Keep it out of game
  servers.
- Give every tool its own named key in the smallest group that does the job, never the admin key.
  Details on making, listing and revoking keys: [API keys](api-keys.md).

### Groups

Built-in groups exist on every backend and can't be edited or deleted:

| Group | Permissions | Who is in it |
|---|---|---|
| `admin` | all | the admin key, the owners (the CLI's access list), admin keys |
| `fleet` | `ingest:write` | the fleet key, game keys |
| `viewer` | `explorer:read`, `analytics:sql` | the Viewers setting (`TYPETORCH_WEB_VIEWERS`), read-only keys (MCP) |
| `analyst` | `explorer:read`, `analytics:sql`, `identity:resolve` | notebooks, agents that also resolve pids to UserIds |
| `support` | `identity:resolve`, `players:read` | support bots |
| `lookup` | `identity:resolve` | the lookup key, lookup keys |

A **custom group** is a name, a description and any permissions from the list below (Settings, Access, Groups, or
`POST /v1/admin/groups`). It can't take a built-in name, and a group with keys or members in it can't be deleted (409).
A change to a group's permissions applies to everyone in it on their next request.

### Permissions

| Permission | What it allows |
|---|---|
| `ingest:write` | game data in: events, error logs, identities, the game side of the fleet API, notification intents (a Bearer key only) |
| `identity:resolve` | `GET /v1/identity/resolve` (pid <-> UserId) |
| `players:read` | one player's allowed rows and summary ([API keys: per-player endpoints](api-keys.md#per-player-endpoints)) |
| `explorer:read` | every read the explorer makes, the named queries, the MCP server (`/v1/mcp`) |
| `analytics:sql` | free-form SQL (`POST /v1/sql`) |
| `sensitive:read` | owner-only details: server IPs, private ban reasons, notification per-player views, the server's settings and storage, alert rules, the audit log |
| `settings:write` | change runtime settings, send a test alert, preview error drop rules, ack alerts |
| `experiments:write` | change experiments and live events |
| `notify:manage` | the notification admin routes (config, keys, test, send) |
| `maps:manage` | map and animation exports, map overrides |
| `queries:write` | create, edit and delete saved queries |
| `fleet:debug` | remote debug: watches, commands, streams, the live map, the debug audit |
| `data:manage` | erasure, the identity backfill, backups, the migration, backend stats |
| `access:manage` | keys, groups, members, mobile app sessions, trusted browsers |

A few routes take the env admin key only, whatever a named key holds: the owner list (`PUT /v1/access`), the trust-link
signing keys (`PUT /v1/access/keys`), the export API and starting or steering a migration.
`GET /v1/admin/permissions` lists every permission, group and route with the permission it needs.

### Members

A member is a Roblox UserId in one or more groups. People sign in to the explorer and the
[mobile app](mobile-app.md) with Roblox (or typetorch.dev) and get what their groups give. This replaces the separate
owner and viewer lists; those lists now feed members:

| Source | Where it is changed | Group |
|---|---|---|
| `settings` | the owners in the game's signed settings, sent by the CLI on every settings write | admin |
| `env` | the Viewers setting (`TYPETORCH_WEB_VIEWERS` or the Settings page) | viewer |
| `explorer` | Settings, Access, Members, or the CLI's `members` commands | any groups |

- `settings` and `env` rows are read-only on the Members tab: change them where they come from.
- A Roblox user in no group can't sign in. A removed member, or a group change, applies on their next request.
- A browser that signed in through typetorch.dev and was never trusted stays read-only (at most what a viewer holds).

### Rules for changing access

- `access:manage` is needed to change keys, groups or members.
- You can only give or take away permissions you hold yourself (no granting up).
- Nobody can revoke or edit the key they call with, or remove their own admin membership. The admin key always exists,
  so the admin group never loses its way in.
- Every change is in the [audit log](#audit-log) (`keys.*`, `groups.*`, `members.*`: who, and the groups before and
  after; never a key).

### Who am I

`GET /v1/auth/me` (the same answer as `GET /v1/auth/check`) returns the caller's `permissions` and `groups`, plus `role`
for older clients. A key also gets `key: { id, name, role, groups, builtIn }`.

### The CLI

From the game folder, with the admin key (`TYPETORCH_ADMIN_TOKEN`) in `.env` and `backend.url` in typetorch.json.
These commands are being added in a newer CLI (0.x+); CLI 0.19 has `keys create --role` (still accepted: the role maps
to the group of the same name, `game` to `fleet`), and the [HTTP routes](#over-http) work with any CLI.

| Command | What |
|---|---|
| `typetorch apikeys create --name <name> --group <group>[,<group>] [--expires 365d]` | make a key; prints it once |
| `typetorch apikeys list` | the keys, the built-in `env:*` keys first |
| `typetorch apikeys revoke <id>` | revoke a key at once |
| `typetorch groups list` | the groups and their permissions |
| `typetorch members list` | the members, their groups and source |
| `typetorch members add <userId> --group <group>[,<group>]` | add a Roblox user |
| `typetorch members remove <userId>` | remove one (only `explorer` members) |

```sh
bun run typetorch apikeys create --name claude-mcp --group viewer --expires 90d
```

### Over HTTP

All need `access:manage`.

| Route | What |
|---|---|
| `GET` / `POST /v1/admin/keys`, `PATCH` / `DELETE /v1/admin/keys/<id>` | list, create (`{ name, groups, expiresDays? }`), change groups, revoke |
| `GET` / `POST /v1/admin/groups`, `PATCH` / `DELETE /v1/admin/groups/<name>` | custom groups |
| `GET` / `POST /v1/admin/members`, `PATCH` / `DELETE /v1/admin/members/<userId>` | members (`{ userId, groups, note? }`) |
| `GET /v1/admin/permissions` | the permission list, the groups, the route table |

### Upgrading

- **Nothing to do.** The env variables keep their names and values and become the built-in keys. Existing named keys
  move to the group of their old role (`game` becomes `fleet`). Owners and viewers become members. Game servers send
  exactly what they sent before; no kernel, framework or CLI change is needed.
- Optional: rename `TYPETORCH_API_KEY` to `TYPETORCH_FLEET_KEY` on Coolify (same value). Don't set both with different
  values.
- The ids `env:api` / `env:api-previous` are now `env:fleet` / `env:fleet-previous`.
- What changed for callers: analyst keys can now read explorer pages (`explorer:read`); a key with `explorer:read` can
  be pasted into the explorer's token login; a `403` names the missing permission in `need`.
- **Rolling back** to an older backend: first revoke or re-group keys that fit no old role (viewer-only keys, custom
  groups), or the older build answers 500 for them and for the key list. Members added on the Access tab and custom
  groups have no effect on an older build.

## Runtime settings

A running container can't re-read its environment, so the explorer's **Settings** page changes a short list of settings
while the server runs. The environment gives the default, a value saved on the page wins, and **Reset to env** goes
back. A change applies to the next request; nothing restarts.

| Group | Settings |
|---|---|
| Alerts | the alert webhook (a secret: never shown again), its format, the levels sent; **Send test alert** (3 a minute) |
| Backend alerts | the master switch, repeat window, hourly cap, and per rule on / off, level and thresholds ([below](#backend-alerts)) |
| Access | viewers (Roblox UserIds in the built-in viewer group, [members](#members) with source `env`), the admin allow list, the admin token login. Keys, groups and members are on the **Access** tab ([above](#keys-groups-and-members)) |
| Rate limits | ingest per address and per server, error logs per address, new servers per minute, and the busy 503's limits (raw backlog, requests in flight; [Emergency scale-ups](emergency-scale-ups.md#first-the-game-keeps-running)) |
| Retention | analytics history, raw archives, error logs, the audit log, the deploy history; error kinds and rows per day; error drop rules (the Errors page edits them) |
| API keys | requests a minute per [named key](api-keys.md), the events support keys may read |
| Notifications | pause, dry run, the send rate, the daily cap clock, when presence goes stale, per-kind switches ([Notifications](notifications.md)) |

- **Lockout guards:** an allow list that wouldn't include your own address is refused (409); turning off the token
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
lockouts, settings changes (old and new values; the webhook URL only as set / not set), the owner list, trusted
browsers, alert acks, erasure (counts only), backups, live events, remote debug watches and commands, the CLI's release
starts and marks, experiment changes prepared on the Experiments page, and any other write by a signed-in caller.

- Each entry: the time, who (`admin token`, `roblox user <id> (<name>)`, `typetorch.dev user <id> (<name>)`,
  `api key`, ...), the role, how (`bearer` or `cookie`), the address, the action, the outcome (`ok`, `failed`,
  `refused`), the HTTP status and the details.
- **Never a secret:** tokens, keys, secrets and the webhook URL become `[redacted]`.
- Kept `TYPETORCH_AUDIT_KEEP_DAYS` days (365; the `auditKeepDays` runtime setting), at most 200,000 rows.
- The **Audit log** page filters by actor, action and outcome; `GET /v1/admin/audit?actor=&action=&outcome=&since=&until=`
  (admin) pages through it.

## Backups and restore

A backup is consistent and safe while the server runs: SQLite by `VACUUM INTO`, DuckDB copied and the Parquet day files
hard-linked between the warehouse's jobs, the notifications database, plus the small state files (access list,
runtime settings, trusted browsers, the settings copy, the instance key, the notification signing keys, erasure and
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
`GET /v1/admin/backups`, and in `/healthz` for the admin token. With the fleet part on, a `disk_low` alert goes out
like any fleet alert. To make room: shorter retention on the Settings page, fewer local backups, or a bigger volume.

## Moving the backend

The steps for a new server, moving analytics to Cloudflare Basin and back, and several ingest servers are in
[Emergency scale-ups](emergency-scale-ups.md#3-move-to-another-server). The operator facts:

- **Export API** (`/v1/admin/export/*`): read-only, one export at a time, 120 requests a minute. It takes the env admin
  token as a Bearer only: no browser session, no web role, no named key, no game key.
- **Migration** (`/v1/admin/migrate`): `GET` (the status) is for the admin role. Starting, pausing, resuming, cancelling
  or resolving a page is `POST`, and it takes the env admin token only (a named key gets `403`).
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
  `GET /healthz` with the admin token (`queue`, `ingest`).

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
| `GET /docs` | Swagger UI over it; **Authorize** takes any key (`ttk_...` or an env key), or uses your explorer session. Each route shows the permission it needs (`x-permission`) |
| `GET /llms.txt` | what this server is, for an LLM agent, with links to the spec, the backend README, these docs and the source |

They hold no data or settings and need no credentials, but answer 404 outside `TYPETORCH_ADMIN_ALLOW_IPS` like the
explorer. Point an agent at `https://<backend>/llms.txt`, and give it a named [API key](api-keys.md) in the narrowest
group that does the job (`viewer` to read, `analyst` to also resolve pids, `lookup` for ids only), never the admin key.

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
| Experience notifications | `user.user-notification:write` | `OPENCLOUD_NOTIFY_KEY` if set, else `OPENCLOUD_API_KEY` ([Notifications](notifications.md)) |

The key is sent only in the `x-api-key` header to Roblox and never logged. The game repo's own Open Cloud key (deploys,
the settings record) is separate: [Security model](security.md#keys-and-tokens).

The TypeTorch mobile app has its own Open Cloud key, kept only on the phone. The backend never receives it, and the app
never sends its key to a backend: [The mobile app](mobile-app.md#open-cloud-key).
