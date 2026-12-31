# Deploy and rollback

All commands run from your game folder. `bun run typetorch <command> --help` shows every flag.

## Deploy

```sh
bun run typetorch deploy --dry-run
bun run typetorch deploy
```

What `deploy` does, in order:

1. **Clean build:** removes ignored files from `out/` and `include/`, puts the build cache back (below), writes
   `src/shared/build.ts`, runs the [compiler](#compiler) (goblox or rbxtsc; prod channel: debug prints and source paths
   removed), packs a [production copy](#production-pack) of the output, builds `.typetorch/payload.rbxm` with Rojo, and
   checks it holds only Folders and ModuleScripts.
2. **Upload** as a new private Model asset owned by `creator`, and wait until moderation says Approved.
3. Log it as "uploaded" (`uploads.jsonl` in the state dir), so a later step can't lose it.
4. **Cloud test** (always for prod-channel branches; [below](#the-cloud-test)): a swap rehearsal on a Team Test server, or the classic headless boot in your place.
5. **Approval** (below): a y/N at your terminal, or a proposal.
6. **Sign** (prod-channel branches only; [Prod signing](prod-signing.md)).
7. Take the next `#seq` (claimed from the game's DataStore), publish the deploy message, store the head in the game's
   DataStore (the **durable head**, so servers that start later or missed the message boot it), log "published" in
   `deployments.jsonl`.
8. **Wait for the servers' reports** (prod-channel branches, by default; [below](#wait-and-automatic-rollback)).

Live servers on that branch swap within about 1 to 2 seconds; public servers wait a random 0 to 10 s first so they
don't all load at once. Measured end to end: about 7 to 9 seconds from the command to players on the new build, plus
about 11 s for the classic cloud test on prod (about 22 s for a swap rehearsal).

Useful flags: `--branch <b>`, `--channel prod|dev`, `--message <text>` (shown in the dev menu), `--no-build` (deploy
the last build), `--force` (a dev-channel or dirty build to a prod-channel branch), `--test` /
`--skip-test "<reason>"`, `--wait [s]` / `--no-wait`, `--rollout <1-99>` (dev-channel branches), `--propose` (write a
proposal even at a terminal), `--no-minify` (skip the [production pack](#production-pack)), `--moderation-timeout <s>`.

**Build cache.** After a clean build, `out/` and the compiler's `tsconfig.tsbuildinfo` are kept in
`.typetorch/build-cache/<channel>/`, with a hash per file. The next clean build puts them back and the compiler
recompiles only what changed (seconds for a one-file edit). It is dropped when a file fails its hash or `tsconfig.json`,
`package.json` or a lockfile changed; dev and prod never share one. Switching to goblox, or to another goblox version, is
one full compile. It needs `"incremental": true` with the tsbuildinfo inside `outDir`. `TYPETORCH_BUILD_CACHE=0` turns
it off.

### Compiler

The build compiles with **goblox** (roblox-ts ported to Go: the same flags, `out/` layout and incremental builds, several
times faster) when it is installed in the game repo, else with **rbxtsc** (CLI 0.16.0+). goblox is optional:

```sh
bun add -d goblox
```

Which one runs, first match wins:

| Source | Value |
|---|---|
| `TYPETORCH_COMPILER` (environment or the game repo's `.env`) | `goblox` or `rbxtsc` |
| `typetorch.json` `"compiler"` | `goblox` or `rbxtsc` |
| `node_modules/.bin/goblox` exists | goblox |
| otherwise | rbxtsc |

- goblox asked for but not installed fails the build; it never falls back to rbxtsc. Any other value is an error.
- goblox runs `@typetorch/transformer` itself (from the same tsconfig `plugins` entry) and **ignores every other JS
  tsconfig plugin**. Need one of those? Set `"compiler": "rbxtsc"`.
- `build`, `upload` and `deploy` print the compiler and its version (`compiler    goblox <version>`). `typetorch doctor`
  shows which compiler runs and why, and warns when goblox would skip a plugin in your tsconfig.

### Production pack

`build`, `upload` and `deploy` don't upload the compiler's output as it is. The CLI packs a transformed copy into
`.typetorch/pack/` first, so the artifact id, the signature and the cloud test all cover the final bytes (CLI 0.17.0+,
both channels):

1. **Strip:** comments and whitespace go, but every line stays where it was, so error traces and analytics still point
   at the right line. The compiler's header comment stays, and so do a module's leading Luau directives (`--!native`,
   `--!optimize 2`, `--!strict`), each on its own line above the code. CLI 0.22.0 and older drop the directives, so a
   prod build loses native codegen; until a CLI with the fix is released, `--no-minify` keeps them.
2. **Define:** `__DEV__` becomes `false` and its dead branches are removed, on dev-channel builds too. React reads
   `__DEV__` (default `false`), so its dev-mode checks and warnings are gone from every uploaded build. If game code sets
   it (`_G.__DEV__ =` or `ReactGlobals.__DEV__ =`), this step is skipped with a warning and your value stands. `--no-minify`
   also leaves `__DEV__` to be read at runtime.
3. **Shake:** `*.story` modules that no other module names are left out. Packages are never shaken.

- It needs **darklua** (`rokit add seaofvoices/darklua`; `TYPETORCH_DARKLUA` in the environment names another binary).
  Without it the build warns `darklua not found: this payload isn't minified` and uploads the unpacked output. A darklua
  error fails the build.
- Each module's result is cached by content hash in `.typetorch/build-cache/pack/`, so an unchanged rebuild only hashes.
- `--no-minify` on `build`, `upload` or `deploy` turns it off. The darklua warning also suggests `"minify": false` in
  `typetorch.json`, but the CLI (0.17.0 through 0.19.0) drops that key as unknown (`unknown key "minify" (ignored)`),
  so it has no effect yet: use `--no-minify`.
- `typetorch serve` never packs: Studio syncs the compiler's output.

### Artifact ids and the deployment number

- **Artifact id:** `<commit7>-<hash6>`, for example `12b63b9-3fa91c`: the git commit plus the first 6 hex of the
  payload's hash. A build from uncommitted changes is `<commit7>-dirty-<hash6>`. Same bytes, same id.
- **Deployment number:** `#seq`, one counter for the whole game. It's the handle to paste when something goes wrong.
  Every machine takes it from the game's DataStore (a counter claimed atomically), so two machines never share one;
  the deploy key needs the DataStore scopes for that ([fresh setup step 6](../getting-started/fresh-setup.md#6-the-open-cloud-api-key-owner)).
  Every release on every branch takes the next one (deploys, promotes, rollbacks, automatic rollbacks, `keys`
  re-signs), so one branch's numbers jump: `#41` then `#47` is normal.
- The asset is named `tt-<branch>-<artifact id>`. If Roblox's text filter censors the name to `####`, the CLI renames
  it `TypeTorch payload`. The notes (your `--message`, the commits since the last deploy, and framework and kernel
  changes: a new npm version, or the new commits when you build with the
  [local override](../getting-started/fresh-setup.md#unreleased-framework-or-kernel-changes-optional)) live in the
  payload's `Notes` attribute, and the dev menu shows them.
- **Protocol:** `build` and `deploy` print `protocol unchanged since #N` or `protocol changed since #N`. The
  `ProtocolHash` covers your `createNetwork` interfaces and the framework's wire format. When it is unchanged, kernel
  0.3.2+ lets client messages sent during a swap reach the new build instead of dropping them.

## Approval and proposals

`typetorch.json` `"approval"` decides which deploys wait for a person:

| Value | Needs approval |
|---|---|
| `all` (default) | every deploy, rollback, promote and pin |
| `prod` | only those to prod-channel branches (the template's choice) |
| `none` | nothing |

- **You at a terminal:** `deploy` (or `rollback`, `promote`) goes straight to a **y/N** after the upload. One command.
- **Anyone else** (an agent, a script, the remote-claude dev-server, or `--propose`): the build is uploaded and a
  **proposal** is written to `proposals.jsonl` in the state dir. Nothing is published. It expires after 24 hours.

```sh
bun run typetorch proposals
bun run typetorch approve
bun run typetorch approve 1a2b3c4d
bun run typetorch reject 1a2b3c4d --reason "wrong branch"
```

- **A proposal is a whole build, not a diff.** Each one is the full tree at its commit, so the newest proposal for a
  branch already holds everything in the older ones. Approve the newest; approving an older one after a newer one went
  out is a downgrade. Reject the older ones (`reject` works on pending proposals only: one already approved or
  rejected says "already approved").
- With `"approval": "prod"`, dev-channel branches need no approval at all: a deploy from an agent or a script publishes
  at once, with no proposal.

`approve` refuses unless it runs in an interactive terminal. It lists pending proposals, shows the branch, artifact,
notes, size, who proposed it and what it replaces, asks y/N, then publishes it like a deploy (and signs it for prod).
A prod proposal without a passed cloud test runs the test before the y/N. `--proposed-by <who>` (or
`TYPETORCH_PROPOSED_BY`) labels who prepared it.

Approval is enforced by the CLI. On dev-channel branches, anything holding a key with messaging publish could still send
a deploy message; prod is protected by the signatures ([Security model](security.md)).

## Safe deploys

A bad build should never take a game down. Five layers catch it, from before the publish to after it.

### The cloud test

Before anything is published, the CLI tests the uploaded build on your place's latest published version (what live
servers run). Since CLI 0.22 there are two kinds, and the CLI picks the first that can run:

**Swap rehearsal (the default when it can run).** The CLI starts a real **Team Test** server through Roblox's Game
Server API (experimental). The place's real kernel boots there and runs the branch's live build. A known value goes
into its persist store, then the kernel hot-swaps to the candidate through its real swap path. The CLI reports boot
errors, errors during the run, the **swap time**, whether the persist value crossed the swap, a clean stop within the
kernel's deadline, and server memory before and after. Errors after the stop and leftover instances are warnings. The
server is always stopped, also on a failure or Ctrl+C. Measured on the test place: 21.8 s in all, the swap itself
0.76 s.

- The kernel moves to the candidate only after it accepts a **ticket signed with the place's prod keys**. The ticket
  names that server's JobId, the live build and the candidate, and is valid 14 minutes. The kernel swaps to no other
  build, and that server's fleet alerts, error reports and debug bundles are off while it runs.
- It needs kernel **0.5.11+** in the place (then `typetorch kernel deploy`), the signing key
  files for the place on this machine ([Prod signing](prod-signing.md)), and a key that may use the Game Server API:
  `OPENCLOUD_GAMESERVERS_KEY`, else the assets key, with `universe.place.luau-execution-session:read` + `:write` and
  edit access to the universe.
- **Fallback:** the classic test runs instead, with one line saying why, when the Game Server API refuses the key, the
  branch has no live build to swap from, the branch isn't the place's default branch (the kernel boots the default
  branch on the server), this machine has no signing keys for the place, the server can't be created
  (Roblox allows at most 5 Team Test servers per place; rate limits), or the place's kernel is older than 0.5.11. It
  falls back only before the rehearsal starts: a rehearsal that ran and failed fails the gate.
- `--classic-test` (on `test`, `deploy`, `promote`, `rollback`, `approve` and `deploy --reupload`) runs only the
  classic test.
- Results go to `tests.jsonl` with `"mode": "rehearsal"` and `swapSeconds`.
- **Limit:** the CLI reads the result from the Team Test server itself. Game code on that server could write a fake
  "pass" and hide a failing build. It can't make the kernel swap to a build the signed ticket doesn't name.

**Classic test.** One Open Cloud **Luau Execution** task loads the build the way servers do, runs the kernel's mount
checks, boots the server side with a stub kernel (`onInit`, `onStart`), requires every Shared module, runs it for 5 s,
stops it, and boots it a second time as a swap would. Any error fails it. It takes about 11 s.

For both:

- **Always on for prod-channel deploys and promotes.** Elsewhere add `--test`. A pass of the same asset in the last 24
  hours counts.
- `--skip-test "<reason>"` publishes without it; the reason goes into the deploy log.
- `bun run typetorch test --cloud [<artifact>]` runs it alone (`--classic-test` for the classic one).
- **Your code runs against real data there:** DataStores, MemoryStores, MessagingService and HttpService work (with no
  players). Code that must not run in a test can check `workspace:GetAttribute("TypeTorchTest")`:
  [what to guard](../getting-started/migrate.md#the-cloud-test-runs-your-game-code).
- **The classic test runs as channel `dev`** (CLI 0.7.3+): the stub kernel reports `TypeTorch.channel = "dev"` (a
  reserved server) whatever the branch, so stores you split by channel point at dev data. Place scripts don't run in
  it. The payload's own `Channel` is still checked (prod branches take only prod builds).
- **Analytics sends nothing from it** (framework after 0.3.2): the `AnalyticsEngine` collects as usual but never
  uploads, so a prod deploy adds no fake server session.
- The classic test needs the Luau Execution scopes on the assets key
  ([fresh setup step 6](../getting-started/fresh-setup.md#6-the-open-cloud-api-key-owner)).

### Bisect: find the first bad build

`typetorch bisect --good <ref> --bad <ref>` (CLI 0.22+) finds the first bad build of a branch
without rebuilding anything. Every upload is a private asset that loads by id, so the candidates are the branch's
uploads and deployments between the two refs (refs as in `typetorch test`: `#seq`, asset id, artifact id or commit).

- Each round tests up to 5 builds at once, each in its own Luau Execution task (the classic test's harness), spread
  evenly over what's left. 40 builds take about 3 rounds of about a minute each.
- Without `--repro`, any error decides. `--repro <file.luau>` runs your Luau after the boot instead: returning `false`
  or a string, throwing, or running past `--seconds <n>` means bad.
- Builds that can't load or that the repro can't run on are skipped; a round that is all skips stops the bisect.
- The answer: the first bad build, the last good one, and the `git log` between their commits.
- `--branch <b>`, `--parallel <n>`, `--dry-run` (list the candidates only), `--json` (for agents).
- It uses Luau Execution tasks, not Team Test servers: Game Server API tasks run sandboxed and can't `require` a
  loaded build.

### The health window and the last known good build

On every server (kernel 0.3.2+):

- **Load retries:** a build that fails to load is retried after 5 s, 15 s, then three times a minute apart, and servers poll their branch's head
  every 60 s, so a server that missed a message catches up.
- **Health window:** a new build is rolled back on that server when an `onStart` fails, or when its own scripts throw 3
  errors within 30 s of starting. Errors from place scripts or the kernel never count. Later errors only mark the
  server `degraded`. With kernel 0.3.7+ you can change both numbers, or turn the rollback off
  ([below](#set-the-health-window)).
- **Last known good:** the server then runs the newest build that worked: its own history first, then the branch's
  deployments (on prod, only verified ones), skipping builds that already failed there. A failed build isn't retried on
  that server; the next deploy is.
- **Boot budget:** a new server runs a playable build within **15 s** of starting, whatever fails (about 2 s
  normally). Slow reads don't stack up; a head that runs out of boot time is skipped for the next good one, retried in
  the background and swapped in when it works.

### Set the health window

Some games throw harmless errors all the time: a `WaitForChild` timeout, a nil index in a UI handler. With 40 players,
every server can hit 3 errors in the first 30 s. Then every server rolls the new build back, and `--wait` rolls the
branch back too. Every deploy fails.

Fix the errors if you can. If not, set the window in `typetorch.json` (CLI 0.7.5+, kernel 0.3.7+):

```json
"health": { "errors": 10, "window": 30 }
```

- `errors`: how many errors from the new build roll a server back. 1 to 100, default 3.
- `window`: seconds after the build starts. 5 to 300, default 30.
- `rollback`: `false` keeps a failing build running. The server only reports `degraded` (a `health_degraded`
  warning). A failed `onStart` doesn't roll back either. Load and start failures still do.
- `prod` and `dev` change any of these for builds of that channel, for example
  `"health": { "errors": 10, "dev": { "rollback": false } }`.

How it works:

- Every build carries its own values: `typetorch build` stamps them on the payload (`HealthErrors`, `HealthWindow`,
  `HealthRollback`). A change needs a new build. `build` and `deploy` print them, `doctor` shows them.
- Values out of range stop the build. Kernels before 0.3.7 ignore them (3 errors, 30 s).
- In the dev menu, **Server > Status** shows the open window under Attention ("Health window: 1/10 errors, 24 s
  left") and the build's values in the Server block.

Measure first: [count your errors on a dev soak](../getting-started/migrate.md#count-your-errors-before-you-ship).

### Wait and automatic rollback

After the message, `--wait` follows the servers' deploy reports through the [fleet API](fleet-and-alerts.md):

- **On by default for prod-channel branches** (90 s); off for dev (`--wait` turns it on, `--no-wait` off). It works on
  `deploy`, `promote`, `rollback` and `approve`. Without the fleet API it is skipped with a note.
- It polls every 5 s until every live server on the branch has reported the new `#seq`.
- **Resend:** at about 30 s, if servers are still behind and silent, it sends the same message again (same `#seq` and
  signature; servers ignore one they already applied).
- **Automatic rollback:** when 20% or more of the servers that tried the build report `failed` or `rolled_back` (at
  least one), the CLI rolls the branch back to the previous build, the same way `typetorch rollback` does (signed on
  prod), raises a critical `auto_rollback` alert, waits for the rollback's own reports, and exits 1. At a terminal it
  first shows "rolling back ... in 10 s: Ctrl+C keeps the new build".
- **Change the threshold:** `"autoRollback": { "failedPct": 30 }` in `typetorch.json` sets it for every release (1 to
  100). `--rollback-at <pct>` changes it for one command; `--no-auto-rollback` turns it off. The output says which
  one it uses ("auto-rollback at 30% ... (typetorch.json autoRollback.failedPct)").
- Failures below the threshold: a red summary, the rollback command, exit 1.
- **Servers that only stall never cause a rollback** (the build isn't proven bad): they are listed, a `server_stuck`
  warning is raised, and the command exits 0 with a warning.

### Deploy reports

Every server reports what it did with each deploy: `booted`, `swapped`, `failed`, `rolled_back` or `skipped`.

```sh
bun run typetorch report latest
bun run typetorch report "#42"
bun run typetorch servers --branch prod
```

`report` shows the counts per result, the errors with the servers that hit them, and the servers still on an older
`#seq`; it exits 1 when one failed or rolled back. More in [Live servers and alerts](fleet-and-alerts.md).

### Rollouts (dev branches)

`--rollout <1-99>` sends a dev-channel deploy to about that share of the branch's servers (stable per server);
`bun run typetorch deploy --widen <1-100>` sends the same `#seq` to more. Prod servers ignore it: to try a build on some
prod servers, use a signed [pin](#pins-ab-experiments).

## Never an empty server

Kernel 0.3.6+: **players never load into an empty baseplate**, even when no build can load (a Roblox asset outage,
every recent build broken).

**Players are held until a build runs.** From the kernel's first line, characters don't spawn and the kernel shows its
own holding screen ("Starting...", a progress bar). When the first build is ready, waiting players spawn and the screen
goes. A server joining takes about 2 s normally; the hold starts before any player can join. A swap of a running build
never holds anybody: players keep playing.

If your game spawns characters itself, set the attribute `TypeTorchHoldCharacters = false` on the `Players` service in
Studio (or keep `CharacterAutoLoads` off in the place): the kernel then never touches characters. Turning
`CharacterAutoLoads` off at runtime in your own code isn't enough, since the kernel turns it back on when it releases
the hold.

**When the head and the last known good build run nothing**, the server tries, in this order:

1. **A build the branch's other servers run fine.** It asks the live servers of its branch which build they run
   healthy, and runs the most common one. Prod servers still run only builds they can verify (a valid signature, a
   verified deployment entry, or the bootstrap head): other servers can't make a prod server run an unsigned build.
2. **The backup build baked into the place.** `typetorch kernel deploy` puts the current prod build into the place as
   `ServerStorage.TypeTorchBackup` (below). It runs with the same checks as any build (prod channel, modules only), and
   the server says so: "Running the backup build" in the dev menu's Attention, `h = backup` in `typetorch servers`, and
   a critical `backup_build` alert.
3. **Retries in the background.** Whatever runs, the server keeps trying the real build, the last known good one and
   the other servers' build (after 15 s, 30 s, then every minute) and swaps to the real one as soon as it loads, like a
   normal deploy. Players stay.
4. **Moves.** If nothing runs at all after 15 s, waiting players (and anyone who joins) are moved to a healthy server
   of the branch, else to a fresh one (private and reserved servers: a new reserved server on the same branch). A player
   moved 3 times is kicked with "Servers are restarting. Please rejoin in a minute." instead of bouncing forever.
   Alerts: `boot_failed_teleport` and `bounce_kick` (both critical).

The same happens when a swap fails halfway (the old build stopped and nothing could replace it): players see the holding
screen again until something runs.

**A player whose game code fails to start** (after its own retry) sees the holding screen; the server sends that
player the client code once more, and if that fails too, moves them to a healthy server of the branch (or back into
this one). `typetorch servers` counts them (`clients`), with a `client_failed` warning alert.

### The backup build

- Every `typetorch deploy` and `upload` keeps the uploaded payload on your machine (`.typetorch/payloads/`), because
  API keys can't download it back from Roblox.
- Every `typetorch kernel deploy` bakes the current prod build's kept payload into the place, replacing the old
  backup. Without a kept payload (prod was deployed from another machine, or before CLI support) it warns and the place
  keeps the backup it has: deploy prod once from the machine that runs `kernel deploy`. `--no-backup` skips it.
- **Automatic refresh:** after `deploy`, `approve` or `promote` publishes build N+1 to the default (prod-channel) branch
  at your terminal, the place's backup becomes build N once N is **proven healthy**: the fleet API has its reports with
  no failure or rollback, no server running it is failed or degraded, and it went out at least `backup.healthyHours`
  ago. It saves only the backup slot (a Luau Execution save, like a kernel deploy) and never blocks or fails the deploy:
  when it can't (no fleet API, an unproven build, unpublished saves, Team Create, the Save Place API setting, no place
  key, a non-interactive run) it prints one line, `backup      not refreshed: ...`. A rollback never moves the backup.
  Set it in `typetorch.json`: `"backup": { "refresh": "auto", "healthyHours": 3 }` (the defaults), or
  `"refresh": "off"`.
- **Now:** `bun run typetorch backup refresh [--build <x>]` makes a proven-healthy prod build (default: the prod head)
  the backup at once (y/N or `--yes`; `--dry-run`; an unproven build needs `--force`).
- **Hot assets:** each save publishes a new place version. When the place's hot-asset copies match the lockfile, the
  save stamps the new backup so new servers (framework 0.5.3+) keep adopting the place's copies on that version;
  when it can't, the automatic refresh is skipped with the fix (`typetorch assets sync --deploy <branch>`).
- `typetorch doctor` shows the backup in the place, with its age. It warns past 30 days.
- **Before you have keys:** you can bake a build into the place yourself and publish it from Studio, so the game
  runs on the kernel before the first deploy: [Publish before you have keys](../getting-started/fresh-setup.md#publish-before-you-have-keys).
  It runs as the backup (with its alert) until real deploys take over.
- **Player data:** the backup is an older build. If your data has a schema version, your code must refuse (or migrate)
  data written by a newer version, so a backup that runs against newer player data can't corrupt it.

### A build taken down by moderation

`bun run typetorch deploy --reupload <artifactId|#seq|commit|assetId> [--branch <b>]` uploads the exact bytes kept at
upload (`.typetorch/payloads/`) as a **new** asset, waits for moderation and deploys it like any deploy (cloud test,
approval, a new `#seq`, signed on prod). The artifact id stays; servers on the old asset swap to the new copy. Then
`typetorch backup refresh` if the backup was that build.

## Promote

```sh
bun run typetorch promote prod 12b63b9-3fa91c
bun run typetorch promote prod "#42"
```

Points a branch at a build that was already uploaded and approved (from the deployment log, or `uploads.jsonl`), with a
new `#seq`. No rebuild. It finishes a deploy that stopped after the upload, or ships something you uploaded with
`typetorch upload`. A prod-channel branch only takes prod-channel builds, even with `--force` ("rebuild for prod").

**A promoted build keeps its own channel.** Promoting a prod-channel build to a dev branch is allowed, and the deploy is
recorded with `channel: "prod"`. Private and reserved servers on that branch then run prod rules (a server applies prod
rules when its branch **or** its running build is prod-channel): `TypeTorch.channel` is `"prod"` there, the dev menu is
read-only, and stores you split by channel point at prod data. That lasts until a dev-channel build replaces it (the
next `deploy --branch <b>` from a dev git branch). To test a prod build on a dev branch without that, deploy it with
`--channel dev`.

In PowerShell, quote `#42`: an unquoted `#` starts a comment.

## Roll back

Branch-wide, for every server:

```sh
bun run typetorch rollback --branch prod
bun run typetorch rollback --branch prod --to 12b63b9
bun run typetorch rollback --branch prod --to "#41"
```

Without `--to` it picks the newest earlier deployment whose build differs from the live one. `--to` takes a commit, an
artifact id, an asset id or `#seq`. Nothing is rebuilt, uploaded or moderated, so it takes about 1 to 2 seconds. It
follows the approval policy, is signed on prod, and waits for reports like a deploy. No cloud test unless `--test` (it
goes to an earlier build).

One server only, in game:

- `/tt rollback`, or the dev menu: this server goes back to its previous different build (its own history). Devs on
  dev-channel servers; owners on prod-channel servers.

Automatic: see [Safe deploys](#safe-deploys).

## The deployment log

```sh
bun run typetorch deployments
bun run typetorch deployments --branch prod --limit 20
bun run typetorch branch ls
```

Every row has `#seq`, time, action (deploy, rollback, promote), `branch@commit`, artifact id, asset id and who; `*`
marks each branch's live head. Uploads that never went out are listed with their `promote` command.

- The logs live in the **state dir**: `.typetorch/` in the game, or `TYPETORCH_STATE_DIR`. Deploys from one machine
  take a lock there, and the DataStore counter keeps `#seq` unique across machines.
- Every command takes `--json`.
- `deployments` shows **this machine's** log. `branch ls` also reads the kernel's DataStore heads, so it sees deploys
  made on other machines.
- `deployments.jsonl` in the state dir is the full record, one JSON row per `#seq`, with `action`, `channel`, `branch`,
  the artifact and `by`. It shows what `deployments` and the dev menu leave out, such as the channel a promote kept.

### Deploy marks on the backend

With a [backend](fleet-and-alerts.md) set up (CLI 0.9.1+), the CLI tells it about each release and place publish, so the
explorer can show them:

| After | Request | Holds |
|---|---|---|
| `deploy`, `approve`, `promote`, `rollback` (an automatic one too), `keys rotate` / `keys resign` | `POST /v1/fleet/deploy` | `#seq`, branch, artifact, channel, the kind (`deploy`, `rollback`, `promote`, `resign`), the build it replaced, your `--message` |
| `kernel deploy`, `kernel restore` | `POST /v1/fleet/mark` | the kernel version, the new place version |
| `backup refresh` (manual or automatic) | `POST /v1/fleet/mark` | the build that became the backup, the new place version |

- They use the fleet API key (`TYPETORCH_API_KEY`), like the CLI's alerts. Without it or `backend.url` in
  `typetorch.json`, nothing is sent.
- Best effort: 5 s timeout, never fails or holds up the command. When one doesn't go through, the output has one line,
  `mark        no chart mark for ...`.
- The explorer shows them on the **Deploys** page (the release history) and as vertical markers on its charts. The
  deploy mark is also the start time the backend's stuck-server check measures from.

## Pins (A/B experiments)

A pin holds chosen live servers on a known build, for a canary or an A/B test, until the next deploy that reaches them,
an unpin, or the server closing. Pins are never stored.

```sh
bun run typetorch pin 12b63b9-3fa91c --branch prod --pct 10
bun run typetorch pin 12b63b9-3fa91c --branch prod --servers <jobId>,<jobId>
bun run typetorch pin --unpin --branch prod --all
```

- `--pct 1-99` picks about that share of the branch's servers (stable per server); `--servers` names JobIds.
- Pins sent to prod-channel branches are **signed** and need your y/N; prod servers refuse unsigned ones. A signed pin
  may run a dev-channel build on public servers: your signature is the approval.
- In game: on dev servers, devs pin from the dev menu (Server > Branch, Manage > Servers) or `/tt pin <assetId>`.
  Owners can load a build on the server they are in, prod included
  ([Branches and channels](branches-and-channels.md#owners-switch-any-server-in-place)).
- The pinner must be an owner: `--by <userId>`, else the single `owner` in `members`, else the creator.
- [Analytics](analytics.md#experiments) compares pinned servers with the rest (per-server experiments).

## Kernel updates

Code and framework fixes never need a restart. A new **kernel** does: it lives in the place, so it changes with a place
publish, and only new servers run it. Kernel updates are manual (an agent can do them for you, with your OK:
[agent playbook](../agents/AGENTS.md#updating-the-kernel-in-a-game-agents)):

1. `bun run typetorch kernel deploy --dry-run` patches the kernel folders and the kernel's settings into the place's newest
   version (it must be published) and shows the summary: kernel old -> new, scripts changed per folder, settings, references.
   Nothing is saved or published. A place without a kernel yet needs `--install`.
   - **Unpublished Studio saves?** When the newest version is a save (Studio or Team Create) that was never published,
     the command refuses and lists those versions. Pick a base with `--base`: `--base published` patches the last
     published version (the saves stay only in version history), `--base latest` patches the newest save and so ships
     that work with the kernel, `--base <n>` takes version `n`. Use the same `--base` for the real run.
2. `bun run typetorch kernel deploy --yes` (or the y/N prompt) saves and publishes it through a Luau Execution task, with no
   download. It needs the place setting **Allow place to be updated using Save Place API** (Creator Hub > Creations > the
   experience > Places > the place > Permissions; off by default for places made in Studio) and no active Team Create session.
   It refuses if someone published meanwhile. Undo: `bun run typetorch kernel restore --version <the version before>`.
3. Move players to new servers. The dev menu shows "Kernel update" on old servers, with a **Migrate** button that moves
   everyone on that server to a fresh one. Or move every public server at once with a
   [soft shutdown](#soft-shutdown) (kernel 0.5.14).

If the place doesn't allow saving through the API (a Studio-made place with the setting off), use a copy instead. In Studio,
**File > Download a Copy** of the live place (a binary `.rbxl`), and note its place version. Then
`bun run typetorch kernel deploy --dry-run --place-file <file> --base <version>` replaces only the kernel folders in that copy,
checks that everything else is unchanged, and writes the patched file and a report. The same command with `--yes` (or the
y/N prompt) publishes it, and refuses if someone published meanwhile. Keep the downloaded copy:
`bun run typetorch kernel restore <file>` publishes it back (undo). The CLI can't download the copy itself:
`legacy-asset:manage` can't be given to API keys.

A new, empty place takes `kernel deploy --replace-place --yes` instead
([fresh setup step 8](../getting-started/fresh-setup.md#8-publish-the-kernel-place-owner)).

### Soft shutdown

A soft shutdown (kernel 0.5.14+ and CLI 0.22+) moves the players of every old **public** server
into fresh public servers on the new place version, with their session state, after a kernel update:

1. Each old public server shows a short chat notice, then saves each player's session through the game's
   `onSoftShutdown` handlers (below).
2. Players go to one new reserved server for a few seconds while the old servers empty, then on into fresh **public**
   servers, so friends can join them again. Their state is restored when they arrive.
3. Anyone who can't be saved or moved stays where they are and plays on. **Nobody is kicked.** Private (VIP) and
   reserved servers keep their players.

**Only when you say so.** It never runs by default:

```sh
bun run typetorch kernel deploy --yes                 # asks "soft shutdown?" y/N after the publish (default no)
bun run typetorch kernel deploy --yes --soft-shutdown # sends it without asking
bun run typetorch kernel soft-shutdown --dry-run      # later: show what would be sent
bun run typetorch kernel soft-shutdown                # later: y/N, then send
```

`--yes` doesn't answer the soft shutdown question, and without a terminal and without `--soft-shutdown` nothing is
sent. `kernel soft-shutdown` targets the place version of the last kernel deploy recorded on this machine; from
another machine, pass `--place-version <n>`. The order is signed with the place's prod keys by an owner and expires
after 120 s. Before sending, the CLI says how many servers will move, can't, or are skipped (when the fleet API is
set up); progress shows in `typetorch servers` (old servers disappear
as they empty) and `typetorch alerts` (`soft_shutdown_partial` when some players stayed). Sends are logged to
`soft-shutdowns.jsonl`.

**Old servers must run kernel 0.5.14+ to obey.** A server on an older kernel ignores the order and runs until it
closes; so the first kernel deploy that brings 0.5.14 can't soft-shut-down the servers still on the kernel before it.

**Carry state across.** Register handlers on the raw kernel API (`this.ctx.kernel` in a **server** module). There is
no framework wrapper yet, and the framework's `ServerKernel` type doesn't list it, so TypeScript needs a cast. Check
that the method exists: builds also run on servers with a kernel before 0.5.14, which don't have it.

```ts
const kernel = this.ctx.kernel as unknown as {
  onSoftShutdown?(handlers: {
    save: (player: Player) => unknown;
    restore: (player: Player, value: unknown) => void;
    notice?: (seconds: number) => void;
  }): void;
};
if (kernel.onSoftShutdown !== undefined) {
  kernel.onSoftShutdown({
    save: (player) => this.rounds.sessionOf(player), // plain data: position, round state, party
    restore: (player, value) => this.rounds.resume(player, value),
  });
}
```

Without handlers, players move without state. `save` gets 5 s per player; the value is serialized, kept in the
DataStore `TypeTorchSoftShutdown` and claimed once on arrival, within 3 minutes. Teleport data carries only a one-time
code, never the state.

::: warning Session state, not saves
The restored value isn't a trusted record: a player could rejoin with the same code and get it again until it is
claimed. Keep inventory, currency and anything durable in the game's own saves; use `save`/`restore` for position,
round state or a party.
:::

`/tt status` (kernel 0.5.14) also shows the place version, the job, how the player arrived and the soft shutdown
counters. Proven live on the TypeTorch test place on 2026-12-24 with one player and one server: notice within 11 s, a
new public server on the new version 22 s after the order, state restored, no kick. Not measured yet: many servers
at once, and the limits of TeleportData and of serializing large game values (the kernel reference lists them). Details: the CLI and kernel READMEs ("Soft shutdown").

## Timings (measured)

| Step | Time |
|---|---|
| build | about 3.5 s |
| upload + moderation | 1.5 to 10 s |
| cloud test (prod) | about 11 s classic, about 22 s swap rehearsal |
| message to live servers | 0.8 to 1.8 s |
| load + swap on the server | about 0.25 s |
| **command to players on the new build** | **about 7 to 9 s** (plus the cloud test on prod) |
| **rollback** | **about 1 to 2 s** |
| new server to a playable build | about 2 s, at most 15 s (players are held meanwhile) |
| kernel 0.3.6, nothing loads: to another server's build / the backup / the moves | about 5 s / 5 to 10 s / 15 s (simulated) |

## No CI for your game

TypeTorch ships no GitHub Actions or other hosted CI for games: hosted CI is a common supply-chain risk, and it would
need your keys. Builds, cloud tests and deploys run from your own machine. `approve --import <dir>` exists for
automation you choose to run yourself. (TypeTorch's own packages are released by tag-triggered workflows:
[Releases](../README.md#releases).)
