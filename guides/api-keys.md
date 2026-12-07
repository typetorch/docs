# API keys

Every machine that talks to the [backend](https://github.com/typetorch/backend) uses an **API key** with one or more
**roles**, and the roles give it **permissions**. A tool gets exactly the access it needs and never holds an admin
key. Typical case: a Discord support bot that looks up one player's anticheat rows by UserId. It gets a key with the
`support` role, which can read that and nothing else. The roles, the permissions and the users (people who sign in
with Roblox) are in [Running the backend: keys, roles and users](backend-operations.md#keys-roles-and-users).

- A key looks like `ttk_<id>_<secret>`. The `id` (10 characters of `0-9 a-z`) is public: lists and the audit log show
  it. The secret is shown **once**, when the key is made; the backend keeps only a SHA-256 hash of the whole key.
- A key is a bearer token: `Authorization: Bearer ttk_...`. A key whose roles give `explorer:read` (viewer, analyst,
  admin) can also sign in to the explorer and the [mobile app](mobile-app.md#sign-in-to-a-backend); the session ends when
  the key is revoked. A fleet-only key can't sign in.
- Each key has a name (`a-z 0-9 . _ -`, 1-48 characters, unique among active keys), one or more roles, and an optional
  expiry (1 to 3650 days). An expired or revoked key answers 401, like an unknown one.
- A backend keeps at most 1,000 keys, revoked ones included (a create past that answers 409).

## Which role

| Role | For |
|---|---|
| `fleet` | game servers: sends data, reads nothing. `typetorch backend setup` makes this key for you |
| `lookup` | resolving pids and UserIds (`identity:resolve` only) |
| `support` | support tools: one player's allowed rows and summary |
| `viewer` | read-only tools: the explorer's data, SQL, the MCP server |
| `analyst` | notebooks, dashboards and agents: what a viewer reads, plus pid <-> UserId |
| `admin` | everything: your CLI |
| a custom role | any set of permissions ([Roles](backend-operations.md#roles)) |

A request without the permission answers `403 { "error": "forbidden", "need": "<permission>" }`, for example
`need: "sensitive:read"`. What each permission opens: [Permissions](backend-operations.md#permissions).

## The CLI

From the game folder, with an admin API key in its `.env` (`TYPETORCH_ADMIN_TOKEN`) and `backend.url` in `typetorch.json`.

```sh
bun run typetorch apikeys create standard-bot --role support --expires 365d
bun run typetorch apikeys create claude-mcp --role viewer --expires 90d
bun run typetorch apikeys list            # id, name, roles, permissions, expires, last used, revoked
bun run typetorch apikeys regenerate standard-bot --keep-old 24   # a new key; the old one works 24 more hours
bun run typetorch apikeys revoke a1b2c3d4e5
bun run typetorch roles list              # the roles and their permissions
bun run typetorch users list              # Roblox users, their roles and source
```

- `create` prints the key once, with "Store it now: it is not shown again". Put it straight into the tool's secret
  store or environment. Lost it? [Regenerate it](#regenerate-a-key).
- `--json` returns it in `key`, so a script can pipe it into a secret store without it ever showing on screen:
  `bun run typetorch apikeys create standard-bot --role support --expires 1y --json | jq -r .key | <your secret store's set command>`.
- `--expires` takes days or years: `90d`, `365d`, `1y` (1 to 3650 days). Without it the key never expires.
- The CLI never writes the key to disk or a log, and hides it in its own error messages.
- `revoke` takes the id (from `list`), never the key itself. A revoked key fails at once.
- The explorer's Settings page has the same under **Access**, **API keys** (create with roles, shown once, revoke).
- `typetorch keys init`, `rotate` and `resign` are for the [prod signing keys](prod-signing.md), not API keys.
- Rotating the fleet or admin key, and getting back in without one:
  [Rotate a key](backend-operations.md#rotate-a-key), [Locked out](backend-operations.md#locked-out).

### Regenerate a key

A key is shown once. If it is lost or leaked, `apikeys regenerate <id|name>` replaces it with a new key that has the same
name, roles and expiry (and a new id), printed once.

- The old key stops at once. `--keep-old <hours>` (0 to 168) keeps it working that much longer, so you can switch over first;
  it never outlives its own expiry. If it leaked, leave `--keep-old` out.
- Explorer sessions and app tokens made with the old key end when it does.
- The key in your own `TYPETORCH_ADMIN_TOKEN` needs `--keep-old` of at least 1: put the new key in `.env` before the old one
  stops.
- For the game servers' fleet key, use `bun run typetorch backend setup --new-key` instead: it also gives the servers the new
  key.

### Over HTTP

The same over HTTP (permission `access:manage`):

| Request | Answer |
|---|---|
| `POST /v1/admin/keys` `{ name, roles, expiresDays? }` (a single `role` string is still accepted) | `201` with `key` only here, once |
| `GET /v1/admin/keys` (`?all=1`: revoked too) | `{ keys: [{ id, name, roles, permissions, role, scopes, createdAt, createdBy, expiresAt, lastUsedAt, revokedAt, origin?, about?, replacedBy? }] }`, never a hash or secret |
| `PATCH /v1/admin/keys/{id}` `{ roles }` | changes its roles |
| `POST /v1/admin/keys/{id}/regenerate` `{ keepOldHours? }` (0 to 168, default 0) | `201` like create, with the new `id` and `key` (only here, once) and `replaced: { id, name, stopsAt }`; `409` when it is revoked, expired or already regenerated |
| `DELETE /v1/admin/keys/{id}` | `{ ok: true, id, revokedAt }` |

You can only give a key permissions you hold yourself, and you can't revoke or edit the key you call with (regenerating it needs `keepOldHours` of at least 1). The last key or
user with `access:manage` can't be removed (409).

## Keys from the environment

`TYPETORCH_ADMIN_TOKEN`, `TYPETORCH_API_KEY` (and `_PREVIOUS`) and `TYPETORCH_LOOKUP_TOKEN` on the backend are saved as
ordinary API keys when it starts: "admin (from env)", "fleet (from env)" and so on. You can revoke them like any other,
and a revoked value never works again. Details:
[Which key is which](backend-operations.md#which-key-is-which).

## Per-player endpoints

Permission `players:read` (the `support` role). The backend binds the player: the UserId comes from the path and every pid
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
`explorer:read` (a viewer, analyst or admin key, a signed-in user) isn't limited by it.

Name your game's support-relevant [analytics](analytics.md) events to match, or add them to the list.

## Rate limit

Every key has its own token bucket: `keys.ratePerMinute` requests a minute (runtime setting or
`TYPETORCH_KEYS_RATE_PER_MINUTE`, default 120). Over it the backend answers `429 { "error": "rate_limited" }` with
`Retry-After` (seconds); wait that long. A key in the `fleet` role isn't limited by it: it keeps the ingest limits game
servers have always had. Keys saved from the
environment aren't limited by it either.

## Audit

Every `players:read` request writes an [audit](security.md#the-backend) row (action `players.read`): the key's id, name and roles, the route template
(`/v1/players/by-uid/:uid/events`), the status, the time and the client's IP. It never holds the UserId (more people can
read the audit log than the data), only a count of pids. Creating, changing, regenerating and revoking keys are audited too
(`keys.create`, `keys.update`, `keys.regenerate`, `keys.revoke`, never the secret), and so are role and user changes (`roles.*`, `users.*`). Other uses of a key only update its `last used` time (at most once a minute).
