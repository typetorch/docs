# Migrate an existing roblox-ts game

This guide moves a roblox-ts game to TypeTorch: the method, the rules every module must follow, and before/after code
for each pattern. An AI agent can do most of it for you with the [agent playbook](../agents/AGENTS.md); this page is
what it follows.

**TypeTorch is roblox-ts only.** A game written in plain Luau has to move to roblox-ts first.

## What changes

| | Before | After |
|---|---|---|
| Where code lives | Scripts and ModuleScripts in the place, published with the place | a **payload** (ModuleScripts only) uploaded per build; the place holds only the **kernel** |
| How updates ship | publish the place, restart or migrate servers | `typetorch deploy`: live servers swap in seconds, players stay |
| Entry points | `*.server.ts`, `*.client.ts` | `src/server/boot.ts`, `src/client/boot.ts`, called by the kernel |
| Services | Flamework, Knit or singleton modules | `@Service()` / `@Controller()` classes that extend `Module` |
| Lifetime | the whole server | one **generation**: started, stopped and replaced on every deploy |
| Remotes | RemoteEvents/RemoteFunctions you create | `createNetwork` over the kernel's two stable remotes, with generated guards |
| State | module variables | the module instance, or `persist` when it must survive a swap |

The big idea: **every module must be stoppable and restartable.** A deploy stops the running code and starts a fresh
copy in the same server. Whatever a module made or connected must go away with it, and whatever must survive goes in
`persist`.

> **The goal of a hot swap is that players don't notice it.** A migration isn't done until a swap at any moment
> (mid-round, mid-cutscene, mid-purchase) leaves the game exactly as it was: the same round with the same time left,
> players where they stood, the same screen, the same money. A game that restarts its round, respawns players or replays
> its intro on a swap still has work left, even when it builds and passes every check. The rules make modules safe to
> stop; [Invisible swaps](#invisible-swaps-the-hard-parts) covers the rest (round loops, world Instances, the client's
> gap, handshakes, money, handlers that outlive a swap).

## Before you start

