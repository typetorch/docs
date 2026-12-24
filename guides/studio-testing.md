# Testing in Studio

Run your **local** code in Studio with the real kernel, the dev menu and DataStores, without uploading anything.
`typetorch serve` runs the whole Studio loop in one process, and the **TypeTorch Studio plugin** attaches to it by
itself: no Connect button, and a save reaches a running playtest without Stop + Play.

- Needs kernel 0.3.1+ in `node_modules/@typetorch/kernel` for the local payload, and **kernel 0.5.4+** for live reload
  in a playtest. CLI 0.11+ for `typetorch serve` (0.12+ for the `--remote` tunnel and pairing link, 0.12.2+ for the
  `live` script default and Rojo's restarts below, 0.15+ for the hot asset Diff, 0.20+ for the serve hub). The
  template's `@typetorch/cli` range (`^0.9.1`) stays on 0.9.x: `bun add -d @typetorch/cli@latest` gets the current
  release. Studio plugin 0.7.3 is the latest release.
- Deploy messages never reach Studio playtests, so Studio doesn't follow your deploys. The kernel mounts your compiled
  code straight from `ServerStorage.TypeTorchDev.Payload`, which Rojo syncs.

## Set up (once)

- **`studio.project.json`** from the template, next to `default.project.json`. It syncs the kernel from
  `node_modules/@typetorch/kernel`, your compiled payload (`out/`, `include/` and the packages) into
  `ServerStorage.TypeTorchDev.Payload`, and the kernel place's baseplate and spawn.
- **The TypeTorch Studio plugin.** Download `TypeTorchSync.rbxm` from the
  [latest release](https://github.com/typetorch/studio-plugin/releases/latest) into Studio's plugins folder (Windows:
  `%LOCALAPPDATA%\Roblox\Plugins`), then restart Studio or reload plugins. From a checkout of
  [typetorch/studio-plugin](https://github.com/typetorch/studio-plugin):
  `bun run typetorch studio install-plugin --from ../studio-plugin` builds it into the same folder with Rojo. The plugin
  is not on npm. There is also a [Creator Store copy](https://create.roblox.com/store/asset/135066807179101/TypeTorch),
  but it is updated by hand and can lag behind the GitHub release. It carries Rojo's own sync (7.7.0-rc.1, the version
  `rokit.toml` pins), so you don't need the stock Rojo plugin; if you keep it, connect only one of the two at a time.
- **Game Settings > Security > Enable Studio Access to API Services**, so DataStores work in a playtest.
- The first time the plugin probes `typetorch serve`, Studio asks to allow its HTTP requests to localhost: allow it.

## Run it

In the game folder:

```sh
bun run typetorch serve
```

It starts, and restarts when they exit (after 0.5 s, doubling up to 10 s while a child keeps crashing):

- **watch**: the game's `watch` script (else `rbxtsc -w`). Compile errors are kept for `serve status` and the plugin's
  panel. `--no-watch` leaves compiling to your editor.
- **rojo**: `rojo serve studio.project.json` (else `default.project.json`; `--project <file>`) on Rojo's port 34872 or
  the next free one (`--port`). If another process holds the port when Rojo (re)starts, Rojo moves to the next free
  one and the plugin follows. Rojo can't follow a `$path` folder (`out/server`, ...) that is deleted and recreated, as a deploy's
  clean build does, so serve restarts Rojo when that happens; `serve status` shows it.
- **live**: the game's `live` script from `package.json`, when it has one. On by default; `--no-live` turns it off.
- **extra scripts**: `--with <a,b>` runs those `package.json` scripts with `bun run`.
- **the control API** on `127.0.0.1`, the first free port of 34880-34887 (loopback only, no browser can call it).
  `.typetorch/serve.json` (git-ignored) records the port, and the children's process ids, while it runs.

A serve that was killed (kill -9, a closed SSH session) leaves its children running, and that Rojo keeps its port. The
next `serve` (or `serve status`) stops them on Linux; on Windows and macOS it names them so you can stop them.

Open a place of your experience in Studio. The plugin finds the serve whose `typetorch.json` `universeId` matches the
place and syncs; another experience's place or an unpublished file syncs only after **Connect anyway** in its panel.
Press **Play**.

**Check:** the plugin's panel (the TypeTorch toolbar button) says "Synced", Server > Status in the dev menu shows "Studio: local
payload", and `/tt status` says "local payload". The artifact id is `local-<HHMMSS>` on branch `dev` (or the `Branch`
attribute of `ServerStorage.TypeTorchDev`), dev channel.

Ctrl+C, or `bun run typetorch serve stop` from another terminal, stops everything. Other subcommands:
`serve status` (children, attached Studios, sync state, compile errors), `serve restart <watch|rojo|claude|script>` and
`serve logs [--studio] [--since <seq>] [--limit <n>] [--follow]` (`--studio`: Studio's Output, as the plugin forwards
it).

The two-terminal loop still works: `bun run watch` and `bun run studio` (`rojo serve studio.project.json`) with the stock
Rojo plugin, but nothing reloads a running playtest then.

## How it behaves

- **A save reaches the running playtest.** In a playtest the plugin also runs in the server and syncs into the running
  game; it sets `LiveReload` on `ServerStorage.TypeTorchDev`, and the kernel (0.5.4+) reloads a fresh copy of the local
  payload about 0.4 s after the last change, server and client code, as Reload does. Turn it off in the panel's
  Playtest card ("Live playtest: on"). With an older kernel, code changes need Stop + Play.
- **Reload tests swaps.** The dev menu's Reload (or `/tt reload`) remounts a fresh copy of the same code, so you can
  test `persist`, `onSwapOut`, update toasts and everything else a deploy does, while you play.
- Deploys and the 60 s poll don't move a local session. A pin or a branch switch in the dev menu still loads an
  uploaded build; Reload comes back to the local copy.
- To boot the branch head instead, delete `ServerStorage.TypeTorchDev.Payload` (with the sync disconnected).
- In Studio everyone is a dev with the owner role, so kick and ban can't be tried there.
- A dropped connection or a restarted `serve` reconnects with a full resync. Until then the panel says
  **Disconnected** (red) with how long ago, and keeps retrying. "Auto-connect: on" in the panel turns it off per place.
- In a playtest the toolbar and the panel stay (on the client in Play, the server in Run), with only the status,
  playtest and compile cards: pairing and hot assets act on the edit session.

## Hot assets from the panel

The plugin's **Hot assets** card does [hot assets](hot-assets.md) without publishing the place first: select models or
UI, **Add** marks them (`TypeTorchAsset`, a key from the name or the name box; with one hot asset selected, a new
name turns Add into **Rename**), **Remove** unmarks them. Each marked instance shows as new, changed, up to date, or
what a sync would refuse.

- **Check** runs `typetorch assets status` on the plugin's export of the open place (locally, no key needed).
- **Upload** runs `typetorch assets sync` on it.
- **Publish to dev** runs `assets sync --deploy dev` (`serve --dev-branch <b>` picks another dev branch, and the
  button is named after it; a prod-channel branch is refused). The deploy follows your `approval` policy like any
  other: with `"approval": "all"` it becomes a proposal for `typetorch approve`.
- **Diff** (CLI 0.15.0+), on each new, changed or removed row after a check: the instances added, removed or changed
  inside that asset, with old and new property values (at most 30 instances and 8 properties each). The old side is
  the copy of the lockfile's version that `assets status` and `sync` keep in the state dir
  (`.typetorch/hot-assets/<hash>.rbxm`); for a lockfile synced on another machine the diff only summarizes the new
  export, until a sync here. With an older CLI the button stays hidden.

A button shows only when it has work. While the panel is open in edit mode and a serve is attached, the check also
runs by itself every 30 seconds (never while a job runs, never with nothing marked), and once after every
(re)connect. It sends a job to serve only when the place or the lockfile changed since the last check.

They run inside `serve` with its keys from the game repo's `.env` (progress in `serve logs`). Because the export comes
from the open place, the lockfile records place version 0 for changed entries; the next sync from a published place
records a real version again.

## Agents and Studio

`typetorch serve --detach` starts serve in the background (log: `.typetorch/serve.log`) and returns once it answers;
every subcommand takes `--json`. An agent can then drive the Studio the plugin attached:

```sh
bun run typetorch studio status            # attached Studios (edit, playtest server and client), sync state
bun run typetorch studio reconnect         # resync from scratch, wait for the result (--anyway: another experience)
bun run typetorch studio play              # start a playtest (--run: Run mode, no player)
bun run typetorch studio logs --follow     # Studio's Output, edit and playtest
bun run typetorch studio stop              # end the playtest
```

`--target <id|edit|server|client>` picks the Studio (default: the edit DataModel; `stop`: the playtest server), and
`--timeout <s>` how long to wait for its answer (default 20).

The plugin keeps listening for these while its sync is down, so an agent can always get Studio back. When no Studio is
attached at all, run this in Studio's command bar (or the Roblox Studio MCP's `execute_luau`) and the plugin reconnects:

