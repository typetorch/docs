# Branches and channels

## Branches

A **branch** is a name that points at one build (an artifact): `prod`, `dev`, `feature-x`. Deploying a branch moves
the pointer and tells live servers on that branch to swap.

- The TypeTorch branch comes from your git branch: `typetorch.json` `branches` maps git names (`"main": "prod"`);
  unlisted ones use their own name, lowercased, with `/` turned into `-` (`feature/Login` → `feature-login`).
  `--branch <name>` overrides it.
- **Public servers run `defaultBranch`** (`prod`). New public servers always boot it.
- **Private and reserved servers can run any branch.** Their choice is stored and survives a restart.
- **Owners can switch any server in place**, public and prod ones included ([below](#owners-switch-any-server-in-place)).

| How | What happens |
|---|---|
| `/tt new <branch>` | a new reserved server on that branch; you are teleported there |
| `/tt branch <name>` | this server switches: devs on private and reserved servers; owners on any server |
| Dev menu > Server > Branch > **Switch** | the same. On a public server, devs who aren't owners get **Join** instead: it moves only them to a reserved server on that branch |
| A join link (`typetorch join-url --branch <name>`) | you join the game and land on a new reserved server on that branch, without the menu ([below](#join-links)) |
| `ServerStorage.TypeTorchDev` `Branch` attribute | the branch a Studio playtest boots ([Testing in Studio](studio-testing.md)) |

## Join links

A join link drops a dev straight onto a **new reserved server** on a branch. It does what Server > Branch > **Join**
does, but with no menu and no confirm. Agents and scripts use it to start a playtest: press Win+R, paste the link,
press Enter. Needs framework 0.7.8 and CLI 0.21.

```sh
typetorch join-url --branch dev
# roblox://experiences/start?placeId=<placeId>&launchData=%7B%22tt%22%3A%7B%22v%22%3A1%2C%22branch%22%3A%22dev%22%7D%7D
```

- **How it works.** Roblox joins whichever server it picks, usually a public `prod` server. That server reads the
  join's launch data (`{"tt":{"v":1,"branch":"dev"}}`), checks that you are a dev, and teleports you to a new reserved
  server on that branch.
- **`--asset <id>`** boots the new server pinned to that known deployment. **`--web`** prints the
  `https://www.roblox.com/games/start?...` link, for a browser.
- **Devs only.** Anyone can write launch data, so the link only picks the branch. The server checks the role (the same
  check as the dev menu), and the kernel checks again. A non-dev's link does nothing: no message, no teleport.
- **No loops.** It runs once per player per server: a hot swap doesn't send you again. It doesn't run on a reserved
  or private server that already runs that branch (and build).
- **Failures.** A failed reserve or teleport is tried 3 times, 2 s and 5 s apart. The kernel's refusals aren't retried
  (not a dev, no build on that branch). A label at the top of the screen says what is happening. Studio does nothing.
- **Your own launch data.** The link uses only the `tt` key of a JSON object, so a game can put its own keys next
  to it.
- **The landing server does the move.** That server's build must have framework 0.7.8 or newer, with devtools on.
  For a deep link that usually means the `prod` build. A dev deploy alone isn't enough.

## Owners switch any server in place

Owners (see [roles](security.md#who-can-do-what)) can change what the server they are in runs, prod included, while
everyone stays in the game. Needs kernel 0.3.4 and framework 0.3.2.

- **Switch** (Server > Branch, or `/tt branch <name>`): this server follows that branch from now on, and takes its
  deploys. On a public server this lasts only for this server's lifetime: new servers still boot the signed `prod`
  build. On a private or reserved server the choice is stored, as before.
- **Load here** (Server > Branch, on a build, or `/tt pin <assetId>`): this server runs that build. It is a normal pin:
  it holds until the next deploy of the branch reaches the server, an unpin, or the server closing.
- **Reload** and **Rollback** work as usual.
- **To go back,** switch to `prod`.
- Each switch takes two taps (a green Confirm, then "Switching..."). The dev menu allows one swap per server every 2 s.
- It changes this server only. Other servers are moved by deploys, or by signed pins from the CLI
  ([pins](deploy-and-rollback.md#pins-ab-experiments)).

## Channels

Every branch and every build has a **channel**: `prod` or `dev`. It is the security class.

- `typetorch.json` `channels` sets it per branch; unlisted branches are `prod` when they are `defaultBranch`, else `dev`.
  The CLI reads it from there. Servers (kernel 0.3.8+) read `defaultBranch` and `channels` from the
  [signed settings record](settings.md): after changing either, run `bun run typetorch settings push`.
- A build gets the channel of the branch it was built for (`--channel` overrides it). Prod builds compile debug prints
  away (`$print`, `$warn`) and strip source paths.
- A server's **effective channel** is the strictest of its branch's channel, its build's channel, and `prod` for every
  public server.

| | prod channel | dev channel |
|---|---|---|
| Deploy messages | signed (kernel 0.3 verifies) | unsigned |
| Approval (`"approval": "prod"`) | y/N at your terminal | published at once |
| Cloud test before publishing | always | with `--test` |
| `deploy --wait` | on by default | with `--wait` |
| Dev menu | read-only: no Dex edits, no cheats. Owners can still switch the server they are in | edits allowed (audited) |
| remote-claude | refused | allowed for the users you list |
| Pins from the CLI or other servers | only signed ones (`typetorch pin`) | dev menu, `/tt pin` or `typetorch pin` |

- A prod-channel branch refuses a dev-channel or dirty build unless you pass `--force` to `deploy`. `promote` refuses
  it even with `--force` ("rebuild for prod").
- The other way round is allowed, and the build keeps its channel: a prod-channel build promoted to a dev branch makes
  that branch's private and reserved servers run prod rules (`TypeTorch.channel` is `"prod"`, read-only dev menu,
  channel-split stores on prod data) until a dev-channel deploy replaces it
  ([Promote](deploy-and-rollback.md#promote)).
- A public server stays effective `prod` whatever it runs: an A/B pin of a dev build, or an owner's switch to a dev
  branch. Its dev menu stays read-only.

## A typical flow

```sh
git switch -c feature/shop
bun run typetorch deploy            # branch feature-shop, dev channel
```

In game: `/tt new feature-shop`, test, then merge into `main` and deploy `prod` from there. Each deploy is logged with
its commit; `bun run typetorch branch ls` lists branches, their channels and live heads.

## Removing a branch

Servers record at most **32 branches** (`branch ls` warns from 28). Remove dev branches you are done with:

```sh
bun run typetorch branch rm feature-shop --dry-run
bun run typetorch branch rm feature-shop
```

- It removes the branch's head from the kernel's DataStore heads (y/N, or `--yes`) and hides it in this machine's log.
- It refuses the default branch and every prod-channel branch, a head that changed since it was read, and a branch live
  servers still run (checked through the [fleet API](fleet-and-alerts.md); without it, only with `--force`).
- Servers' MemoryStore copy keeps the branch until it expires (45 days after its last write). Deploying the branch
  again recreates it.

## Data on dev branches

Dev branches run in the same universe, so they can reach the same DataStores. Split your store names by channel so a
test server never writes real players' data:

```ts
const name = TypeTorch.channel === "prod" ? "PlayerData" : "PlayerData_dev";
```

See [Player data](player-data.md).
