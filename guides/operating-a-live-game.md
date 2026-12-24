# Operating a live game

How to ship to a game while people are playing it: when deploys land, how to change formats that servers or players
carry across a deploy, kernel updates, the safety nets the CLI gives you, and the commands that get you out of trouble.
[Deploy and rollback](deploy-and-rollback.md) explains each command in full; this page is about running them on a live
game.

::: warning Status
Parts of this page describe CLI changes that are merged but not released yet (newer than CLI 0.19):
- save before send, the live-head guard and one-way deploys: [typetorch/cli#54](https://github.com/typetorch/cli/pull/54);
- the two-phase `keys rotate`: [typetorch/cli#49](https://github.com/typetorch/cli/pull/49).

In a released CLI, `deploy` sends the message first and stores the head after it, and `keys rotate` revokes the old key
straight away. None of these changes has run against a live game yet.
:::

## Deploys land mid-play, by design

A deploy hot-swaps the new build into running servers within a second or two, with players still in them. That is
the point of TypeTorch: there's no "wait for the round to end", no maintenance window and no between-rounds update
slot. Don't build any of those, and don't hold, queue or batch swaps "until a safe moment".

When something breaks across a swap (a round timer resets, a cutscene restarts), the fix is to make that module
swap-safe: keep its state with `persist`, resume where it was, and make joins idempotent. See the
[swap-safety pass](../agents/AGENTS.md#43-swap-safety-pass-every-module) in the agent playbook. That section is where
the rule "deploys land mid-play" is written down for agents (added in
[typetorch/docs#21](https://github.com/typetorch/docs/pull/21)).

Public servers wait a random 0 to 10 s before they swap, so they don't all load the new build at once. A build that
throws during its first seconds on a server is rolled back on that server (the [health window](deploy-and-rollback.md));
with `--wait`, the CLI rolls the whole branch back when enough servers fail.

## Formats that cross a deploy: expand, then contract

During and after a deploy, old and new code run at the same time:
- servers that haven't swapped yet run the old build next to servers on the new one;
- a message published by one build is read by the other;
- a player teleports from an old server to a new one with TeleportData the old code wrote;
- a rollback puts old code back on data the new code wrote.

So never change a shared format in one deploy. Change it in two steps:

1. **Expand.** The new build reads both the old and the new shape, and still writes the old one (or writes both). Deploy
   it and let it run everywhere: every server swapped, and long enough that a rollback to the build before it is no
   longer something you'd do.
2. **Contract.** A later deploy starts writing only the new shape. Remove the old reader in a deploy after that.

This applies to:

- **Cross-server messages** ([`TypeTorch.messaging`](messaging.md)): add fields, never rename or remove one in the same
  deploy that starts using the replacement. Ignore fields you don't know. For a change you can't make that way, use
  a new topic name and listen on both while servers swap. Messages that arrive during a swap are replayed to the new
  build (up to 10 s old, at most 50), so the new build sees messages the old one sent.
- **TeleportData and reserved-server tickets**: a player can carry data written by the build before. Read it
  defensively (check types, accept the old keys), and put a version number in it if its shape will change.
- **`persist` and `playerState`** values that a swap hands to the next build: the next build may be older (a
  rollback). Keep old fields readable for a deploy or two.
- **Player data in DataStores**: see [one-way deploys](#one-way-deploys) below and [Player data](player-data.md). Give
  your records a version and refuse to load a record newer than the code (keep the session, kick with a message,
  don't overwrite it). The CLI's data floor helps, but this check in your own code is what actually protects the data.

## Kernel updates while people play and build

Kernel updates are separate from deploys: `typetorch kernel deploy` patches only the kernel into the place and
publishes a new place version ([Kernel updates](deploy-and-rollback.md)). Running servers keep their kernel until they
close; new servers start on the new one. Your build keeps running on both.

- **Team Create.** An active Team Create session blocks the save. Ask whoever is editing to close the session first.
- **Unpublished saves.** The place's newest version must be published. If teammates saved without publishing,
  `kernel deploy` refuses and lists those saves. `--base published` patches the last published version and leaves the
  unpublished saves in version history (they are not shipped). `--base latest` ships them along with the kernel.
  `--base <n>` takes version `n`.
- **Undo:** `typetorch kernel restore --version <the version before>` publishes that version again.
- **Moving players to the new kernel:** they reach it as old servers empty and close. To move one server's players
  now, use Migrate (below). To move every public server's players at once, with their session state and without a
  kick, send a [soft shutdown](deploy-and-rollback.md#soft-shutdown) (kernel 0.5.14+, only when you approve it).

## What Migrate does to players

There are two different things called "migrate". Only the first is TypeTorch's.

**The dev menu's Migrate** (Server > Status, or the command palette; `admin.migrate` in the framework). It moves
everyone on this one server to a single new reserved server:
- The new server runs the same branch (and A/B pin) and starts on the newest place version, so it gets the new kernel.
- On a **public** server only owners can start it, because the players leave public matchmaking for a reserved
  server. On private and reserved servers, any dev can start it.
- Players are teleported in batches of 25 and retried with backoff. Anyone still on the old server after 30 s is
  kicked with "This server moved. Please rejoin." Players who join the old server during the move are sent along too.
- It moves one server, not the whole game. Other servers keep running until they empty.

**Creator Hub's "Migrate to latest update" / server restarts** are Roblox's own. Roblox shuts the old servers down
and sends players to new ones. The kernel's shutdown handler runs (`onStop`, the last reports), and the new servers
boot the branch head from the DataStore. *Unverified:* we haven't measured how this behaves with TypeTorch on a live
game (timings, which kernel the new servers get, whether TeleportData survives). Test it on a copy of the game first.

You rarely need either for a code change: a normal deploy updates running servers without moving anyone.

## The safety nets

### Save before send

A deploy (and `promote`, `rollback`, `approve`, the automatic rollback) stores the branch head in the game's
DataStore **before** it sends the deploy message, then writes the local log, then sends the message:
- A server that misses the message, or starts later, still boots the new build.
- A failed message after the head is stored is only a warning: servers read the stored head within about 60 s.

The head write is a **compare-and-set** on the head the command read when it started. If someone else deployed in
between (a teammate, the dev-server, another worktree), your command stops before publishing anything, with one line
naming that deploy. Look at it, then run your command again.

On a prod-channel branch, a deploy key without the DataStore scopes is refused before the upload: without them, new
servers would boot the old build and concurrent deploys couldn't be seen. Add `universe-datastores.objects` read,
create and update for the experience in Creator Hub > Open Cloud > API Keys. `--force` sends the message alone, for
emergencies only. Dev branches only warn.

### The live head guard

What a branch runs is its DataStore head, not your machine's deploy log, which misses deploys made anywhere else.

- `rollback`, `promote` and the automatic rollback pick their target and their "from" build from the DataStore
  history (the heads with their previous three, and the last 100 deploys), merged with your local log. Prod entries
  count only when your keys signed them. If the DataStore can't be read, they fall back to your log and say so.
- The automatic rollback checks the head again after its 10 s notice. If someone deployed a fix in the meantime, it
  leaves that deploy alone.
- `approve` compares against the head as it is when you approve, and says loudly if the branch moved since the
  proposal was written.
- **Prod `deploy` only:** the stale-checkout guard. It refuses when your checkout is behind the live commit, when the
  live commit isn't in your clone (run `git fetch`, then merge or rebase), or when the two have diverged and the live
  deploy wasn't made from your machine (if it was, you only get a warning). `--replace-live` deploys anyway.

### One-way deploys

Some deploys migrate player data, and running older code afterwards could read or overwrite the migrated records. Mark
those deploys one-way: `deploy --one-way`, or raise `"dataVersion"` in `typetorch.json` (a whole number; a raise above
the branch's floor makes the deploy one-way by itself). A branch's first deploy only records a starting floor and stays
two-way. `promote` and `deploy --reupload` follow the same rules.

A one-way deploy:
1. writes the branch's **data floor** to the DataStore before it goes live. If that write fails, nothing is published.
2. ships with `HealthRollback = false`, and `--wait` never rolls it back automatically;
3. after it, `rollback`, `promote` and `pin` refuse any build older than the floor unless you pass `--force-data`. The
   automatic rollback never goes below it. A `dataVersion` lower than the floor's refuses a deploy.

**Limits: this guards against operator mistakes only.** The kernel never reads the floor. Its own fallbacks can still
run older code: the place's backup build, the BootstrapHeads build, a server's last good build, and `/tt rollback`
from the head's previous three. Older CLIs ignore the floor too. Version checks in your own data code are the real
protection.

### Two-phase key rotation

`typetorch keys rotate` changes the main signing key without a gap:
1. **Phase 1** (`keys rotate`) adds the new key next to the old one in the key asset and waits for Roblox moderation to
   approve it. Not approved yet means nothing else changed: run `keys rotate` again later. Then it waits for servers to
   pick the key up and re-signs the live heads and the settings record with it.
2. **Phase 2** (`keys rotate --finish`), once every prod re-sign has its second approval, re-signs anything left, checks
   the live heads and settings and revokes the old key.

`keys rotate --revoke-now` is for a **leaked** key. It revokes at once, and servers may refuse the current heads and
settings until they are re-signed, so expect a short window where some servers can't verify the head. See
[Prod signing](prod-signing.md).

## Recovery

| Situation | Command |
|---|---|
| A bad build is live | `typetorch rollback --branch <b>` (the previous build), or `--to <#seq\|commit\|artifact>` |
| Roll back below a one-way deploy (you've checked the old build handles the data) | `typetorch rollback --branch <b> --to <x> --force-data` |
| A deploy stopped after moderation (the upload is approved) | `typetorch promote <branch> <artifact>` |
| Moderation took down a live build | `typetorch deploy --reupload <artifact\|#seq>` |
| "moved to #N since this deploy read it" | look at #N (`typetorch deployments`, `typetorch report <N>`), then deploy again |
| "the live commit isn't in this clone" | `git fetch`, merge or rebase onto it, deploy again |
| What did the servers do with a deploy? | `typetorch report <seq\|latest>`, `typetorch servers --watch` |
| A kernel update went wrong | `typetorch kernel restore --version <the version before>` |
| A server booted into a bad build | `/tt rollback` on that server (swaps it to the previous head) |
| Public servers have nothing to run | deploy the default branch; `typetorch backup refresh` makes a proven build the place's backup |
| The main signing key leaked | `typetorch keys rotate --revoke-now`, then check `typetorch doctor` |

For agents: these commands are the owner's to run. Agents never pass `--replace-live`, `--force-data`, `--revoke-now`
or `--force` unless the owner asks for that flag in the same conversation ([agent playbook](../agents/AGENTS.md)).