```lua
game:GetService("ServerStorage"):SetAttribute("TypeTorchReconnect", os.time())
```

`typetorch mcp` serves the same over stdio as MCP tools (`serve_status`, `serve_start`, `serve_stop`, `serve_logs`,
`studio_logs`, `studio_reconnect`, `studio_play`, `studio_stop`, and the [preview](#without-studio-a-preview-server)
tools). Claude Code, from the game repo:
`claude mcp add typetorch -- bunx typetorch mcp`.

## Without Studio: a preview server

`typetorch preview <branch>` (CLI 0.22, merged, not on npm yet) starts one **Team Test** server of the place through
Roblox's Game Server API, with no players and no Studio, in about 10 to 20 s. The place's kernel boots the build there,
and you (or an agent) run Luau on it:

```sh
bun run typetorch preview prod                              # start it, print its JobId and its log
bun run typetorch preview feature/shop                      # another branch (kernel 0.5.15)
bun run typetorch preview exec 'print(#workspace:GetChildren())'
bun run typetorch preview exec -f check.luau                # a file
bun run typetorch preview exec                              # a REPL
bun run typetorch preview logs                              # the server's last 500 log lines
bun run typetorch preview stop --all
```

- **Turn it on per place:** `"preview": { "enabled": true }` in `typetorch.json`. A Team Test server uses the place's
  real DataStores and MemoryStores and runs any Luau you send, so turn it on for a test or dev place only, never for a
  production game.
- **Any branch.** The default branch (`defaultBranch` in `typetorch.json`, usually `prod`) boots on the server as on a
  reserved server, so the preview runs exactly the live head. **Another branch** needs kernel 0.5.15 in the place
  (merged, not on npm yet): the CLI signs a one-time branch ticket with the place's prod keys (the key files, as for a
  prod deploy) for this server and the branch's live head, and the kernel swaps the server to that head the real way,
  under that branch's name, channel and rules (a prod-channel branch still takes only prod-channel builds). Nothing is
  stored, and the server then follows that branch's deploys. Tickets are refused on public servers. A dev-branch
  preview keeps dev rules for the rest of its life, muted and flagged `TypeTorchTest`. An older kernel refuses the
  ticket and the server is stopped; no live build or no key files: refused before a server starts.
