---
description: typetorch infra plan / apply - developer products, game passes, badges, translations and notification strings from typetorch.json, with their ids in a committed lockfile.
---

# Products, passes and badges (infra)

`typetorch infra plan` / `apply` (merged in the CLI, not on npm yet: newer than 0.21.1) keep what the experience sells and
shows in `typetorch.json`, like Terraform: developer products, game passes, badges, localization entries and
notification strings. The ids Roblox gives them go into `typetorch.infra.lock.json`, which you commit, so the game code
and every teammate use the same ids.

## Declare it

```jsonc
// typetorch.json
"infra": {
  "products": { "coins_100": { "name": "100 Coins", "price": 25, "branches": { "dev": { "price": 5 } } } },
  "passes": { "vip": { "name": "VIP", "price": 199 } },
  "badges": { "first_win": { "name": "First win", "description": "Win a round" } },
  "localization": { "entries": { "shop.title": { "source": "Shop", "translations": { "tr": "Mağaza" } } } },
  "notifications": { "streak": { "content": "Your {streak-days} day streak ends soon" } }
}
```

A key (`coins_100`) is 1-64 characters of `A-Z a-z 0-9 _ . -`. A product or pass with a `price` is on sale unless
`forSale: false`; without a price it is off sale (its current price is kept), and `forSale: true` needs a price.

## Plan, then apply

```sh
bun run typetorch infra plan                 # read only: what apply would do
bun run typetorch infra apply                # asks y/N at a terminal (--yes anywhere else)
bun run typetorch infra plan --branch dev    # the dev price overrides too
bun run typetorch infra apply --prune        # also retire what the lockfile lists but typetorch.json no longer has
```

`plan` marks each item: create (+), update (~), adopt (=, an item that already exists with the same name and the
lockfile doesn't list yet), prune (-), blocked (!) or unknown (?, the key couldn't read that kind). `apply` writes each
new id to the lockfile as soon as Roblox returns it and never retries a create.

The lockfile holds `products`, `passes` and `badges` (key → numeric id), `notifications` (key → message id) and the
localization table id, plus the universe id: a lockfile for another experience is refused.

## Branches

Roblox's products are universe-wide, so a branch can't change what players on another branch pay. A per-branch override
(`"branches": { "dev": { "price": 5 } }`) is a **separate** product or pass, created by `--branch dev` and recorded as
`"coins_100@dev"` in the lockfile. A dev price experiment never changes what prod players pay; the game picks the id for
its branch from the lockfile.

## What it won't do

- **Delete without `--prune`.** Prune touches only what the lockfile lists. Roblox has no delete API for products,
  passes or badges, so prune takes products and passes off sale and disables badges; notification strings are archived
  and localization entries deleted.
- **Spend Robux.** Each badge create sends `expectedCost: 0`, which Roblox rejects rather than charging. A badge past
  the universe's free daily quota shows as blocked: create it in Creator Hub. (Covered by tests; no badge has been
  created live yet.)
- **Matchmaking.** Roblox's matchmaking config API is first-party OAuth only, so infra doesn't manage it.
- **Add a language.** A translation into a language the experience doesn't offer is refused
  (`LocalizationTargetNotSupported`): add the language in Creator Hub first. `plan` doesn't look up the localization
  table before the lockfile has a `tableId`, because Roblox's lookup creates the table when it's missing.

## Notification strings

Notification strings use an Experimental Roblox API that the spec marks first-party only, but it works with an API key
(`universe.notification-string:write`): this was proven on 2026-12-24 by creating one on a test universe. So, with the
CLI from main, the Creator Dashboard step in [Notifications](notifications.md#templates) is no longer needed: declare the string under
`infra.notifications`, `apply`, then put its message id from the lockfile into the kind
(`bun run typetorch notify templates set <kind> <message_id>`).

## The key

`OPENCLOUD_INFRA_KEY`, else `OPENCLOUD_API_KEY`. Scopes: `developer-product:read/write`, `game-pass:read/write`,
`legacy-universe.badge:write` and `legacy-universe.badge:manage-and-spend-robux` (free creates only),
`legacy-universe:manage` (localization), `universe.notification-string:read/write`. Give only the scopes for the kinds
you declare; a kind the key can't read shows as unknown (?).

`infra plan` uses the Open Cloud key and `infra apply` changes the live experience, so both are user steps: agents may
edit `typetorch.json` "infra" and read a plan the user ran, but run neither ([agent playbook](../agents/AGENTS.md#step-6-stop-at-user-actions)).

Details: the [CLI reference](/reference/cli#infrastructure-as-code).