- Install the tools from [Fresh setup](fresh-setup.md) step 1 (Bun, git, Rokit).
- Keep a copy of the [template](https://github.com/typetorch/template) next to your game as the reference
  (`git clone https://github.com/typetorch/template ../template`). When in doubt, copy what the template does.
- Work on a branch: `git switch -c typetorch-migration`. Commit after every step that builds.
- Keep a list of what you change and what's left (`MIGRATION_NOTES.md`).
- Don't change DataStore names or the shape of saved data during the migration.
- **A live game with players?** This page is the code part. Do it inside the
  [go-live checklist](../guides/go-live-checklist.md): a copy of the game, a dev-branch soak, then a cut-over.

## 1. Take inventory

Find these in your code (`git grep` works in PowerShell and bash):

```sh
git grep -nE "PlayerAdded|PlayerRemoving|CharacterAdded" -- src
git grep -nE "RemoteEvent|RemoteFunction|OnServerEvent|OnClientEvent|InvokeServer|@rbxts/net|@flamework/networking" -- src
git grep -nE "CollectionService|GetInstanceAddedSignal|@flamework/components" -- src
git grep -nE "while \(true\)|task\.(spawn|delay|defer)|\bspawn\(|\bdelay\(|Heartbeat|RenderStepped" -- src
git grep -nE "_G\b|\bshared\." -- src
git grep -nE "DataStoreService|ProfileStore|ProfileService|MemoryStoreService|BindToClose" -- src
git grep -nE "@rbxts/react|@rbxts/roact|@rbxts/vide|PlayerGui|StarterGui|ScreenGui" -- src
```

Also list every `*.server.ts` / `*.client.ts`, the folders in `default.project.json`, and what the place contains that
isn't code (maps, StarterGui layouts, models, tools, scripts inside models).

## 2. Add the toolchain

Do these in order; the [agent playbook](../agents/AGENTS.md#step-3-add-the-typetorch-toolchain) has the exact file
contents for each.

1. **Bun** as the package manager (delete other lockfiles after `bun install`).
2. **`rokit.toml`**: `rojo = "rojo-rbx/rojo@7.7.0-rc.1"` and `lune = "lune-org/lune@0.10.5"`, then `rokit install`.
   Add darklua for the [production pack](../guides/deploy-and-rollback.md#production-pack) (CLI 0.17+):
   `rokit add seaofvoices/darklua`. Without it every `typetorch build`, `upload` and `deploy` warns that the payload isn't
   minified.
3. **`package.json`**: the template's dependencies (`@typetorch/framework`, `@typetorch/kernel`, `@rbxts/t`,
   `@rbxts/trove`), dev dependencies (`@typetorch/transformer`, `@typetorch/cli`, `@typetorch/dev-server`, roblox-ts 3,
   TypeScript 5.5.3, `@rbxts/types`, `@rbxts/compiler-types`), `overrides`, and its scripts `build`, `watch`, `studio`
   and `"typetorch": "typetorch"`. All `@typetorch/*` packages come from npm. The template's version pins are behind
   npm today (CLI 0.9.1, transformer 0.2.1, framework 0.5.0), so take the newest:

   ```sh
   bun add @typetorch/framework@latest @typetorch/kernel@latest
   bun add -d @typetorch/transformer@latest @typetorch/cli@latest @typetorch/dev-server@latest
   ```

   Leave out the template's `rbxts-transform-debug`: `@typetorch/transformer` 0.3+ has the debug macros itself
   ([Debug macros](#debug-macros) below). Copy `scripts/build-info.ts` from the template (`build` and `watch` run it)
   and change its import line to `@typetorch/transformer/macros`, then `bun install`.
4. **`tsconfig.json`**: `include` only `src`; `"typeRoots": ["node_modules/@rbxts", "node_modules/@typetorch"]`;
   `"types": ["types", "compiler-types"]`; `plugins`: only `{ "transform": "@typetorch/transformer" }` (transformer
   0.3+; with 0.2, `rbxts-transform-debug` came first).
5. Optional: **goblox**, a Go port of roblox-ts that compiles several times faster. `bun add -d goblox`, and
   `typetorch build` (CLI 0.16+) uses it from then on ([Compiler](../guides/deploy-and-rollback.md#compiler)). It runs
   only `@typetorch/transformer` and ignores every other tsconfig plugin. End the `build` script with `goblox` instead
   of `rbxtsc`; otherwise each build warns and runs goblox directly, without the script's other steps.
6. **`default.project.json`** becomes the **payload**: a Rojo `Model` with `Server`, `Shared`, `Client` and `include`
   (copy the template's; it maps `@rbxts` and only `@typetorch/framework`). Keep your old project as
   `legacy.project.json` until the migration is done.
7. **`studio.project.json`** from the template, for [testing in Studio](../guides/studio-testing.md).
8. **`.gitignore`**: `out/`, `include/`, `.typetorch/`, `src/shared/build.ts`, `.payload.gen.project.json`,
   `.tsconfig.typetorch.json`, `.env`, `.env.*`.
9. **`typetorch.json`**: see [fresh setup step 5](fresh-setup.md#5-typetorchjson). After you add or change
   `members`, `revoked` or `devBadgeId`, run `bun run typetorch access push`: servers (kernel 0.3.8+) see the lists only
   after that ([who gets the dev menu](fresh-setup.md#11-the-dev-menu-and-who-gets-it)).

You don't need `scripts/packages.ts` or the template's `packages` and `postinstall` scripts. They are only for
building with framework or kernel changes that aren't on npm yet; to use that, copy the script and both entries too
([fresh setup: unreleased changes](fresh-setup.md#unreleased-framework-or-kernel-changes-optional)).

**Check:** `bun run build` compiles. A Flamework game doesn't yet: every `@flamework/core` import fails with "You can
only use npm scopes that are listed in your typeRoots". That's expected; section 4 fixes it.

### Debug macros

`$print`, `$warn`, `$error`, `$assert` and `$dbg` add the source position (`[src/file.ts:12]`) in dev builds. Prod
builds compile them out: `$print`, `$warn` and `$dbg` to nothing (`$dbg(x)` to `x`), `$assert` and `$error` to the
plain call without the position. `$nameof`, `$file`, `$package`, `$git` and `$compileTime` always expand.

```ts
import { $print, $warn, $assert } from "@typetorch/transformer/macros";
```

- They come from `@typetorch/transformer` 0.3+. The transformer drops the import, so nothing reaches the Luau output.
- Every `typetorch build` sets `TYPETORCH_DEBUG_MACROS` (`1` for dev, `0` for prod) and `TYPETORCH_CHANNEL` in the
  compile environment. The plugin option `debugMacros: false` turns the debug macros off too.
- The CLI (0.12.2+) writes `src/shared/build.ts` with `import { $compileTime, $git } from "@typetorch/transformer/macros"`
  when the installed transformer has them, else from `rbxts-transform-debug`. The template's `scripts/build-info.ts`
  (what `bun run build` and `watch` run without the CLI) still writes the `rbxts-transform-debug` import: change that
  one line in your copy.
- Plain `print` and `warn` keep working, and reach prod builds as they are.

**A game already on `rbxts-transform-debug`** (the setup before transformer 0.3) moves in three steps:

1. Remove the `rbxts-transform-debug` plugin from `tsconfig.json`. The transformer also expands calls imported from
   `rbxts-transform-debug`, so the build still works.
2. Rewrite the imports: `"rbxts-transform-debug"` to `"@typetorch/transformer/macros"`, in `src/` and in
   `scripts/build-info.ts`.
3. `bun remove rbxts-transform-debug`. While it is installed, prod builds with rbxtsc add the CLI's own strip
   transformer (`.typetorch/strip-debug-macros.cjs`); without it the transformer strips its own macros.

Not carried over from `rbxts-transform-debug`: `$dbg`'s custom handler and `$keysof`.

### Coming from Flamework

TypeTorch doesn't use Flamework any more: its own `@typetorch/transformer` generates the guards and dependency ids, and
`Modding`, `Reflect` and `t` come from `@typetorch/framework`. For a Flamework game the migration is mostly a swap:

- `@Service`, `@Controller`, constructor injection, `OnInit`/`OnStart`/`OnTick`/`OnPhysics`/`OnRender` keep their names:
  change the imports to `@typetorch/framework`, and add `extends Module` and `super()` (section 4).
- `Modding`, `Reflect`, `t` from `@flamework/core` → the same from `@typetorch/framework`. Custom decorators use
  `@metadata typetorch:parameters injectable`.
- `Flamework.addPaths` / `ignite` → the boot modules (section 3). `@flamework/networking` → `createNetwork`
  (section 6: `predict` → `emit`, `invokeWithTimeout` takes seconds). `@flamework/components` → observers (rule 4).
- `Dependency<T>()` stays: import it from `@typetorch/framework`. It works from `onInit`/`onStart` on, not in a
  constructor, a field initializer or at the top level of a module (section 4). It is also the cycle breaker, with
  `Lazy<T>`.
- Remove `@flamework/*` and `rbxts-transformer-flamework` from `package.json`, `node_modules/@flamework` from
  `typeRoots` and the Rojo projects; delete `flamework.build`, `flamework.json` and `include/flamework`.
- Type ids changed format (`@typetorch/framework:decorators@Service`): anything saved under Flamework ids
  (`Flamework.id<T>()`) won't match.
- Then the swap-safety rules (section 5). That part is the real work.

**Let the CLI do the mechanical part.** Once the toolchain builds, `bun run typetorch migrate --from flamework`
(`--dry-run` first) makes the changes above, turns the ignite files into boot modules, keeps every
`@flamework/networking` call site through the framework's `createFlameworkCompat`, and writes
`typetorch-migrate-report.md` listing each swap-safety item with its file and line. Details and the full mapping:
[Coming from Flamework](../guides/from-flamework.md).

## 3. Entry points become boot modules

The payload holds **only ModuleScripts**: a Script or LocalScript fails `typetorch build`. The kernel calls two
modules instead.

Before:

```ts
// src/server/main.server.ts
import { Flamework } from "@flamework/core";
Flamework.addPaths("src/server/services");
Flamework.ignite();
```

After:

```ts
// src/server/boot.ts
import { startServer, type ServerKernel } from "@typetorch/framework";
import { BUILD } from "../shared/build";

export function boot(kernel: ServerKernel) {
	return startServer(kernel, { modules: [script.Parent!.FindFirstChild("services")!], build: BUILD });
}
```

```ts
// src/client/boot.ts
import { startClient, type ClientKernel } from "@typetorch/framework";
import { BUILD } from "../shared/build";

export function boot(kernel: ClientKernel) {
	return startClient(kernel, { modules: [script.Parent!.FindFirstChild("controllers")!], build: BUILD });
}
```

- `modules` lists folders. Every ModuleScript under them is required, so their top-level code must have no side
  effects (helpers are fine).
- `src/shared/build.ts` is generated before every compile (git identity of the build). Don't edit or commit it.
- Delete the old `*.server.ts` / `*.client.ts` once their work moved into modules.

## 4. Services and controllers become modules

| Old | TypeTorch |
|---|---|
| Flamework `@Service()` / `@Controller()` | `@Service()` / `@Controller()` from `@typetorch/framework`, class `extends Module` |
| Flamework `OnInit`, `OnStart`, `OnTick`, `OnPhysics`, `OnRender` | the same names from `@typetorch/framework` |
| Flamework constructor injection | constructor injection (call `super()`) |
| Flamework `Dependency<T>()` | `Dependency<T>()` from `@typetorch/framework`, from `onInit`/`onStart` on (below) |
| Flamework `@Component` | a module using `observeElement` or `@rbxts/observers` (rule 4) |
| Knit `CreateService({ Name, Client, KnitInit, KnitStart })` | `@Service()` class; `KnitInit` → `onInit`, `KnitStart` → `onStart`, `Client` → network leaves |
| Knit `Knit.GetService("X")` | constructor injection, or `Dependency<X>()` in a method |
| singleton module with top-level state | a `@Service()` / `@Controller()` class |
| shutdown cleanup | `onStop` and the module trove |

Lifecycle:

- `onInit`: in dependency order, one at a time; may yield briefly. A swap gives the generation about 20 s to become
  ready, but a new server's first boot only about 6 s (kernel 0.3.2 starts a playable build within 15 s of a server
  starting, whatever fails). Keep `onInit` short; slow loading belongs in `onStart`.
- `onStart`: spawned per module after every `onInit`; runs inside the module's trove.
- `onStop`: reverse order, before the trove is cleaned. The kernel gives a stopping generation 5 s.
- `onTick` (Heartbeat), `onPhysics` (PreSimulation), `onRender` (client RenderStepped): connected through the trove.
- `onPlayerAdded(player, playerTrove)`: every player, including the ones already in the server when the generation
  starts.

### Flamework

Before:

```ts
import { OnStart, Service } from "@flamework/core";
import { ScoreService } from "./score";

@Service()
export class CoinService implements OnStart {
	constructor(private readonly score: ScoreService) {}

	onStart() {
		// ...
	}
}
```

After:

```ts
import { Module, Service, type OnStart } from "@typetorch/framework";
import { ScoreService } from "./score.service";

@Service()
export class CoinService extends Module implements OnStart {
	constructor(private readonly score: ScoreService) {
		super();
	}

	onStart() {
		// ...
	}
}
```

Don't do work in the constructor: `this.trove` and `this.ctx` are attached right after it.

### Modules outside the constructor: `Dependency<T>()`

Plain classes a module builds (UI helpers), command handlers and methods reach other modules with `Dependency<T>()`
(or `TypeTorch.module<T>()`; `TypeTorch.tryModule<T>()` returns `undefined` instead of throwing):

```ts
import { Dependency } from "@typetorch/framework";
import type { CharacterController } from "../controllers/character.controller"; // `import type`: no require cycle

export class SidebarHelper {
	open() {
		Dependency<CharacterController>().freeze();
	}
}
```

- It works once every module is constructed: from `onInit` on. In a constructor, a field initializer or at the top
  level of a module it throws "ShopService isn't constructed yet: ...". Move such calls into a method, or into `onInit`.
- Only this realm's modules: a `@Service` on the server, a `@Controller` on the client.
- It returns the running generation's module, so after a swap it returns the new one.

### Dependency cycles: `Lazy<T>`

Two modules that need each other (A injects B, B injects A) are a startup error ("dependency cycle: A -> B -> A"). Take
one side lazily; it resolves on first use, and the start order ignores it:

```ts
import { Lazy, Module, Service } from "@typetorch/framework";
import type { TeamService } from "./team.service";

@Service()
export class ItemService extends Module {
	private readonly team = Lazy<TeamService>(); // a field works with every transformer

	// or a constructor parameter (needs @typetorch/transformer 0.2.1+):
	// constructor(private readonly team: Lazy<TeamService>) { super(); }

	give(player: Player) {
		if (this.team.get().isGuard(player)) return; // from onInit on; in a constructor it throws
	}
}
```

`Dependency<T>()` inside a method breaks a cycle too, the Flamework way.

### Knit

Before (typical shape):

```ts
import { KnitServer as Knit } from "@rbxts/knit";

const PointsService = Knit.CreateService({
	Name: "PointsService",
	Client: {
		GetPoints(player: Player) {
			return PointsService.getPoints(player);
		},
	},
	points: new Map<Player, number>(),
	getPoints(player: Player) {
		return this.points.get(player) ?? 0;
	},
	KnitStart() {
		// ...
	},
});
```

After:

```ts
import { Module, Service, type OnInit, type OnStart } from "@typetorch/framework";
import { network } from "../../shared/net";

@Service()
export class PointsService extends Module implements OnInit, OnStart {
	private points = new Map<number, number>();

	onInit() {
		this.points = this.ctx.persist("points.v1", () => new Map<number, number>());
		this.trove.add(network.server.points.get.handle((player) => [this.getPoints(player)]));
	}

	onStart() {
		// was KnitStart
	}

	getPoints(player: Player) {
		return this.points.get(player.UserId) ?? 0;
	}
}
```

with `points: { get(): ProperReturns<number> }` in `ClientToServer` (see [Networking](#6-networking)).

### Plain singleton modules

Before:

```ts
// src/server/shop.ts
const prices = new Map([["sword", 100]]);
const owned = new Map<Player, string[]>();
Players.PlayerAdded.Connect((player) => owned.set(player, []));
export function buy(player: Player, item: string) {
	/* ... */
}
```

After:

```ts
// src/server/services/shop.service.ts
const PRICES = new Map([["sword", 100]]); // constants may stay at the top level

@Service()
export class ShopService extends Module implements OnInit, OnPlayerAdded {
	private owned = new Map<number, string[]>();

	onInit() {
		this.owned = this.ctx.persist("shop.owned.v1", () => new Map<number, string[]>());
	}

	onPlayerAdded(player: Player) {
		if (!this.owned.has(player.UserId)) this.owned.set(player.UserId, []);
	}

	buy(player: Player, item: string) {
		/* ... */
	}
}
```

Other modules get it by constructor injection: `constructor(private readonly shop: ShopService) { super(); }`.

## 5. The swap-safety rules

Every rule has the same reason: the code is stopped and started again in the same server, many times.

### Rule 1: everything goes in the module's trove

Before:

```ts
RunService.Heartbeat.Connect((dt) => this.tick(dt));
const folder = new Instance("Folder");
folder.Parent = Workspace;
```

After:

```ts
this.trove.connect(RunService.Heartbeat, (dt) => this.tick(dt)); // or implement OnTick
const folder = this.trove.add(new Instance("Folder"));
folder.Parent = Workspace;
```

Connections, Instances you create, threads, and the disconnect functions TypeTorch returns
(`this.trove.add(network.server.x.y.on(...))`, `this.trove.add(TypeTorch.onSwapOut(...))`) all go in the trove. The
one exception is the world players stand on or look at across a swap (the map, the floor, NPCs): those are handed to
the next generation instead ([Invisible swaps](#invisible-swaps-the-hard-parts) (b)).

**Cleanups must not touch a trove.** Never call `trove.remove`, `add` or `extend` from inside a cleanup function:
Trove throws "Cannot call trove.remove() while cleaning". The natural line to write is the broken one:

```ts
this.trove.add(() => this.trove.remove(this.flight)); // throws when the generation stops
```

A child trove from `this.trove.extend()` is cleaned by its parent anyway, so the line isn't needed. Call
`trove.remove(child)` only from normal code (a new character, a round that ends), as in rule 4.

- **Framework 0.5.2+:** a generation stop cleans each module's trove object by object, each cleanup in its own pcall.
  A cleanup that throws warns `<Module> cleanup threw: ...` and the rest still runs; the network stop, the unbind and
  the generation's root trove are each guarded too.
- **Older frameworks:** one throwing cleanup aborts the whole stop. Later modules' troves, the network stop and the
  dev menu's cleanup never run. The old dev menu stays on screen, dead, over the new one; the dead generation stays in
  memory (several MB per swap); Instances it made keep acting (a `LinearVelocity` that pins the player). Until you
  upgrade, fix every such cleanup, and see [Troubleshooting](../guides/troubleshooting.md#live-servers) for a sweeper.

### Rule 2: no module-level state; persist only plain data

Every generation requires fresh copies of every module, so module-level variables start over on each swap, and
module-level code runs outside any trove.

Before:

```ts
const cooldowns = new Map<Player, number>(); // lost on every deploy
```

After, when starting over on a swap is invisible to players (a cache that refills itself):

```ts
private pathCache = new Map<string, Vector3[]>(); // on the instance
```

After, when it must survive a deploy:

```ts
private cooldowns = new Map<number, number>();

onInit() {
	this.cooldowns = this.ctx.persist("cooldowns.v1", () => new Map<number, number>());
}
```

`persist` keeps the same table for the server's whole life. Store plain data: tables, arrays, Maps and Sets of
strings, numbers, booleans and Players. Never store functions, class instances, Promises, threads, connections, charm
atoms or Instances the generation created: they keep the old code alive or get destroyed by its trove. Change the key
(`"cooldowns.v2"`) when the shape changes. Since framework 0.7.6 the compiler rejects functions, class instances,
Promises, threads and connections in `persist` and `playerState`, naming the field. (Handles from a library that
lives outside the payload are the one exception: they go in `persistUnchecked`, framework 0.7.7+; see
[Player data](../guides/player-data.md) and [Runtime API](../guides/runtime-api.md#state-that-survives-swaps).)

`this.ctx` and `this.trove` are attached right after the constructor, so `this.ctx.persist`, `this.ctx.playerState`
and `Dependency<T>()` fail in a field initializer (`private state = this.ctx.persist(...)`) or a constructor. Declare
the field, then assign it in `onInit` (or `onStart`), as above.

Per-player maps (cooldowns, states, sessions) use `playerState`: persisted, keyed by UserId, and a player's entry is
removed when they really leave (never on a swap), so nothing leaks:

```ts
private cooldowns!: PlayerState<{ lastUse: number }>; // import type { PlayerState } from "@typetorch/framework"

onInit() {
	this.cooldowns = this.ctx.playerState("cooldowns.v1", () => ({ lastUse: 0 }));
}

use(player: Player) {
	this.cooldowns.get(player).lastUse = os.clock(); // also set, has, delete
}
```

### Rule 3: players through `onPlayerAdded` or `observePlayers`

Before:

```ts
Players.PlayerAdded.Connect((player) => this.setup(player));
```

After:

```ts
onPlayerAdded(player: Player, playerTrove: Trove) {
	this.setup(player, playerTrove); // playerTrove is cleaned when the player leaves or the generation stops
}
```

or, anywhere: `observePlayers(this.trove, (player, playerTrove) => ...)`.

- `Players.PlayerAdded` doesn't fire again for players already in the server, so a new generation would miss them.
  These replay them.
- **Join handlers must be idempotent**, because they run again for everyone on every deploy. Guard one-time effects
  (join rewards, welcome popups, analytics "joined" events) with a persisted set:

  ```ts
  onPlayerAdded(player: Player) {
  	if (this.welcomed.has(player.UserId)) return; // this.welcomed = this.ctx.persist("welcomed.v1", () => new Set<number>())
  	this.welcomed.add(player.UserId);
  	this.giveJoinReward(player);
  }
  ```

- For work on a real leave only (not on a swap), connect `Players.PlayerRemoving` through the trove:
  `this.trove.connect(Players.PlayerRemoving, (player) => ...)`. Per-player state in `playerState` is removed on a
  real leave by itself (rule 2).

### Rule 4: tags and characters through observers

Before:

```ts
CollectionService.GetInstanceAddedSignal("Lava").Connect((part) => setupLava(part));
player.CharacterAdded.Connect((character) => setupCharacter(character));
```

After, with the framework's `observeElement` (tag + `isRealFrame` + one trove per instance; it skips copies under
ReplicatedStorage and StarterGui):

```ts
observeElement<BasePart>(this.trove, "Lava", (part, partTrove) => {
	partTrove.connect(part.Touched, (hit) => this.burn(hit));
});
```

Characters, with [`@rbxts/observers`](https://www.npmjs.com/package/@rbxts/observers) (each observer returns a stop
function for the trove):

```ts
import Observers from "@rbxts/observers";

this.trove.add(
	Observers.observeCharacter((player, character) => {
		const humanoid = character.WaitForChild("Humanoid") as Humanoid;
		humanoid.WalkSpeed = 20;
		return () => print(`${player.Name}'s character is gone`);
	}),
);
```

Characters without extra packages:

```ts
onPlayerAdded(player: Player, playerTrove: Trove) {
	let characterTrove: Trove | undefined;
	const onCharacter = (character: Model) => {
		if (characterTrove) playerTrove.remove(characterTrove);
		const trove = playerTrove.extend();
		characterTrove = trove;
		const humanoid = character.WaitForChild("Humanoid") as Humanoid;
		trove.connect(humanoid.Died, () => print(`${player.Name} died`));
	};
	if (player.Character) task.spawn(onCharacter, player.Character);
	playerTrove.connect(player.CharacterAdded, onCharacter);
}
```

### Rule 5: no global connections or loops outside troves

Before:

```ts
task.spawn(() => {
	while (true) {
		task.wait(30);
		this.announce();
	}
});
```

After: a loop directly in `onStart` is fine (it runs inside the module's trove):

```ts
onStart() {
	while (true) {
		task.wait(30);
		this.announce();
	}
}
```

Anywhere else: `this.trove.add(task.spawn(() => { ... }))`, or `this.ctx.spawn(() => { ... })` (framework 0.7.6+),
which ends with the module the same way.

### Rule 6: no `_G` or `shared`

Before:

```ts
_G.coinsCollected += 1;
```

After: share through constructor injection (call a method on the other module), or keep the value in `persist`:

```ts
private stats = { collected: 0 };

onInit() {
	this.stats = this.ctx.persist("coins.stats.v1", () => ({ collected: 0 }));
}
```

### Rule 7: `task.spawn`, `task.delay`, `task.defer` only through troves

Before:

```ts
task.delay(5, () => this.respawnCoin(id));
```

After:

```ts
this.trove.add(task.delay(5, () => this.respawnCoin(id)));
// or, framework 0.7.6+: this.ctx.delay(5, () => this.respawnCoin(id));
```

Replace the deprecated `spawn`, `delay` and `wait` with `task.*` while you are there.

### Rule 8: shutdown

On kernel 0.3.2+, a server shutdown runs every module's `onStop` (the kernel's own `BindToClose` calls the running
generation, for at most 20 s). Keep `onStop` short. `TypeTorch.onSwapOut` runs before a swap, never on shutdown.

On a swap the order is: every `onSwapOut` listener (every module still runs, no trove has been cleaned), then each
module's `onStop` and trove in reverse start order, then the network and the dev menu. So `onSwapOut` is the place for
last-resort work that must happen even if a later cleanup throws: saving into `persist`, flushing, tagging Instances
the next generation should find.

**Don't rely on `onStop` for saves.** A server that shuts down in the middle of a swap (the old build stopped, the new
one not running yet) has no running generation, so no `onStop` runs at all. Player data goes through a library in the
place that saves on close by itself ([Player data](../guides/player-data.md#shutdown)), or is written as it changes.
Use `onStop` for short extras.

On older kernels, `game.BindToClose` can't be unbound, so bind it at most once per server (guard it with a persisted
flag).

### Rule 9: packages and libraries follow the same rules

It doesn't matter who wrote the code: a package from npm or a vendored library that runs inside a generation is
stopped and loaded again on every swap, like your own modules. The same two rules apply to it:

- what must survive a swap goes in `persist`;
- everything it creates (Instances, ScreenGuis, RenderStep bindings, connections, loops) is destroyed through a trove
  when the generation stops.

Examples:

- **TopbarPlus:** destroy your icons in the trove: `const icon = new Icon(); this.trove.add(() => icon.destroy());`.
- **CameraShaker:** it binds a fixed RenderStep name, so stop it on stop: `this.trove.add(() => shaker.Stop());`
  (or `this.trove.add(() => RunService.UnbindFromRenderStep("CameraShaker"))`).
- **A library with its own registry** (zones, hitboxes): destroy what you registered through the trove, and keep only
  what must outlive the swap (plain data such as ids or settings) in `persist`, then hand it back in `onInit`.

**Libraries with module-level setup.** Every generation requires a fresh copy of every module in the payload,
libraries included. Whatever a library sets up when it is required, and never tears down, is kept for the server's (or
client's) whole life, once per swap: Vide's own `Heartbeat` stepper, TopbarPlus's overflow and gamepad connections and
its container ScreenGuis (about 3 MB per swap), a Promise library's pending chains. Look for top-level `Connect`,
`Instance.new`, `task.spawn` and `RunService` calls in each package you use. Two fixes work:

- **Drive it from the generation.** If the library lets you step it yourself, do that from the trove instead of letting
  it connect its own: `this.trove.connect(RunService.Heartbeat, (dt) => vide.step(dt))`.
- **Load it once, outside the payload.** Keep one copy for the server's life: a place script requires it from
  `ReplicatedStorage.lib` (like the [player data library](../guides/player-data.md)), or the first generation clones the
  bundled module there (outside the generation's folder, so it outlives the generation) and later generations require
  that copy. Its state then survives swaps too, so each generation still removes what it registered through its trove.

### Invisible swaps: the hard parts

The rules above make every module safe to stop. That's necessary, not enough: **the bar is that players don't notice
the swap.** A game that passes every rule but restarts its round, respawns players in the lobby, replays its intro or
loses a pending purchase on a swap isn't migrated yet, and no check (`typetorch build`, the checklist, the cloud test)
catches that for you. These six patterns are where a real game's migration work is. Before writing them, list per realm
what a player would see change if a swap hit right now: module state, loops that yield, Instances the code built, money
in flight, what the client needs on its first frame. That list is the plan.

What a swap does, by design:

- **Server:** every `onSwapOut`, then each module's `onStop` and trove, then the new generation starts. The old
  generation's own threads end at its hard stop.
- **Client:** the kernel stops the old client generation, then starts the new one. For that moment no game code runs on
  the client, and the old trove has already destroyed what it built. This is intended; the game covers the gap.
- `TypeTorch.startInfo.kind` is `"swap"` in a generation that replaced another in the same server or client, and
  `"boot"` in a new server's first generation and a player's first client generation.

**(a) Loops that yield.** A round loop (`lobby → play → end`, `task.wait` between phases) dies at the swap, and the next
generation starts it from the top. Make it resumable: persist a cursor with absolute end times
(`Workspace.GetServerTimeNow()`), split each phase into *enter* (its one-time effects) and *wait*, and let a
generation that finds a running phase skip straight to the wait.

```ts
type Phase = "lobby" | "play" | "end";
const NEXT: Record<Phase, Phase> = { lobby: "play", play: "end", end: "lobby" };
const LENGTH: Record<Phase, number> = { lobby: 20, play: 180, end: 10 };

private round!: { phase: Phase; endsAt: number };

onInit() {
	this.round = this.ctx.persist("round.v1", () => ({ phase: "lobby" as Phase, endsAt: 0 }));
}

onStart() {
	this.ctx.spawn(() => {
		for (;;) {
			if (this.round.endsAt === 0) {
				this.enter(this.round.phase); // spawns, announcements, items: once per phase, no yields
				this.round.endsAt = Workspace.GetServerTimeNow() + LENGTH[this.round.phase];
			}
			while (Workspace.GetServerTimeNow() < this.round.endsAt) task.wait(0.25);
			this.round.phase = NEXT[this.round.phase];
			this.round.endsAt = 0;
		}
	});
}
```

Write the cursor as it changes, not in `onSwapOut`. Choose a policy for the second or two the swap takes and write it
down: the gap counts as play time (as above), or `onSwapOut` stamps the time and the next generation adds the gap to
`endsAt`. Per-actor timers (a stun, a respawn, a creature's next move) work the same way: absolute times in
`persist` or `playerState`, or in attributes on Instances that survive.

**(b) World Instances the server built.** The map, the maze, NPCs, the floor players stand on: in the trove they are
destroyed before the next generation starts, so players fall and the world blinks. Hand them over instead:

1. **Keep:** on a real swap (`onSwapOut` with `info.next` set), leave them standing instead of destroying them with
   the trove. Any other stop (shutdown, a failed start) destroys them as usual.
2. **Stamp:** an attribute that says what they belong to (`folder.SetAttribute("Round", roundId)`), with `roundId` in
   `persist`. Find them again by the stamp rather than keeping the Instances in `persist`.
3. **Adopt:** the next generation finds the stamped Instances that match its cursor, takes them over (its own
   Touched, prompt and `Died` handlers, in its trove), and rebuilds its objects around them without resetting them:
   no attribute defaults written over live state, no `LoadCharacter` for a character that is alive.
4. **Sweep:** after adopting, destroy every stamped Instance nobody adopted (another round, a failed start). A
   generation that starts with no cursor sweeps them all.

Characters already survive swaps, and so do attributes on any Instance that survives; a character that is missing or
dead at resume died in the gap, so handle it as a death. Cleanups that restore something at stop (a part's
transparency, a model snapped back home) must skip that on a swap, or the player sees it during the gap. **Rollback
safety:** a build that doesn't know the stamps leaves the world standing and builds a second one. Ship the handover in
the first build you deploy and in the backup build, so every build a server can roll back to sweeps.

**Clean fallback.** Every resume needs a way out for state it can't use: no cursor, a `persist` key you bumped to `.v2`,
an Instance that should be there and isn't, a restore that throws. Wrap the resume in `pcall`, destroy what it adopted,
refund anything the interrupted step had taken (a consumed item, a paid entry), and start the phase cleanly, adopting
characters rather than respawning them. Never let `onStart` throw on a swap: the kernel rolls back, and the failing
generation's trove destroys what it adopted. The fallback is the rare path, not the design.

**(c) The client gap.** The gap between the two client generations is by design, so the new generation must pick up
without the player seeing a restart:

- On `TypeTorch.startInfo.kind === "swap"`, skip the boot: no blackout, intro, loading screen, menu fade or welcome.
  Go straight to the current state.
- Keep or quickly redraw what must not blink: draw the first frame from persisted plain data (client `persist` lasts the
  client's session), or hand client-built Instances over like (b): kept on a swap, released by the new generation once
  its own have drawn, with a timed backstop so a resume that fails halfway can't leave them forever. Server-owned
  things (Lighting, Workspace) aren't touched by a client swap.
- Keep the gap short: on the resume path, no yield before the first frame (skip preloads and `WaitForChild` on what
  exists). Even kept visuals freeze while no code runs, so anything code animates (a camera, a shader-like effect,
  other players' outlines) stalls for the length of the gap.
- Resume one-shot shows (a countdown, a reveal, a cutscene) from server time, `{ startedAt, endsAt }`: see
  [Animations, cutscenes and minigames](#animations-cutscenes-and-minigames-across-swaps). Restore the camera, the open
  menu and the input mode from persisted state before the first frame.
- The kernel's `ready` fires when `boot()` returns, not when the game has drawn. Signal your own "first frame" if
  something waits for it.

**(d) Ready handshakes.** A client that sends "ready" from `onStart` sends it again after every client swap. A server
that answers "ready" by spawning the character, teleporting to the lobby or handing out starter items respawns the
player on every swap. Answer it idempotently: a player already in play gets the current state resent, nothing else.
Also, the server's new generation starts before clients switch, and a message that reaches the client before a listener
for it exists is dropped (the client says hello before its modules load). Attach `.on` listeners in `onInit` or before
the first yield, and let the client ask for the state it needs when it's ready instead of counting on a push at swap
time.

**(e) Money and per-player state.** Everything a player could lose: game-pass ownership caches, multipliers, pending
purchase orders, trade offers, unclaimed rewards. It goes in `playerState` or `persist`, written when it changes, never
only in `onSwapOut` or `onStop`. A purchase prompt open during a swap finishes in the new generation, so the order it
answers must be there. Receipts follow [Player data](../guides/player-data.md): recorded in the profile before
`PurchaseGranted`.

**(f) Network handlers outlive the hard stop.** The kernel runs each incoming message's handler on its own thread, not
the generation's, so a `.on` listener parked at a yield (a DataStore call, `UserOwnsGamePassAsync`, `task.wait`) isn't
ended by the hard stop: it resumes in the old code after its troves are cleaned. Check after every yield:

```ts
this.trove.add(
	network.server.shop.buy.on((player, itemId) => {
		const owns = MarketplaceService.UserOwnsGamePassAsync(player.UserId, VIP_PASS); // yields
		if (!TypeTorch.running) return; // this generation stopped meanwhile
		this.grant(player, itemId, owns);
	}),
);
```

**Test it like a player.** On a dev branch, swap (the dev menu's Reload, or a deploy) at the worst moments: mid-round,
in a cutscene, with a purchase prompt open, in the first seconds after joining, while dead. Nothing you can see may
change: the same round with the same time left, the same place, the same screen, the same money.

## 6. Networking

Replace every RemoteEvent and RemoteFunction with one typed network. The kernel owns the only two remotes; a generation
must never create remotes.

Before:

```ts
// server
const remote = new Instance("RemoteEvent");
remote.Name = "CollectCoin";
remote.Parent = ReplicatedStorage;
remote.OnServerEvent.Connect((player, coinId) => {
	if (!typeIs(coinId, "string")) return;
	const total = this.score.add(player, 1);
	remote.FireClient(player, total);
});

// client
const remote = ReplicatedStorage.WaitForChild("CollectCoin") as RemoteEvent;
remote.FireServer("coin-1");
remote.OnClientEvent.Connect((total: number) => print(total));
```

After:

```ts
// src/shared/net.ts
import { createNetwork, type ProperReturns } from "@typetorch/framework";

interface ClientToServer {
	coins: {
		collect(coinId: string): void;
		balance(): ProperReturns<number>;
	};
}
interface ServerToClient {
	coins: { changed(total: number): void };
}

export const network = createNetwork<ClientToServer, ServerToClient>();
```

```ts
// server: in onStart
this.trove.add(
	network.server.coins.collect.on((player, coinId) => {
		const total = this.score.add(player, 1);
		network.server.coins.changed.fire(player, total);
	}),
);
this.trove.add(network.server.coins.balance.handle((player) => [this.score.get(player)]));
```

```ts
// client: in onStart
network.client.coins.collect.fire("coin-1");
this.trove.add(network.client.coins.changed.on((total) => print(total)));
this.trove.addPromise(
	network.client.coins.balance.invoke().then(([value]) => {
		if (typeIs(value, "number")) print(value);
	}),
);
```

- The guards (`coinId` is a string) are generated from the types; the server also applies rate and shape limits and
  kicks clients that flood it. Keep your own game checks (distance, ownership, cooldowns).
- RemoteFunctions become request leaves: `handle` on the server returns `[value]` or `[false, "reason"]`, `invoke` on
  the client returns a Promise (15 s timeout; `invokeWithTimeout(seconds, ...args)` or a leaf's `timeout` in
  `setNetworkLimits` changes it).
- `@rbxts/net`, `@flamework/networking`, Zap, Blink and ByteNet don't work inside a payload: convert them. From
  Flamework: `connect` → `on` (in the trove), `setCallback` → `handle`, `broadcast` → `fireAll`, `except` →
  `fireExcept`, `predict` → `emit` (runs the client's own `on` handlers, no traffic), `invokeWithTimeout(seconds, ...)`
  keeps its name (seconds, 0.5 to 120).
- Remove RemoteEvents defined in the Rojo project or the place.
- More: [Networking](../guides/networking.md).

## 7. UI

TypeTorch's UI workflow is observers + trove + charm atoms + `isRealFrame`. Two kinds of UI:

- **Built in code:** create it in a controller and put the ScreenGui in the trove, so a swap removes it and the new
  code builds it again.
- **Built in Studio:** layouts stay in the place (StarterGui), or become [hot assets](../guides/hot-assets.md).
  Tag what code touches (`Element:<Area>.<Name>`) and drive it with `observeElement`; `isRealFrame` skips the StarterGui
  templates. The payload can't carry ScreenGuis.

Before:

```ts
const button = Players.LocalPlayer.WaitForChild("PlayerGui").WaitForChild("Hud").WaitForChild("ShopButton") as TextButton;
button.Activated.Connect(() => (shopOpen = !shopOpen));
```

After:

```ts
import { atom, subscribe } from "@rbxts/charm";

private readonly ui = atom<{ open?: "shop" }>({});

onStart() {
	// The open panel survives swaps as plain data; the atom itself is per generation.
	const saved = this.ctx.persist("ui.v1", () => ({ open: undefined as "shop" | undefined }));
	this.ui({ open: saved.open });
	this.trove.add(subscribe(this.ui, (state) => (saved.open = state.open)));

	observeElement<GuiButton>(this.trove, "Element:HUD.ShopButton", (button, buttonTrove) => {
		buttonTrove.connect(button.Activated, () => this.ui({ open: this.ui().open === "shop" ? undefined : "shop" }));
	});
}
```

- Atoms synced from the server (charm-sync): [State with charm](../guides/state.md).
- Pop in and out with `popIn` / `popOut` / `bump` (a UIScale; never tween `Size`). One `PopupQueue` for modals.
- React, Roact or Vide: mount the root in a controller and unmount it through the trove
  (`this.trove.add(() => root.unmount())`).

### Animations, cutscenes and minigames across swaps

A client swap ends everything the old generation was playing. Players notice when something stops halfway, so resume
it from plain data instead of restarting it (or telling the player to start again).

- **Looped animations** die with the generation unless the next one plays them again; one-shot tracks are fine. Persist
  `{ id, animationId, startedAt }` for each looped track and replay it in the next generation under the same `id`, so a
  later "stop" message for that id still ends it.
- **State-driven effects** need no event at all: a tool's idle animation follows "this tool is a child of the character"
  plus a synced atom ([State with charm](../guides/state.md#patterns-that-survive-swaps)).
- **Cutscenes** are a track plus a camera. Persist `{ startedAt, endsAt }`, and on start resume with
  `track.TimePosition = elapsed` (skip it when `endsAt` has passed). Put the camera back on the persisted shot before
  the first frame, so nothing jumps.

  ```ts
  onStart() {
  	const cutscene = this.ctx.persist("cutscene.v1", () => ({ startedAt: 0, endsAt: 0 }));
  	const now = Workspace.GetServerTimeNow();
  	if (now < cutscene.endsAt) this.play(now - cutscene.startedAt); // sets track.TimePosition, then plays
  }
  ```

- **Minigames:** a Tween can't be resumed at a phase. Persist the inputs so far (hits, answers, the current step) and
  start the remaining part again.

## 8. Player data

Saving is game code; you pick the library. On TypeTorch the library must outlive the generations, so it lives in the
place, its session handles live in `persistUnchecked` (`persist` on frameworks before 0.7.6), sessions load on join and are released on a real leave. Read
[Player data](../guides/player-data.md) before you migrate any data code, and test it on a dev branch first.

- Don't change store names, keys or the data format in the same step.
- Library calls that write (load, save, release) run as jobs of the place's `DataHost` script, so a deploy can't cut
  one off ([why](../guides/player-data.md#the-swap-safe-pattern)). ProfileService has its own example
  ([ProfileService](../guides/player-data.md#example-profileservice)).
- The data code must not wait for place scripts in the cloud test ([why](../guides/player-data.md#the-cloud-test)).
- Developer products: record the PurchaseId in the player's profile with the grant, and return `PurchaseGranted`
  only after a save holds it ([Developer products](../guides/player-data.md#developer-products)). `persist` alone
  grants twice when Roblox retries on another server.

### Analytics (optional)

TypeTorch has its own analytics engine: joins, sessions, devices, tech health, zones and new players' first sessions are
logged for you, and your code adds funnels, purchases, currency and custom events
([Analytics](../guides/analytics.md)). Nothing runs until you create an `AnalyticsEngine`, so create it in the
`onInit` of a module with a low `loadOrder` (server and client), not from a helper that first runs on some game event:
an idle server would send nothing. An analytics SDK you already use can stay; if it logs "joined" from a join handler,
guard it like any one-time effect (rule 3).

## 9. Install the kernel in your place

The place keeps your Studio content and gains the kernel. **Never run `kernel deploy --replace-place` on it:** that
publishes the whole place from the kernel's place file and wipes your maps and Studio UI.

First do [fresh setup](fresh-setup.md) steps 4, 6 and 7 (settings, API key, signing keys). The kernel waits idle
until your first deploy, so your old scripts keep running meanwhile. Remove the old game scripts that the payload
replaces (keep the ones listed below) in Studio and publish just before the first deploy.

**With the CLI (patches only the kernel):** when the place allows saving through the API, nothing is downloaded: the CLI
patches the live place in a Luau Execution task. The place needs **Allow place to be updated using Save Place API** on
(Creator Hub > Creations > the experience > Places > the place > Permissions; off by default for places made in Studio) and no
Team Create session open.

1. Patch without publishing: `bun run typetorch kernel deploy --dry-run --install`. It adds the kernel folders (with your
   trust roots `KeyAssetId`, `FallbackPublicKey` and `BootstrapHeads`) and the kernel's settings (`HttpService.HttpEnabled`),
   checks that everything else is unchanged, and writes a report to `.typetorch/place-patches/`. Read the summary. It leaves
   `ServerScriptService.LoadStringEnabled` as your place has it (`--loadstring` turns it on, for a test place only).
2. Publish it: the same command without `--dry-run`. It asks y/N and refuses if someone published meanwhile. Undo:
   `bun run typetorch kernel restore --version <the version before>`.
3. Move players to the new version (restart servers from Creator Hub, or the dev menu's **Migrate** on servers that still
   run the old kernel).

If the place doesn't allow saving through the API (a Studio-made place with that setting off), use a copy: in Studio,
**File > Download a Copy** of the live place as a binary `.rbxl` file, and note its place version. Then
`bun run typetorch kernel deploy --dry-run --install --place-file <file> --base <version>`; the same command without
`--dry-run` publishes after a y/N, and `bun run typetorch kernel restore <file>` undoes it. The CLI can't download the copy
itself (`legacy-asset:manage` can't be given to API keys).

Later kernel updates work the same way, without `--install` ([Kernel updates](../guides/deploy-and-rollback.md#kernel-updates)).
An agent can run them for you, with your OK before the publish.

**Or by hand in Studio:**

1. `bun run typetorch kernel deploy --dry-run` builds the kernel place with your trust roots stamped (it publishes
   nothing) into `.typetorch/place.rbxl`.
2. Open it in Studio. Copy these three folders into your place, at the same spots:
   `ServerScriptService.TypeTorchKernel` (it carries the `KeyAssetId`, `FallbackPublicKey` and `BootstrapHeads`
   attributes), `ReplicatedStorage.TypeTorchKernelShared` and `ReplicatedFirst.TypeTorchKernelClient`.
3. Leave ServerScriptService's **LoadStringEnabled** off. Turn it on only in a place where you want remote-claude's
   `run_luau` (a test place, never the live game): `loadstring` place-wide widens any future bug to running code.
4. **File > Publish to Roblox**, then move players to the new version.

`bun run typetorch doctor` reports what the kernel does with `LoadStringEnabled` (`loadstring`).

**Check:** the F9 server log shows `[TypeTorch] kernel <version> (API 1) on a public server, branch prod, signed
deploys only (keys: key asset)`.

### What stays in the place

- the kernel (the three folders above);
- maps, terrain, lighting and settings;
- StarterGui layouts and other Studio content (or [hot assets](../guides/hot-assets.md) for models and UI templates);
- StarterPlayer and StarterCharacter scripts (Animate, custom cameras);
- third-party Luau systems that can't be roblox-ts modules (admin panels, analytics SDKs);
- the player data library and its small host script ([Player data](../guides/player-data.md)).

These change only with a place publish and a server restart. Prefer moving behavior out of scripts inside models into a
service that uses tags.

### Assets and builders

- Hard-coded asset ids keep working when the assets belong to (or are shared with) the experience owner.
- **Hot assets (built):** builders mark models and UI templates in the place with the `TypeTorchAsset` attribute,
  `typetorch assets sync` (or the Studio plugin's Hot assets card, without a place publish) uploads them, and running
  servers pick up new versions with no restart. `typetorch assets types` writes the keys as a typed map
  (`src/shared/assets.gen.ts`). Code that clones
  templates switches to `hotAsset(key, template)`. See [Hot assets](../guides/hot-assets.md#migrating-existing-templates).
- **Builders** keep working in the place and publish from Studio: kernel deploys patch only the kernel, so they never
  touch builders' content. Maps need a place publish and new servers (Manage > Servers > Migrate moves players to the
  new version). A separate Build experience with pinned content packs is **planned**.
- The typed asset map from files (Asphalt) is **planned**.

## The cloud test runs your game code

> **Read this before your first prod deploy.** Every prod deploy and promote first boots your build in a headless
> Luau Execution task on your live place ([the cloud test](../guides/deploy-and-rollback.md#the-cloud-test)). Your
> `onInit` and `onStart` run there against your **real DataStores, MemoryStores, MessagingService and HTTP
> endpoints**. No player joins, and place scripts don't run.
>
> In this classic test `TypeTorch.channel` is `dev` (CLI 0.7.3+; older CLIs report the branch's channel), so stores
> you split by channel point at dev data. Everything else is your live game's.
>
> With CLI 0.22+ and kernel 0.5.11+ the cloud test is a **swap rehearsal** when it can run: the
> place's real kernel boots your live build on a Team Test server and hot-swaps it to the new one. That is a real
> server: place scripts run there, and it runs with the branch's real channel (`prod` on prod), so channel-split
> stores point at prod data. `TypeTorchTest` is set when the rehearsal begins, before the swap: the new build sees it
> (the live build's own boot there doesn't), so the same guard covers the new build and is the only one that does.

The test sets an attribute your code can check:

```ts
import { MessagingService, Workspace } from "@rbxts/services";

onStart() {
	if (Workspace.GetAttribute("TypeTorchTest") === true) return; // the cloud test: no announcement from a headless task
	MessagingService.PublishAsync("game/servers", `started ${game.JobId}`);
}
```

Guard only the side effects, so the test still boots your real code:

- **global resets and one-time jobs:** season rollovers, leaderboard wipes, migrations of shared keys;
- **raw MessagingService publishes:** cross-server announcements, "a server started" pings
  (`TypeTorch.messaging.publish` already sends nothing from the test);
- **"server started" rows:** DataStore or MemoryStore writes, webhooks, your own HTTP APIs;
- **waits on place scripts:** they never run there, so the wait times out and the test fails
  ([the player data library](../guides/player-data.md#the-cloud-test)).

## Cross-server messages

Move your MessagingService topics to **`TypeTorch.messaging`** (kernel 0.3.8+). The kernel holds one subscription
for all of them for the server's life, so a swap never subscribes again, and messages from dev branches don't reach
prod servers:

```ts
// before: MessagingService.SubscribeAsync("ban", (message) => kick(message.Data as BanMessage));
this.trove.add(TypeTorch.messaging.subscribe<BanMessage>("ban", (data, meta) => kick(data)));

// before: pcall(() => MessagingService.PublishAsync("ban", data)), plus a TypeTorchTest guard
TypeTorch.messaging.publish("ban", data); // queued and retried; nothing is sent from the cloud test
```

Messages stay under 1 KiB, and the whole game gets about 80 messages a minute on one topic. Details, limits and the
server list (`TypeTorch.servers()`): [Cross-server messages](../guides/messaging.md).

Roblox allows a server **20 + 8 × players** subscriptions. TypeTorch uses 5 (briefly 7), so raw MessagingService
topics you keep still fit, but each one subscribes again on every swap.

## 10. Verify, then ship

1. Local checks:

   ```sh
   bun run build
   bun run typetorch build
   ```

   `typetorch build` refuses a payload with anything but Folders and ModuleScripts, and names the offending path.
2. [Test in Studio](../guides/studio-testing.md): `bun run typetorch serve` with the Studio plugin, Play. Use the dev menu's Reload to
   test a swap while you play.
3. Deploy a dev branch (`git switch -c dev`, `bun run typetorch deploy`), open it with `/tt new dev`, play, deploy
   again while playing, at the worst moments ([Invisible swaps](#invisible-swaps-the-hard-parts)): nothing you can see
   may change. Test player data across two deploys.
4. `bun run typetorch test --cloud` on the dev build passes: prod deploys run the same test.
5. Deploy `prod` from `main` ([fresh setup step 9](fresh-setup.md#9-first-deploy)). A game with live players goes
   through the [go-live checklist](../guides/go-live-checklist.md) first.

### Count your errors before you ship

By default a server rolls a new build back when the build throws 3 errors in its first 30 s. An older game often
throws a few harmless ones. Then every server rolls back at once, and every deploy fails.

1. Deploy a dev branch and play it with a few people (a dev soak).
2. After each deploy, open the dev menu: **Server > Status** shows "Health window: 2/3 errors, 18 s left". Logs shows
   the errors.
3. Fix what you can.
4. Still noisy? Set the limit a bit above what you saw, in `typetorch.json`:

   ```json
   "health": { "errors": 10 }
   ```

   Kernel 0.3.7+ reads it from each build. `bun run typetorch doctor` shows the values.
   [More options](../guides/deploy-and-rollback.md#set-the-health-window).

## Checklist

- [ ] roblox-ts project on Bun; `rokit.toml` pins Rojo 7.7.0-rc.1, Lune and darklua
- [ ] one compiler plugin, `@typetorch/transformer` 0.3+; debug macros imported from `@typetorch/transformer/macros`,
      no `rbxts-transform-debug` left (also not in `scripts/build-info.ts`)
- [ ] `package.json`, `tsconfig.json`, `default.project.json` (payload), `studio.project.json`, `.gitignore` match the
      template
- [ ] `typetorch.json` with your ids, `approval`, and (after `keys init`) the signing fields; `access push` after
      every change to `members`, `revoked` or `devBadgeId`
- [ ] no `*.server.ts` / `*.client.ts` left; `src/server/boot.ts` and `src/client/boot.ts`
- [ ] every service/controller is a `@Service()` / `@Controller()` class extending `Module`
- [ ] no game code imports `@flamework/*`; no `@flamework/*` or `rbxts-transformer-flamework` in `package.json`
- [ ] `Dependency<T>()` only in methods and `onInit`/`onStart` (never a constructor, field initializer or module top
      level); cycles broken with `Lazy<T>`
- [ ] connections, instances, threads in troves (world Instances players stand on are handed over instead); loops only
      in `onStart` or the trove
- [ ] no cleanup function calls `trove.remove` / `add` / `extend` (child troves from `extend()` need no removal)
- [ ] `this.ctx.persist` / `playerState` and `Dependency<T>()` assigned in `onInit` or `onStart`, never in field
      initializers
- [ ] libraries with module-level setup (connections, ScreenGuis, steppers) driven from the trove or loaded once
      outside the payload
- [ ] no module-level state; what must survive is in `persist` as plain data (per-player maps in `playerState`)
- [ ] players via `onPlayerAdded` / `observePlayers`; join handlers idempotent
- [ ] tags via `observeElement`, characters via `@rbxts/observers` (stop function in the trove)
- [ ] no `_G` / `shared`
- [ ] no RemoteEvent/RemoteFunction anywhere; one `createNetwork`
- [ ] UI: code-built in troves, Studio-built tagged and observed; looped animations and cutscenes resume after a swap
- [ ] `invokeWithTimeout` calls pass seconds (0.5 to 120), not milliseconds
- [ ] player data follows [the pattern](../guides/player-data.md); store names split by channel
- [ ] developer product receipts recorded in the profile before `PurchaseGranted`; no saves only in `onStop`
- [ ] side effects guarded from the cloud test (`TypeTorchTest`); `typetorch test --cloud` passes
- [ ] MessagingService topics moved to `TypeTorch.messaging` (kernel 0.3.8), messages under 1 KiB
- [ ] kernel installed in the place; old game scripts removed
- [ ] `bun run build` and `bun run typetorch build` pass; a committed tree builds a clean id (no `-dirty`)
- [ ] **swaps are invisible**: on a dev branch, swaps at the worst moments (mid-round, mid-cutscene, purchase prompt
      open, just after joining, while dead) changed nothing you could see: same round and time left, same place, same
      screen, same money ([Invisible swaps](#invisible-swaps-the-hard-parts)); round loops resume from a persisted
      cursor, world Instances are handed over, the client skips its boot on `startInfo.kind === "swap"`, "ready" answers
      are idempotent, yielding network handlers check `TypeTorch.running`
- [ ] a dev branch survived two deploys while you played
- [ ] errors in the first 30 s after a deploy counted; fixed, or `typetorch.json` `"health"` set above them

## Common pitfalls

| Pitfall | What happens | Fix |
|---|---|---|
| A `*.server.ts` left in `src/server` | `typetorch build`: "the payload may hold only Folders and ModuleScripts" | move its work into a module, delete it |
| `scripts/*.ts` compiled by rbxtsc | `Cannot find name 'console'` in `scripts/build-info.ts` | `"include": ["./src/**/*.ts"]` in tsconfig |
| Join reward in `onPlayerAdded` | everyone gets it again on every deploy | guard with a persisted set (rule 3) |
| `Players.PlayerRemoving` logic in a `playerTrove` cleanup | it also runs on every swap | connect `PlayerRemoving` through the trove for real leaves |
| A charm atom or a class instance in `persist` | the old generation's code stays alive | persist the plain value |
| Remotes created in `onStart` | duplicates on every swap; clients hold stale ones | `createNetwork` |
| `Players.LocalPlayer.PlayerGui.Hud` grabbed once | the reference breaks when the GUI resets | `observeElement` with a tag |
| Helper modules with side effects in `services/` | they run when `startServer` requires the folder | keep top-level code side-effect free |
| A Flamework import left (`@flamework/core` `OnStart`) | "You can only use npm scopes that are listed in your typeRoots" | import from `@typetorch/framework` |
| `Dependency<T>()` in a constructor, a field initializer or at module top level (`const X = Dependency<X>()`) | the start fails: "X isn't constructed yet" | call it in a method or `onInit` |
| Two modules that inject each other | the start fails: "dependency cycle: A -> B -> A" | `Lazy<T>` on one side, or `Dependency<T>()` in a method (section 4) |
| `invokeWithTimeout(5000)` kept from Flamework code that meant milliseconds | clamped to 120 s, with a warning (the codemod keeps arguments as they are) | seconds: `invokeWithTimeout(5)` |
| `this.trove.add(() => this.trove.remove(child))` | "Cannot call trove.remove() while cleaning"; before framework 0.5.2 the whole generation stop aborts and the old dev menu stays on screen | drop it: a child from `trove.extend()` is cleaned by its parent |
| `private state = this.ctx.persist(...)` as a field initializer | fails: `ctx` isn't attached yet | assign it in `onInit` |
| A library that connects or creates GUIs when required (Vide, TopbarPlus) | a copy leaks on every swap (MBs per swap) | step it from the trove, or load it once outside the payload (rule 9) |
| `new AnalyticsEngine()` only in a helper called on the first game event | an idle server sends nothing | create it in a low-`loadOrder` module's `onInit` |
| A looped animation started by an event | it stops on every client swap | persist it and replay it ([section 7](#animations-cutscenes-and-minigames-across-swaps)) |
| A per-player Map in `persist` with no leave cleanup | it grows with every player who ever joined the server | `this.ctx.playerState` (rule 2) |
| `rbxts-transform-debug` removed, `scripts/build-info.ts` unchanged | `bun run build` fails on the generated `src/shared/build.ts`, which still imports `rbxts-transform-debug` | change the import in `scripts/build-info.ts` to `@typetorch/transformer/macros` ([Debug macros](#debug-macros)) |
| `npx rbxtsc` in a Bun project on Windows | runs an unrelated placeholder package | `bun run build` or `bunx rbxtsc` |
| Dev branch writes prod data | real players' data changes from a test server | split store names by `TypeTorch.channel` |
| `kernel deploy --replace-place` on a real place | maps and Studio UI vanish from the live version | `kernel deploy --install` patches only the kernel (section 9) |
| Slow work in `onInit` | a new server waits only about 6 s at boot, then starts an older build and swaps yours in later | load in `onStart`; keep `onInit` short |
| Player data saved only in `onStop` or a generation's `game.BindToClose` | a shutdown in the middle of a swap can skip it (no generation runs then) | the data library in the place saves on close; `onStop` for short extras |
| `onInit` waits for a place script | the cloud test fails (place scripts don't run there), so every prod deploy is refused | skip the wait when `TypeTorchTest` is set ([Player data](../guides/player-data.md#the-cloud-test)) |
| A global reset or a "server started" message in `onStart` | the cloud test runs it against your live game's stores and topics | guard it with `TypeTorchTest` |
| Receipt PurchaseIds kept only in `persist` | a receipt Roblox retries on another server is granted twice | record it in the profile before `PurchaseGranted` |
| Template-literal types in a network leaf | the guard can't be generated: compile error | use `string` and check it in the handler |
| Harmless errors right after start (a `WaitForChild` timeout) | every server rolls the new build back; `--wait` rolls the branch back | fix them, or set `"health"` ([count your errors](#count-your-errors-before-you-ship)) |