- `exec` warns when the server no longer runs the previewed build (a deploy, rollback or reload swapped it).
- `exec` prints output in order, then the returned values (`--json` for one object). Each entry is its own sandboxed
  task: locals end with the entry, and it can't `require` the game's modules. `vars.name = value` keeps a value between
  entries.
- The CLI keeps the server alive and stops it on Ctrl-C, on exit, or after `--keep <min>` minutes without an `exec`
  (default 10, max 120). `--detach` returns at once; Roblox then stops the server about 3 minutes after the last task.
- Key: `OPENCLOUD_GAMESERVERS_KEY`, else the assets key. Roblox allows at most 5 Team Test servers per place.
- **Agents:** `typetorch mcp` has `preview_start`, `preview_exec`, `preview_logs` and `preview_stop`. It stops the
  servers it started when it exits.

Details: [CLI reference](/reference/cli#preview-a-live-server-to-run-luau-on).

## A copy of a live server: twin

`typetorch twin <jobId>` (kernel 0.5.13, framework 0.7.9 and CLI 0.22; merged, not on npm yet) copies one live
server's state into a fresh **Team Test** server running the same build, so a bug seen there can be reproduced on
demand. `typetorch servers` lists the JobIds.

```sh
bun run typetorch twin 5f0c1a2b-... --keep 15                  # capture, restore, keep it 15 idle minutes
bun run typetorch preview exec --server <twin jobId> 'return workspace.Mobs:GetChildren()'
bun run typetorch twin 5f0c1a2b-... --run repro.luau           # run one file on the twin, then stop it
bun run typetorch twin 5f0c1a2b-... --capture-only --save bug.ttw
bun run typetorch twin --from-file bug.ttw --keep 10           # restore it later
```

- **What is copied:** the kernel's persist store (without the kernel's own keys) and whatever the game registered
  with `TypeTorch.twin.register(name, { snapshot, restore })`. Plain data only: Vector3, CFrame and other value types
  survive, Instances and functions are dropped and listed. At most 4 MiB per part, 24 MiB in all. Players and the
  DataModel itself are not copied: register a hook for the entities that matter.

  ```ts
  TypeTorch.twin.register("Rounds", {
  	snapshot: () => ({ round: this.round, mobs: this.mobs.map((m) => ({ kind: m.kind, cf: m.root.CFrame })) }),
  	restore: (saved) => this.rebuild(saved),
  });
  ```

- **Signed:** the capture and the restore each need a ticket signed with the place's prod keys (the files of a prod
  deploy), bound to one server, used once, valid for 14 minutes. Nobody without the keys can make a server hand over
  its state.
- **The twin runs the snapshot's build** (the kernel swaps to it through its usual swap path, on the snapshot's place
  version), then calls each hook's `restore`. The CLI prints what each hook said. `--keep` makes it a preview, so
  `preview exec --server` reaches it (with `"preview": { "enabled": true }`); it is stopped after that many minutes
  without an exec, on Ctrl-C, or by `preview stop`. The server is always stopped when the command ends.
