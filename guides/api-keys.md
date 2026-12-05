# API keys

Every machine that talks to the [backend](https://github.com/typetorch/backend) uses a **key** in one or more
**groups**, and the groups give it **permissions**. A tool gets exactly the access it needs and never holds the admin
key. Typical case: a Discord support bot that looks up one player's anticheat rows by UserId. It gets a key in the
`support` group, which can read that and nothing else. The groups, the permissions and the members (people who sign in
with Roblox) are in [Running the backend: keys, groups and members](backend-operations.md#keys-groups-and-members).

- A key looks like `ttk_<id>_<secret>`. The `id` (10 characters of `0-9 a-z`) is public: lists and the audit log show
  it. The secret is shown **once**, when the key is made; the backend keeps only a SHA-256 hash of the whole key.
- A key is a bearer token: `Authorization: Bearer ttk_...`. A key whose groups give `explorer:read` (viewer, analyst,
  admin) can also be pasted into the explorer's token login; the session ends when the key is revoked. A fleet-only key
  can't sign in.
- Each key has a name (`a-z 0-9 . _ -`, 1-48 characters, unique among active keys), one or more groups, and an optional
  expiry (1 to 3650 days). An expired or revoked key answers 401, like an unknown one.
- A backend keeps at most 1,000 keys, revoked ones included (a create past that answers 409).

## Which group

| Group | For |
|---|---|
| `fleet` | what game servers do (the fleet key's job) |
| `lookup` | turning a UserId into its pids |
| `support` | support tools: one player's allowed rows and summary |
| `viewer` | read-only tools: the explorer's data, SQL, the MCP server |
| `analyst` | notebooks, dashboards and agents: what a viewer reads, plus pid <-> UserId |
| `admin` | everything the admin key can do, except the routes below |
| a custom group | any set of permissions ([Groups](backend-operations.md#groups)) |

A key in the `admin` group can't use four things. They take the backend's env admin key (`TYPETORCH_ADMIN_TOKEN`) only,
and a named key gets `403`:

- the owner list (`PUT /v1/access`) and the trust-link signing keys (`PUT /v1/access/keys`),
- the **export API** (`/v1/admin/export/*`), which a new server reads from the old one,
- starting or steering a **migration** (`POST /v1/admin/migrate`, `typetorch backend migrate`): see
  [Move to another server](emergency-scale-ups.md#3-move-to-another-server).

A request without the permission answers `403 { "error": "forbidden", "need": "<permission>" }`, for example
`need: "sensitive:read"`. What each permission opens: [Permissions](backend-operations.md#permissions).

## The CLI

From the game folder, with `TYPETORCH_ADMIN_TOKEN` in its `.env` and `backend.url` in `typetorch.json`.

The group commands are being added in a newer CLI (0.x+):

```sh
bun run typetorch apikeys create --name standard-bot --group support --expires 365d
bun run typetorch apikeys create --name claude-mcp --group viewer --expires 90d
bun run typetorch apikeys list            # id, name, groups, permissions, expires, last used, built-in / revoked
bun run typetorch apikeys revoke a1b2c3d4e5
bun run typetorch groups list             # the groups and their permissions
bun run typetorch members list            # Roblox users, their groups and source
```

CLI 0.19.0 has the same commands with roles: `keys create --name <name> --role <game|lookup|support|analyst|admin>`,
`keys list [--all]`, `keys revoke <id>`. The backend still accepts a role and puts the key in the group of the same name
(`game` = `fleet`).

- `create` prints the key once, with "Store it now: it is not shown again". Put it straight into the tool's secret
  store or environment. Lost it? Revoke it and create another.
- `--json` returns it in `key`, so a script can pipe it into a secret store without it ever showing on screen:
  `bun run typetorch keys create --name standard-bot --role support --expires 1y --json | jq -r .key | <your secret store's set command>`.
- `--expires` takes days or years: `90d`, `365d`, `1y` (1 to 3650 days). Without it the key never expires.
- The CLI never writes the key to disk or a log, and hides it in its own error messages.
- `revoke` takes the id (from `list`), never the key itself. A revoked key fails at once.
- The explorer's Settings page has the same under **Access**, **Keys** (create with groups, shown once, revoke).
- `keys` also holds the [prod signing key](prod-signing.md) commands (`keys init`, `rotate`, `resign`); they share the
  command name, nothing else.

### Over HTTP

The same over HTTP (permission `access:manage`):

| Request | Answer |
|---|---|
| `POST /v1/admin/keys` `{ name, groups, expiresDays? }` (`role` still accepted instead of `groups`) | `201` with `key` only here, once |
| `GET /v1/admin/keys` (`?all=1`: revoked too) | `{ keys: [{ id, name, groups, permissions, role, scopes, createdAt, createdBy, expiresAt, lastUsedAt, revokedAt, builtIn, about? }] }`, never a hash or secret |
| `PATCH /v1/admin/keys/{id}` `{ groups }` | changes its groups |
| `DELETE /v1/admin/keys/{id}` | `{ ok: true, id, revokedAt }`; a built-in id answers 400 |

You can only give a key permissions you hold yourself, and you can't revoke or edit the key you call with.

## Built-in keys: the env tokens

The tokens in the backend's environment keep working unchanged, and the key list shows them as built-in keys:

| Id | Variable | Group |
|---|---|---|
| `env:admin` | `TYPETORCH_ADMIN_TOKEN` (the admin key) | `admin` |
| `env:fleet` | `TYPETORCH_API_KEY`, or its newer name `TYPETORCH_FLEET_KEY` (the fleet key) | `fleet` |
| `env:fleet-previous` | `TYPETORCH_API_KEY_PREVIOUS` / `TYPETORCH_FLEET_KEY_PREVIOUS` (during a rotation) | `fleet` |
| `env:lookup` | `TYPETORCH_LOOKUP_TOKEN` | `lookup` |

They can't be revoked through the API or the CLI: to retire one, change the variable in the backend's environment and
restart it ([Running the backend: environment](backend-operations.md#environment)). Before plans/38 the fleet ids were
`env:api` / `env:api-previous`.

## Per-player endpoints

Permission `players:read` (the `support` group). The backend binds the player: the UserId comes from the path and every pid
from its own `identities`, so a key can never widen the query. There is no free-form SQL behind them.

### `GET /v1/players/by-uid/{uid}/events`

Query: `names=ac_flag,ac_action` (default: the whole allow-list), `since` and `before` (unix ms; default the last 30
days, and now), `limit` (1-100, default 50). Rows for every pid of that UserId, newest first:

```json
{
  "uid": 123456789,
  "known": true,
  "pids": ["p_1a2b3c", "p_9z8y7x"],
  "rows": [
    { "t": 1762876800123, "name": "ac_flag", "kind": "custom", "pid": "p_1a2b3c", "job": "e7873b84-…", "props": { "cat": "speed", "v": 42.1 } },
    { "t": 1762876790000, "name": "join", "kind": "session", "pid": "p_1a2b3c", "job": "e7873b84-…", "props": { "from": "direct" } }
  ],
  "more": false
}
```

`props` is always a JSON object. `more: true` means there are older rows: ask again with `before` = the last row's `t`.

### `GET /v1/players/by-uid/{uid}/summary`

Query: `since` (unix ms, default the last 30 days).

```json
{
  "uid": 123456789,
  "known": true,
  "pids": ["p_1a2b3c"],
  "since": 1760284800000,
  "byName": { "ac_flag": 12, "ac_action": 3, "ac_honeypot": 0 },
  "byCategory": { "speed": 9, "fly": 3 },
  "sessions": 41,
  "lastSeen": 1762876800123,
  "playtimeSecs": 51840,
  "robuxSpent": 1200,
  "purchases": 4
}
```

- `byName`: a count for every allow-listed name (0 when none).
- `byCategory`: the `ac_flag` rows grouped by their `props.cat`.
- `sessions`: distinct sessions. `lastSeen`: the newest row of any kind but `fleet` for those pids, or `null`.
- `playtimeSecs`: each session's first to last row (any kind but `fleet`), summed, in seconds.
- `robuxSpent` and `purchases`: the Robux and the count of the `purchase` rows (the framework's native purchase rows)
  in the range.

For a UserId this backend has never seen, `events` answers `200 { "uid": …, "known": false, "pids": [], "rows": [],
"more": false }`, and `summary` answers with `known: false` and every count 0. Both work on the DuckDB and the Basin backend, and answer 503 while analytics isn't open
yet, like the other analytics reads.

Example, from the bot's host:

```sh
curl --max-time 30 -H "Authorization: Bearer $TYPETORCH_SUPPORT_KEY" \
  "https://backend.example.com/v1/players/by-uid/123456789/summary"
```

### The allow-list

A support key reads only the event names in the runtime setting `players.supportEvents` (the backend's Settings page,
or `TYPETORCH_PLAYERS_SUPPORT_EVENTS`, comma separated; at most 64 names; default
`ac_flag,ac_action,ac_honeypot,join,leave`). Some names are special:

| Name | Reads |
|---|---|
| `join`, `leave`, `device` | the `session` rows of that name (`device` is the player's device row; add it to the list to allow it) |
| `feedback` | the player's [feedback](feedback.md) rows (the `feedback` kind), reported with the name `feedback` |
| any other name | rows of that name of any kind but `session`, `fleet` and `feedback` |

Asking for any other name answers `403 { "error": "event_not_allowed", "name": "<name>" }`. A caller with
`explorer:read` (a viewer, analyst or admin key, an owner's session, the admin key) isn't limited by it.

Name your game's support-relevant [analytics](analytics.md) events to match, or add them to the list.

## Rate limit

Every named key (`ttk_...`) has its own token bucket: `keys.ratePerMinute` requests a minute (runtime setting or
`TYPETORCH_KEYS_RATE_PER_MINUTE`, default 120). Over it the backend answers `429 { "error": "rate_limited" }` with
`Retry-After` (seconds); wait that long. A key in the `fleet` group isn't limited by it: it keeps the ingest limits game
servers have always had. The built-in env tokens keep their own checks.

## Audit

Every `players:read` request writes an [audit](security.md#the-backend) row (action `players.read`): the key's id, name, role and groups, the route template
(`/v1/players/by-uid/:uid/events`), the status, the time and the client's IP. It never holds the UserId (more people can
read the audit log than the data), only a count of pids. Creating, changing and revoking keys are audited too
(`keys.create`, `keys.update`, `keys.revoke`, never the secret), and so are group and member changes. Other uses of a key only update its `last used` time (at most once a minute).
