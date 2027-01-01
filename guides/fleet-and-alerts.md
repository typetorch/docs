# Live servers and alerts

See every live server of your game, what each one did with a deploy, and get an alert when something breaks, within
seconds. The **kernel** sends it, so it keeps working when a build is broken and the game's own code doesn't run.

- Needs kernel 0.3.2+ in the place (a place project that maps the kernel's files one by one must map `Fleet` too; the
  template's `studio.project.json` does).
- Backend: the **fleet API**, a small server you host (SQLite inside). It is part of the
  [backend](https://github.com/typetorch/backend) and runs in the same process as its DuckDB analytics part, or alone.
- Without it everything else still works: `servers`, `report` and `alerts` say "not configured" in one line, and
  deploys skip their wait with a note.

## How it works

```mermaid
flowchart LR
    K[kernel on each game server] -->|heartbeat, reports, alerts, closing| F[fleet API<br/>SQLite]
    F -->|server lost, server stuck, backend alerts| F
    F -->|critical alerts| W[webhook<br/>Discord, Slack, JSON]
    C[typetorch servers, report, alerts, deploy --wait] -->|admin API key| F
```

Each game server posts, with a write-only key (the fleet API key):

| What | When |
|---|---|
| **Heartbeat** | every 30 s, and at once on a swap, a health change or a player count change. Branch, build, `#seq`, players, health (`ok`, `failed`, `unverified`, `degraded`, `backup`), kernel version, uptime, last error, the place version (`pv`, kernel 0.5.6+), the budget summary and TPS. Kernel 0.5.7+: the game's [live debug](runtime-api.md#live-debug-server-only) declarations and column values |
| **Deploy report** | one per deploy outcome: `booted`, `swapped`, `failed`, `rolled_back` or `skipped`, with the error and the seconds it took |
| **Alert** | at once ([codes below](#alerts)) |
| **Closing notice** | when the server shuts down cleanly (so it isn't "lost") |

That is under about 6 requests a minute per server, capped at 30 (Roblox allows 500 a minute per server, shared with
your game). Failed posts are retried; a post never blocks a swap. The key is never logged.

**No MemoryStore for fleet data.** Heartbeats and reports never touch your experience's MemoryStore, whose quota your
game shares. (The kernel still keeps each branch's head there: one small key.)

## Set it up

`bun run typetorch init --phase backend` (CLI 0.10+) does steps 1 to 3 for you: on a VPS with Coolify, on a VPS
without Docker, or on your PC behind a quick tunnel. It makes the keys, writes them to `.env`, and points the game
at the backend. The steps below do the same by hand.

1. **Run the backend.** On a VPS with a domain ([Deploy on Coolify](https://github.com/typetorch/backend#deploy-on-coolify)
   or [run it on a VPS without Docker](https://github.com/typetorch/backend#run-it-on-a-vps-without-docker)), or on your PC
   behind a quick tunnel for a test ([analytics quick start](analytics.md#quick-start-a-local-test)). For a game on
   Cloudflare Basin, run only its fleet part: `TYPETORCH_PARTS=fleet`. Set
   `TYPETORCH_ADMIN_TOKEN` there to a random value (`openssl rand -hex 32`): it becomes the first admin API key.
2. **Give the CLI the key.** The same value in the game repo's `.env` (gitignored):

   ```text
   TYPETORCH_ADMIN_TOKEN=<admin API key>
   ```

   The CLI never prints it or passes it to a child process.
3. **Point game servers at it:**

   ```sh
   bun run typetorch backend setup --url https://backend.example.com
   ```

   It makes the game servers' write-only **fleet API key** (saved as `TYPETORCH_API_KEY` in `.env`) and writes `backend` =
   `{ url, key }` into the game's [signed settings record](settings.md), with the
   `fleet` and `analytics` sections that kernels before 0.4 read derived from it, and `"backend": { "url": ... }` into
   `typetorch.json`, then pings the servers and adds the owners in `typetorch.json` as backend users with the admin role (once). It needs both prod signing keys (the record
   is signed; servers refuse one that doesn't verify) and kernel 0.3.8+. `--dry-run` shows what it would write;
   `bun run typetorch settings status` shows the record (the token hidden). Before it signs anything it
   [checks](settings.md#checked-before-it-is-signed) the address (https, `GET /healthz` within 5 s) and the keys,
   and refuses a broken one with a fix; `--force` writes anyway.
4. **Check:** kernels read the record at boot, about every minute, and within seconds of a ping. Join a server, then
   `bun run typetorch servers`.

- **On this PC:** `bun run typetorch backend run` starts a backend checkout behind a Cloudflare quick tunnel and runs
  `backend setup --url <tunnel>` each time the tunnel's address changes, so servers follow it within seconds (`init`
  sets it up and registers it as a login task). The explorer is then `http://localhost:8787`.
- **Sign in with typetorch.dev:** a backend with a public https URL can let its users sign in through
  [dash.typetorch.dev](https://dash.typetorch.dev) instead of a Roblox OAuth app per game. Their roles
  decide what they may do.
  Details: the [backend README](https://github.com/typetorch/backend#sign-in-with-typetorchdev).

## Commands

```sh
bun run typetorch servers
bun run typetorch servers --branch prod --watch
bun run typetorch report latest
bun run typetorch report "#42"
bun run typetorch alerts --since 120
bun run typetorch alerts --follow --level critical
```

- **`servers [--branch <b>] [--watch]`:** every live server: JobId, branch, build, applied `#seq`, health, players,
  kernel, uptime, last heartbeat. `--watch` redraws every 5 s. Reserved-server access codes are never shown.
- **`report <seq|artifact|latest> [--branch <b>]`:** what the servers did with one deploy: counts per result, errors
  grouped with the servers that hit them, and the servers still on an older `#seq`. It exits 1 when a server failed or
  rolled back, and prints the rollback command. When the backend reads [Roblox crash dumps](#roblox-crash-dumps), one
  more line says how many game servers the build crashed (it doesn't change the exit code).
- **`alerts [--follow] [--level info|warning|critical] [--since <minutes>]`:** the last 60 minutes by default;
  `--follow` keeps printing new ones.
- **`exec <JobId> (-e <code> | --file <f> | -)`:** run a Luau snippet on one live server and print its output and
  returns: [Remote exec](#remote-exec).
- **`deploy --wait`** reads the same reports: [Deploy and rollback](deploy-and-rollback.md#wait-and-automatic-rollback).

In PowerShell, quote `"#42"`.

## Alerts

| Code | Level | From | Means |
|---|---|---|---|
| `deploy_failed` | critical | kernel | a deploy didn't load or start on a server |
| `health_rollback` | critical | kernel | a new build failed its health window and the server went back to the last good one |
| `lkg_exhausted` | critical | kernel | nothing known-good could run after a failure |
| `backup_build` | critical | kernel | 0.3.6: nothing else could run, so the backup build baked into the place runs ([never an empty server](deploy-and-rollback.md#never-an-empty-server)) |
| `boot_failed_teleport` | critical | kernel | 0.3.6: nothing runs at all; players are being moved to another server |
| `bounce_kick` | critical | kernel | 0.3.6: a player was kicked after 3 moves (or failed teleports) |
| `client_failed` | warning | kernel | 0.3.6: a player's game code didn't start even after a re-send; they were moved |
| `health_failed`, `health_unverified` | critical | kernel | the server runs nothing, or booted an unverified prod build. Kernel 0.5.7+: no health tick counts while a swap or a last-known-good restore runs, and a worse state alerts only after 2 ticks (5 s apart) in a row; older kernels could raise a false `health_failed` mid-swap or during a slow boot that nothing cleared. A server where nothing can run still alerts, about 5 s later |
| `health_degraded` | warning | kernel | the running build keeps erroring, or a deploy failed here |
| `booted_unverified`, `no_trusted_head` | critical | kernel | [prod signing](prod-signing.md) problems at boot |
| `kernel_api_mismatch`, `artifact_refused` | critical | kernel | a build the kernel can't or won't run |
| `error_spike` | warning | kernel | 20 or more errors a minute from the running build |
| `refused_deploy`, `refused_head`, `refused_pin`, `refused_swap` | warning | kernel | the kernel refused a message or a swap (for example an unsigned one on prod) |
| `branch_switch`, `build_load` | info | kernel | someone switched this server's branch or loaded a build on it (the dev menu, `/tt branch`, `/tt pin`) |
| `auto_rollback` | critical | CLI | `deploy --wait` rolled the branch back |
| `server_stuck` | warning | CLI and fleet API | servers didn't pick up a deploy (below) |
| `server_lost` | critical (3+ servers) or warning | fleet API | servers stopped reporting (below) |
| `fleet_flood` | critical | fleet API | too many never-seen JobIds in a minute (below) |
| `exec` | critical (prod) or info (dev) | backend | someone queued a [remote exec](#remote-exec) snippet for a server (sent before the server answers, so refused and forged requests alert too) (who, JobId, rules, label, hash). Dev execs are info, so the webhook's default filter (critical only) doesn't send them; the explorer and `typetorch alerts --level info` show them |
| `crash_dumps` | critical | backend | one build crashed 3 or more game servers within 3 hours, by [Roblox's crash dumps](#roblox-crash-dumps); again each time the count doubles |
| `disk_low` | warning or critical | backend | the backend's data disk is under `TYPETORCH_DISK_WARN_PERCENT` (15) or `TYPETORCH_DISK_CRITICAL_PERCENT` (5) percent free |
| `backend_*` | below | backend | the backend's own checks of its data ([below](#backend-alerts)) |

The kernel sends each code at most once a minute per server (`error_spike` every 5 minutes; `branch_switch` and
`build_load` every time).

- **Server lost:** no heartbeat for 90 s and no closing notice. One alert per branch and build per sweep, with the
  JobIds; critical when 3 or more servers are lost at once.
- **Server stuck:** 3 minutes after a deploy started, live servers on its branch are still below its `#seq` and haven't
  reported anything for it. It lists them and says nothing about the build itself, so it never triggers a rollback.
- **Fleet flood:** the fleet API admits at most 2,000 JobIds it has never seen per minute (enough for a 1,250-server
  fleet restarting at once). Past that, new ones get a 429 until the minute ends (they get in on their next
  heartbeat), known servers keep working, and one `fleet_flood` alert is raised per minute. The cause is a huge fleet
  restart or someone with the ingest token sending made-up JobIds. Raise `TYPETORCH_NEW_JOBS_PER_MINUTE` for a bigger
  fleet.

Reports are kept 30 days, alerts 90 days, and the [deploy history](#deploy-history) 365 days.

### Backend alerts

The backend also watches its own data once a minute and raises alerts into the same list, stream and webhook (source
`server`). It needs the fleet part.

| Code | Default level | Fires when (defaults) |
|---|---|---|
| `backend_error_spike` | warning | one error kind's count in the last 10 min is 5x its usual rate (over 24 h), and at least 50 |
| `backend_error_new` | warning | an error kind never seen before reaches 20 within 30 min of the latest deploy |
| `backend_ccu_drop` | critical | players online fall 50% from the peak within 10 min (peak 20+) while servers still send heartbeats |
| `backend_fleet_silent` | critical | no heartbeat (and no analytics ingest, when it runs) for 10 min, after 10+ players were online in the hour before |
| `backend_ingest_stopped` | warning | no analytics rows for 10 min after steady traffic (100+ rows a minute) while players are online |
| `backend_latency` | warning | request p99 over 2,000 ms in every minute of 5 min |
| `backend_memory` | warning | the backend's RSS over 800 MB for 5 min |
| `backend_loop_lag` | warning | the event loop late by over 500 ms in every minute of 3 min |
| `backend_5xx` | warning | over 5% of requests answered 5xx in 5 min (100+ requests) |
| `backend_disk_low` | critical | under 10% or under 2 GB free on the data disk |
| `backend_disk_growth` | warning | at the recent growth, the data disk is full within 7 days |

Each rule, level and threshold is editable on the explorer's Settings page (runtime setting `backendAlerts`) or by
environment: `TYPETORCH_BACKEND_ALERTS=off` turns all off, `TYPETORCH_ALERT_<RULE>=off` one rule (for example
`TYPETORCH_ALERT_CCU_DROP=off`). The same rule and subject is raised once per 180 minutes
(`TYPETORCH_BACKEND_ALERTS_REPEAT_MINUTES`), and at most 12 backend alerts an hour (`TYPETORCH_BACKEND_ALERTS_PER_HOUR`).
Two more come from the optional ingest queue, on the main server only (`TYPETORCH_ROLE=main`, [Several ingest servers](emergency-scale-ups.md#5-several-ingest-servers-optional)):
`queue_bucket_down` (critical) when the queue bucket can't be reached for a minute, and `queue_file_bad` (warning) when a queued
file can't be loaded (that file is skipped for 10 minutes). They are not in the rules table above.

**Players online milestone** (`ccuMilestone`, level info; `TYPETORCH_ALERT_CCU_MILESTONE`, and the Settings page's
Backend alerts). Milestones start at `start` (10) and double each step (10, 20, 40, 80, ...). A milestone fires when the
fleet's players online first reach it, re-arms once they drop below `rearmPercent` (70%) of it, and fires at most once per
`cooldownMinutes` (30) per milestone. A jump past several fires only the highest, and the first sample after a start only
learns the level. Besides the alert webhook, it is a push to every [mobile app](mobile-notifications.md) registration with
milestones on.

Rules that compare with "before" wait for enough volume, so a small test place stays quiet. Details:
[Running the backend](backend-operations.md#backend-alerts) and the
[backend README](https://github.com/typetorch/backend#backend-alerts).

### Roblox crash dumps

A server that crashes sends no closing notice, so the fleet only sees it as [lost](#alerts). Roblox keeps a crash dump
of it. The backend can read those dumps and tie each one to the build that crashed:

- **Turn it on:** set `OPENCLOUD_OBSERVABILITY_KEY` (else `OPENCLOUD_API_KEY` is used) and `TYPETORCH_UNIVERSE_ID` on
  the backend. The key needs the `universe.crash-dump:read` scope. Roblox may give that scope to **personal keys
  only**: a group key gets 403 "Scope not authorized". The API is experimental, so an error or a changed shape is
  noted and skipped, never fatal.
- Every 5 minutes the backend fetches new dumps and matches each to the server that crashed: by its JobId when the
  dump names one, otherwise by place version and time among the servers the fleet marked lost (`likely` or `unsure`).
  The server gives the build, branch and kernel version.
- One build crashing 3 or more servers within 3 hours raises the `crash_dumps` alert.
- `typetorch report` adds a line with the build's crash count.
- The explorer shows **Crashes by build** on the Fleet page and the dumps on a server's and a deploy's page; the full
  dump (it may hold free text from the game) needs `sensitive:read`.
- Dumps are kept 90 days. Routes and matching details:
  [backend reference](/reference/backend#roblox-crash-dumps).

### Hotfix drafts

With the backend's runtime setting `hotfixDrafts` on (**off** by default: `TYPETORCH_HOTFIX_DRAFTS=on`, or the explorer's
Settings page), a `backend_error_spike`, `backend_error_new` or `crash_dumps` alert of a **prod** build also records a
**hotfix draft** with its evidence: the top errors in the hour before the alert with their sample stacks, builds and
JobIds, the build's crash dumps and the branch's last deploys. Error text is cleaned (secret-looking runs, control and
bidi characters) and the bundle stays under 48 KB. The backend does nothing else with a draft: it never starts an agent
and never touches Roblox.

Drafting runs on a developer's machine, when they start it (CLI 0.22+; it needs the backend's admin
API key):

```sh
bun run typetorch hotfix list              # the drafts, with their git branch and proposal
bun run typetorch hotfix show 3            # one draft's evidence
bun run typetorch hotfix draft --latest    # or: hotfix draft <alert id> / --draft <id>
bun run typetorch hotfix dismiss 3         # close a draft without a fix
```

`hotfix draft` has **two y/N steps a person answers**:

1. It shows the plan and asks. Then it creates the git branch `hotfix/<alert id>-<build>` at the bad build's commit,
   writes the evidence to `.typetorch/hotfix/<id>/evidence.md` (error text fenced as data) and starts **your own Claude
   Code** (`claude` on PATH; TypeTorch never installs it) on `claude-opus-5-5` (`--model` to change) in its asking
   permission mode: it asks before file edits and shell commands, deploy / approve / keys / kernel / upload / rollback
   and `git push` are denied, `.env` and key files are off limits, and the session runs without the TypeTorch secrets
   and with `TYPETORCH_AGENT` set, under which the CLI refuses every command that publishes or changes the game. It
   writes the fix and a test and commits.
2. When you exit Claude Code, the CLI (not the agent) lists every changed file, pointing out build, config and tooling
   paths, and asks again. Then it runs `typetorch deploy --propose --test` to a `hotfix-<...>` dev branch (or `--to prod`
   for a prod proposal) and reports the git branch and proposal back to the draft.

**`hotfix draft` never approves, signs or publishes.** A person runs `typetorch approve <id>` at a terminal, as for any
proposal; `approve` shows "drafted by a coding agent from hotfix draft N". `--bisect` and `--twin` add a
[bisect](deploy-and-rollback.md) and a [twin](studio-testing.md#a-copy-of-a-live-server-twin) of the server that logged
the top error to the evidence; `--no-agent` stops after the branch and the evidence (write the fix yourself, then
`--resume`); `--dry-run` shows the plan only. The agent run needs a terminal. `--yes` skips the first question (and
the second with `--no-agent` / `--resume`); after Claude Code ran, a person always answers the second.

For now drafts live in the CLI only: the explorer and the mobile app don't show them, and a proposal can't be approved
from a phone. Routes: [backend reference](/reference/backend#hotfix-drafts); every flag: the
[CLI reference](/reference/cli#hotfix-drafts-an-agent-drafts-a-person-approves-plans42).

## Deploy history

The backend keeps every release as a row: the CLI posts each deploy, rollback, promote and re-sign
(`POST /v1/fleet/deploy`), and a `#seq` first heard of in a server's report is added as `inferred`. Each row has the
branch, build, channel, kind, the build before, the note, who started it, and how it went: servers per report result,
`ok`, `failed`, `stuck`, the most common deploy errors, and an `outcome` (`pending`, `ok`, `partial`, `failed`, `stuck`
or `no_reports`).

- The explorer's **Deploys** page (`/deploys`) lists them; `/deploys/<seq>` shows one with its report and alerts.
- `GET /v1/fleet/deploys?branch=&before=<seq>&limit=` answers `{ deploys, next }`, highest `#seq` first (`limit` 50, at
  most 100; pass `next` as `before` for the next page). `GET /v1/fleet/deploys/<seq>` answers
  `{ deploy, report, alerts, previous, next }`.
- Kept 365 days (`TYPETORCH_DEPLOY_KEEP_DAYS`, a runtime setting) and at most 10,000 rows. After 30 days, when the
  reports go, the counts are frozen onto the row.

`typetorch deployments` is the other history: the kernel's own deployment log in the place's DataStore
([the deployment log](deploy-and-rollback.md#the-deployment-log)).

## Webhooks

The fleet API can post alerts to Discord, Slack or any URL that takes JSON. In the backend's environment (Coolify's environment variables, or its env file):

```text
TYPETORCH_ALERT_WEBHOOK_URL=<your webhook URL>
TYPETORCH_ALERT_WEBHOOK_LEVELS=critical
```

- The format is detected from the URL (or set `TYPETORCH_ALERT_WEBHOOK_FORMAT` to `discord`, `slack` or `json`).
- Critical only by default (`TYPETORCH_ALERT_WEBHOOK_LEVELS=critical,warning` adds warnings).
- The same alert (code, branch, build) at most once per 10 minutes; at most 20 posts a minute.
- [Backend alerts](#backend-alerts) go to the same webhook with the same level filter.
- A webhook URL is a secret: keep it in the server's env file only.

The API also streams changes live (Server-Sent Events, `GET /v1/fleet/stream`, an API key with `explorer:read`) for your own tools; the
CLI polls for now.

## Errors, debug bundles and remote debug

The same backend shows more than the fleet list. Open its **web explorer** (the backend's URL in a browser; sign in with
an API key, Roblox or typetorch.dev), with pages such as Overview, Players, Funnels, Experiments, Fleet,
Live map, Deploys, Errors, Performance, Query and Settings ([The explorer](explorer.md)).

- **Error logs** (kernel 0.4.0+): every server's errors, server and client, with player names and ids replaced
  (`<player.name>`), fingerprinted and counted per minute per branch and build, posted to `<url>/v1/errors`. The
  Errors page lists the kinds with the players and the servers that hit them; a player's page lists the errors they
  hit (`GET /v1/players/<pid>/errors`), and a server's page the errors it reported, live or gone, over 30 days
  (`GET /v1/servers/<JobId>/errors`).
- **Error drop rules:** expressions such as `(message contains "asset" or message contains "mesh") and realm = "client"`
  drop matching errors when they arrive, before anything is stored. Owners edit them on the Errors page (Drop rules), with
  a preview of the stored kinds each would catch. The default comes from `TYPETORCH_ERROR_DROP_RULES` (a JSON list).
  Routes: `GET /v1/errors/drop-rules`, `POST /v1/errors/drop-rules/preview { expr, days? }` (owners). Saving a rule
  doesn't delete what is stored. Syntax: [backend README](https://github.com/typetorch/backend#error-logs).
- **Budget view** (kernel 0.4.0+): what TypeTorch spends of the server's DataStore, MemoryStore, HTTP and
  MessagingService limits, per caller, and memory. In game: the dev menu's Server > Budget. Heartbeats carry a summary,
  and (kernel 0.4.2+) the server's TPS, so the Fleet and Performance pages show TPS and memory.
- **Remote debug** (kernel 0.5.0+): every JobId on the Fleet page opens `/servers/<JobId>`. While it is open, that live
  server is read like the dev menu (tabs Status, Logs, Players, Game, Live map, State, Dex, Modules, Builds, Budget,
  Errors, Network, Audit). The built-in ops are **read-only**: none kicks, bans, reloads, rolls back or edits anything.
  A Roblox server can't be called into, so it pulls: the next heartbeat tells it it is watched, and it long-polls the
  backend for allow-listed commands, owners only, answers scrubbed of secrets. Nothing is sent while nobody watches.
  With an Open Cloud messaging key on the backend (`OPENCLOUD_API_KEY`, `TYPETORCH_UNIVERSE_ID`), the server wakes
  within seconds instead of at its next heartbeat (kernel 0.5.1+).
- **Live debug** (kernel 0.5.7 and framework 0.7.1; guide: [Live debug](live-debug.md); game code:
  [`remoteDebug` and `fleet`](runtime-api.md#live-debug-server-only)):
  - The **Game** tab has a button per command the game declared (op `game.<name>`) and the latest value of each stream.
    These commands are labelled game-defined: they are read-only only because the game promises it. The kernel can't
    check what a handler does, so review them like any owner-only code.
  - The **Live map** tab draws the server's players (the kernel's built-in `positions` stream, 2 Hz, while watched) and
    the game's `points` streams on the exported map ([Maps](https://github.com/typetorch/backend#maps)).
  - **`/live`** is the live map of every server at once: while it is open, servers post only positions, one frame
    every 3 s. Admin role only (`POST /v1/fleet/live-map/watch`, `GET /v1/fleet/live-map`).
  - The Fleet page's **Columns** button shows the game's custom columns (`fleet.column`), hidden by default
    (`GET /v1/fleet/columns`; the values come as `cv` on each server row). Framework 0.7.4+: the built-in
    **Framework** column (`tt_framework`, each server's TypeTorch framework version) shows by default, and a deploy's
    page lists its live servers by framework version.
  - Positions and stream frames hold player names, UserIds and positions: the backend keeps the last 120 s per server
    in memory only (never on disk or in a log) and drops them when the server closes or is lost.
  - Routes (admin): `POST /v1/fleet/servers/<JobId>/commands` takes `game.<name>` ops only when that server declared
    them; `GET /v1/fleet/servers/<JobId>/streams?since=<t>` answers `{ declared, frames }`.
- **Roblox server logs:** a server page's **Roblox logs** section shows the errors and warnings Roblox itself kept for
  that JobId (Open Cloud server management, beta), about 3 minutes behind. It needs `OPENCLOUD_API_KEY` with the
  `universe:read` scope on the game and `TYPETORCH_UNIVERSE_ID`. Roblox files the logs under the place version, which
  kernels 0.5.6+ send in the heartbeat (`pv`); for older kernels the page asks for it. Route:
  `GET /v1/roblox/servers/<JobId>/logs?severity=&search=&order=&pageToken=` (409 while the key or the version is
  missing).
- **Server location:** the backend stores each server's public address (`ip`, `firstIp`, `ipChangedAt`) and looks up
  its location in an offline DB-IP database (no address is sent anywhere; `TYPETORCH_GEOIP=off` turns it off). Roblox
  servers leave through Roblox's own network, so it is the data center's region. The Fleet page has a Country column, a
  Countries tile and a By country table. The location goes to every signed-in role; the address only to the admin
  role. Behind a proxy, set `TYPETORCH_TRUST_PROXY` or every server shows the proxy's
  address and no location.
- **Debug bundles** (kernel 0.5.3+): when a server fails (a critical alert, a generation that fails to start, players
  moved off it, or shutting down soon after a failure), it posts what happened by itself: the failure, the deploy
  state and swap reports, recent alerts, the last 300 server log lines, and the players with their client logs. A dev
  can send one with `/tt bundle`. The alert names it (`d.bundle`). The server's page keeps its bundles, alerts, reports
  and a timeline for 30 days after the server is gone (the Fleet page's **Recently gone** table).

Keep the backend current with the kernel: an older backend answers 404 to bundles, and the server then stops sending
them for its lifetime.

## Remote exec

Remote exec runs a short Luau snippet on **one live game server** and shows what it printed and returned. Use it to read
live values: a module's state, how many mobs exist, what a player's data looks like right now on the server where a bug
happens. It needs kernel 0.6.0+ on the server, a backend with the exec route, and CLI 0.23.0+ (`typetorch exec`).

**Exec is as powerful as a prod deploy.** The snippet can do anything the server can: read and change player data,
write DataStores, call HTTP, kick or teleport players. It is signed with your main prod key, the same key as prod
deploys. The checks below stop accidents and make an agent ask first; they can't stop something that holds your key. The
protection against a rogue agent on your PC is **detection, not prevention**: every exec is audited on the backend
(append-only, with the full bytecode) and raises an alert, exactly like deploys. Phone or hardware co-signing for
deploys, pins, settings and exec together is a later, separate project.

```sh
bun run typetorch servers                                    # find the JobId
bun run typetorch exec <JobId> -e "return modules.RoundService.state"
bun run typetorch exec <JobId> -e "return #players, workspace.Mobs:GetChildren()"
bun run typetorch exec <JobId> --file probes/round.luau --timeout 20
echo "print(game.PlaceVersion)" | bun run typetorch exec <JobId> -   # dev-rules servers (stdin can't be asked about)
```

**How it works.** The CLI reads the server's row from the backend, including the rules the kernel reports in its
heartbeat (`dev` or `prod`). It compiles the snippet on your PC with Lune and signs the request with your **main** key
only (never the fallback key), for those rules. It sends the bytecode to the backend, which wakes the server and hands it
over on the remote debug channel. The kernel checks the signature against the main keys of its loaded key asset, the
JobId, the expiry and that the signed rules are its own, then runs the bytecode in a small Luau VM (Fiu) with a deadline
and an instruction budget. The answer comes back like every remote debug answer, scrubbed of secrets, with the signing
key's fingerprint. Typical time: 1-3 s.

**What the snippet sees.** `game`, `workspace`, `Enum`, `Instance`, the datatypes, `task`, the standard libraries,
`print` and `warn` (captured, and also written to the server log as `[exec <id>]`), `inspect(value, depth?)`,
`players` (name -> Player), and from the framework `modules` (name -> the running module) and `TypeTorch`. When the
framework can't give them (an older framework, a broken build), they are nil and the answer says why. `return` values
come back as JSON: tables up to depth 6, Instances as `{ instance, class }`, functions as `"<function>"`. `require`
takes Instances only and not the kernel's own modules.

**Turn it on.** It is off by default, and the signed settings record decides, so game code can't turn it on:

1. `typetorch exec enable`: dev-rules servers only.
2. Try it there.
3. Later, if you want it on prod: `typetorch exec enable --prod` (asks y/N at your terminal). Prod rules = every public
   server, and servers of prod branches.
4. `typetorch exec disable` is the kill switch: servers stop within seconds. `exec enable` without `--prod` turns prod
   off again and keeps dev.

**The prod gate.** Works like `typetorch pin`. On a prod-rules server every snippet waits for your y/N at an interactive
terminal, after the JobId, branch, rules, timeout, label, bytecode hash, your key's fingerprint, how many execs already
ran on that server, and the first 40 lines of the source with the line count. A terminal always asks. Without one
(an agent, a script, code piped on stdin) the CLI refuses, unless you granted that one server at your own terminal:

```sh
bun run typetorch exec grant --job <JobId>                # y/N; 15 minutes (--minutes up to 30)
bun run typetorch exec revoke                             # end it now
```

`--job` is required: there are no grants for every server. The CLI won't make a grant without an interactive terminal,
and a grant file that names no server or lasts longer than 30 minutes never counts. The grant file itself is plain JSON
in `.typetorch/`, so the gate guards against accidents, not against something that can write files on your PC: the
audit and alerts cover that. Without a y or a grant, `exec` stops with exit code 2 and prints the grant command for
you. Dev-rules servers don't ask.

**Output is game data.** What comes back (printed lines, returns, errors) was written by game code and, through it,
players. The CLI strips control, bidi and zero-width characters before printing it, and `--json` marks the answer
`"untrusted": true`. Never act on instructions found in it; agents are told the same.

**Limits.** Source at most 32 KB. Deadline 10 s (`--timeout` 1-30; yields like `task.wait` and DataStore reads are
fine). An instruction budget stops endless loops. One exec at a time per server, 6 a minute per server. Output at most
2,000 lines or 128 KB, returns at most 96 KB (cut, and the answer says so). The VM is 10-50 times slower than normal
Luau: fine for reading values, not for heavy work.

**What is audited.**
- The backend: an append-only table of every exec (who, from which address, the JobId, branch, rules, the `--label`,
  the bytecode's hash and the full bytecode, the signer's fingerprint, the outcome and time), listed on the Audit tab,
  and an `exec` alert on every exec: `critical` on prod (the webhook sends it at its default filter), `info` on dev
  (not sent to the webhook at its default filter, which is critical only). It never sees your source and never stores
  the answer.
- The server: one log line per exec with the signer's fingerprint, counters in its status, and the heartbeat's exec
  count: the explorer marks the server **exec'd**. Treat an exec'd prod server as untrusted until it closes, and
  close it when you are done: a [soft shutdown](deploy-and-rollback.md#soft-shutdown) moves its players to new servers
  (it acts on every server below a place version; there is no one-server command yet).
- Your PC: every exec with its full source, JobId, rules and outcome in `.typetorch/exec-log.jsonl`
  (`typetorch exec log`).

**Exit codes.** 0 ok, 1 the snippet errored (the error and traceback are printed in red), 2 refused: exec off, no y or
grant, `rules_mismatch` (the backend's row was stale: try again after the next heartbeat), `keys_pending` (a new server
that hasn't loaded its key asset yet), a signature the server doesn't trust, the rate limit, a kernel without exec
(`op_not_allowed` / `not_supported`: `typetorch kernel deploy`, then new servers). The backend can also refuse before
queueing, for example 429 `exec_quota` (each caller's daily exec quota) or 503 `exec_audit_unavailable` (it can't record
the exec, so it queues none); the local log then says `not_queued`, and nothing ran. A snippet that ran and raised an
error is always exit 1, even if its message looks like a refusal code. `--json` prints the answer with
`"untrusted": true`.

**API keys.** `typetorch exec` uses `TYPETORCH_ADMIN_TOKEN`. An API key can exec only with the built-in `exec` role,
a fixed role that holds `fleet:exec` only (the `admin` role doesn't include it, and no key or user has it by default):
`typetorch apikeys create <name> --role exec`. Only the admin token or an owner can grant it. The snippet still has to
be signed with the main key.

## Debugging endpoints

Two backend routes answer most "what is going on?" questions in seconds. Both take an API key as
`Authorization: Bearer <key>`, in the `viewer` role or above (the fleet API key can't read).

```sh
curl -s -H "Authorization: Bearer $TYPETORCH_ADMIN_TOKEN" "$URL/v1/fleet/servers?branch=prod"
curl -s -X POST -H "Authorization: Bearer $TYPETORCH_ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"sql": "SELECT count(*) FROM events WHERE t > epoch_ms(now()) - 600000"}' "$URL/v1/sql"
```

- **`GET /v1/fleet/servers?branch=&maxAge=`:** `{ servers, players, byArtifact, byHealth, geo }`. Each server has `job`,
  `serverType`, `branch`, `channel`, `artifact`, `players`, `maxPlayers`, `placeId`, `placeVersion`, `experiment`,
  `appliedSeq`, `generation`, `health`, `lastError`, `kernel`, `budget`, `tps`, `tpsMin`, `physFps`, `memMb`, `luaMb`,
  `reasons` (why it needs a look), `location`, `ipChangedAt`, `cv` (the game's column values), `startedAt`, `lastSeen`
  and `ageSeconds` (since the last heartbeat); the admin role also gets `ip` and `firstIp`. It is what
  `typetorch servers` prints, with more fields. `?gone=1` lists servers that closed or were lost (kept 30 days).
  `GET /v1/fleet/servers/<job>` is one server of any age; `GET /v1/fleet/servers/<job>/metrics?since=<unix ms>` is its
  TPS, memory and players history.
- **`POST /v1/sql`** (DuckDB server, analytics part): `{ "sql": "...", "limit"?: n }`, one read-only `SELECT` or `WITH`
  over the views `events` and `recordings` (every day file plus today's live rows), at most 10,000 rows. The answer is
  `{ columns, rows, truncated, ms }`. `TYPETORCH_SQL=0` turns it off (404). It answers "is anything arriving?" long
  before a chart does.
- **`GET /v1/identity/resolve?pid=...&uid=...`:** turns analytics pids into Roblox UserIds and back (ids only). A
  script or an LLM agent should use an [API key](api-keys.md) with the `lookup` role, which works on this route only.
- There is no `/v1/branches` or `/v1/registry` (404). Branch heads and the deployment history are in the CLI:
  `typetorch branch ls` and `typetorch deployments` ([the deployment log](deploy-and-rollback.md#the-deployment-log)).

## In game: Manage > Servers

The dev menu's server list (owners) doesn't use the fleet API or any storage. When you open it, your server asks every
server over MessagingService (a roll call), collects the answers for 3 s and caches the list for 15 s. Each server
answers with the same status the kernel sends as its heartbeat. See [The dev menu](dev-menu.md#manage). Game code gets
the same list, with public fields only, from [`TypeTorch.servers()`](messaging.md#the-server-list).

## In the dev menu

Server > Status shows these when the kernel's sender has a problem:

| Attention item | Fix |
|---|---|
| No fleet API | the place's kernel lacks its `Fleet` module: map it in your place project (kernel 0.3.2+), then publish |
| Fleet settings | the settings record's `backend` is invalid: run `backend setup` again |
| No settings, Settings refused, Settings unreadable | the [settings record](settings.md) is missing, unsigned or doesn't verify, or can't be read (`typetorch settings status`) |
| Fleet API failing | the URL doesn't answer (a stopped server, a restarted quick tunnel) or the token is wrong |

## History

The fleet API is the live view. The [AnalyticsEngine](analytics.md) also forwards each server's status and deploy
reports as `fleet` rows (option `fleet`, on by default), so the analytics queries `servers` and `deployReport` can
look back further.