- **Player data:** a snapshot holds whatever the hooks return. Snapshot what a repro needs, never tokens: the kernel
  replaces the secrets it knows with `"<redacted>"`, not the game's own. TypeTorch keeps no copy at rest; the CLI holds
  it in memory and writes a file only with `--save` (mode 0600; delete it when the bug is found). Roblox keeps the task results
  that carried it for 24 hours. A twin shares the place's DataStores: game code must check
  `TypeTorch.twin.isTwin()` and never save there ([Player data](player-data.md#rules-that-apply-to-any-library)).

Details: the CLI and framework READMEs ("Twin").

## A Studio on another machine

`bun run typetorch serve --remote` lets someone else's Studio sync from your machine. With CLI 0.20+, every project's
serve on your PC shares one **serve hub**: one gateway and one tunnel, and one pairing per device.

1. The first `serve --remote` starts the hub in the background: a gateway on `127.0.0.1:34890` (`--remote-port`) and a
   free Cloudflare quick tunnel to it (no account; `cloudflared` is installed when it's missing). Every later
   `serve --remote`, in this repo or another game's, registers with the same hub.
2. Once the tunnel answers, serve prints a **one-time pairing link** (valid 15 minutes) for this project. `serve status`
   shows it again. `typetorch serve pair --projects <name,...>` (or `all`) makes a link for several projects; with
   `--projects` alone you pick them from a list. Several links can wait at once.
3. The other person pastes the link into the plugin's **Server** card and presses **Pair**. Their Studio stays paired
   with your PC for 30 days, for every project the link granted. Opening another granted project's place needs no
   new pairing. **Use this computer's serve** goes back.

Manage devices from your PC:

```sh
bun run typetorch serve devices                       # paired devices and their projects
bun run typetorch serve devices grant <device> all    # or a list of project names
bun run typetorch serve devices revoke <device>       # or --all; serve unpair does the same
bun run typetorch serve hub status                    # the address, running projects and waiting codes
bun run typetorch serve hub stop
```

- The hub exits 10 minutes after the last serve stops (`--idle-minutes`, 0 = never). Restarting one project's serve
  keeps the hub, so the tunnel address stays. Its log is `~/.config/typetorch/serve-hub.log`.
- A quick tunnel's address changes only when the hub restarts; each serve then prints a new link. For a fixed address,
  run your own named tunnel to `http://localhost:34890` and pass `--url https://<your tunnel>`. `--no-tunnel` opens
  none and leaves `typetorch serve pair --url <it>` to you (the URL is remembered). The serve that starts the hub picks
  these settings; run `serve hub stop` to change them.
- A project is named by `typetorch.json` `"project"`, or `<universeId>/<placeId>`. A device that isn't granted the open
  place's project gets nothing from it. The plugin says so, with the `serve devices grant` command to run. When the
  project is granted but its serve isn't running, the plugin says to start it.
- A remote Studio syncs code read-only, reports its state and Output, and runs the Hot assets buttons (uploads with
  your keys, deploys only to the dev branch). It can't stop or restart serve, read serve's log or drive other Studios,
  and `typetorch studio ...` and the MCP tools never pick a remote Studio unless `--target` names it.
- Every request but pairing needs that device's token (kept hashed in `~/.config/typetorch/serve-devices.json`). Five
  wrong codes in a row drop every waiting code until you make a new one.
- **Older versions.** The hub pairing needs plugin 0.7.3+. With a CLI before 0.20 (no hub), plugin 0.7.3 keeps one
  pairing per place and uses a paired serve only for the place it serves. Devices paired before the hub move into it
  the first time that project's serve registers, and their tokens keep working.

## Claude in Studio

`bun run typetorch serve --claude` also runs [remote-claude](remote-claude.md#from-studio) on this machine
(no tunnel), and the plugin's **Claude** button opens a chat with Claude Code, like the in-game DEV > Claude tab.
Code mode only: Claude edits a copy of your branch, and you **Apply** the change into this checkout (Rojo syncs it to
Studio), **Deploy** it to the dev branch, or **Discard** it. With CLI 0.12.2+ this needs `@typetorch/dev-server` 0.4.0
or later (see [From Studio](remote-claude.md#from-studio)).

## Don't publish that session

Live servers ignore `ServerStorage.TypeTorchDev`, but it bloats the place, and `typetorch doctor` warns when the
published place still holds it. Publish the place only through the kernel deploy (or your own clean Studio session).

## Without a local payload

A Studio playtest with no `ServerStorage.TypeTorchDev.Payload` boots an uploaded build: the head of
`ServerStorage.TypeTorchDev`'s `Branch` attribute, or of `defaultBranch`. It reads the stored heads from DataStores, so
it also needs Studio API access. (Kernel 0.3.8 dropped the `BootAssetId` and `Registry` attributes, stand-ins for the
old ConfigService registry.)
