// Writes whats-new.md: every package's recent releases (its `v*` tags), newest first, with the changes in each.
//
//   bun run sync:whats-new                    # from the package checkouts next to this repo (../<repo>)
//   bun run sync:whats-new --local=/folder    # from <folder>/<repo>
//
// It also lists what is merged on each repo's origin/main but in no release yet (and the backend's changes since the
// newest release), so run `git fetch` too.
//
// Run `git fetch --tags` in each checkout first: only tags the checkout has are listed. A release's changes are the
// commit subjects since the previous tag (merges, "release x.y.z", docs / test / ci commits left out); "(#12)" turns
// into a PR link and internal plan numbers are dropped. The output depends only on the tags and commits, so re-running
// it without new releases gives no diff. dash and backend (no npm releases) are not listed. A release's date is its
// tag's date (an annotated tag's own date, which is when it was published).

import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const ORG = "typetorch";
const RELEASES_PER_PACKAGE = 10;

// The released packages, in the order the page lists them (the ones games update most first).
const PACKAGES: { repo: string; npm: string; title: string }[] = [
	{ repo: "framework", npm: "@typetorch/framework", title: "Framework" },
	{ repo: "kernel", npm: "@typetorch/kernel", title: "Kernel" },
	{ repo: "cli", npm: "@typetorch/cli", title: "CLI" },
	{ repo: "transformer", npm: "@typetorch/transformer", title: "Transformer" },
	{ repo: "dev-server", npm: "@typetorch/dev-server", title: "Dev server" },
	{ repo: "studio-plugin", npm: "", title: "Studio plugin" },
];

const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
let folder = resolve(root, "..");
for (const arg of process.argv.slice(2)) {
	if (arg.startsWith("--local=")) folder = resolve(arg.slice("--local=".length));
	else {
		console.error("usage: bun scripts/sync-whats-new.ts [--local=<folder>]");
		process.exit(2);
	}
}

function git(repo: string, args: string[]): string {
	const out = spawnSync("git", args, { cwd: join(folder, repo), encoding: "utf8", timeout: 30_000 });
	if (out.status !== 0) throw new Error(`git ${args.join(" ")} in ${repo}: ${out.stderr || out.error}`);
	return out.stdout;
}

// What the commit subjects can't say, from the GitHub release notes: a breaking change (first), a change a squash
// merge hid, a subject that reads wrong. Keyed by "<repo>@<version>". One plain sentence each; the Recent releases
// table shows only the first sentence of a release's first line.
const NOTES: Record<string, { first?: string[]; last?: string[]; reword?: Record<string, string> }> = {
	"framework@0.7.6": {
		first: [
			"**Breaking for builds** (shipped in a patch by mistake): `persist` and `playerState` reject functions, class instances, Promises, threads and connections at compile time. A game on `^0.7.5` that stores one stops compiling on its next install; nothing changes at runtime. Fix each error with [`persistUnchecked`](#framework-077) (0.7.7) for a value that must survive a swap, or keep plain data in `persist` ([Runtime API](/guides/runtime-api#state-that-survives-swaps))",
		],
	},
	"framework@0.7.7": { last: ["From now on, a type change that can break builds ships in a minor release (0.x.0), never a patch"] },
	"cli@0.20.0": {
		reword: {
			"51": "API keys with roles; the `roles` and `users` commands",
			"52": "kernel deploy bakes a private record key, so reserved servers check which branch they boot (kernel 0.5.10)",
		},
		last: [
			"Removed environment names: `ROBLOX_API_KEY` (use `OPENCLOUD_API_KEY`), `TYPETORCH_FLEET_KEY` and `TYPETORCH_FLEET_INGEST_TOKEN` (use `TYPETORCH_API_KEY`), `TYPETORCH_FLEET_TOKEN` (use `TYPETORCH_ADMIN_TOKEN`). A command that needs one fails and names the new one",
		],
	},
	"studio-plugin@0.7.3": {
		first: [
			"Pair Studio once per PC: with CLI 0.20's serve hub, one pairing covers every project the device is granted ([#18](https://github.com/typetorch/studio-plugin/pull/18))",
		],
	},
};

const SKIP = [/^readme\b/i, /^release\b/i, /^v?\d+\.\d+\.\d+$/, /^docs?\b/i, /^(tests?|ci|smoke|chore|build)\b/i, /^merge\b/i, /^wip\b/i];

// "(kernel 0.5.11)" in a kernel subject repeats the version the entry already names; another package's version is a requirement and stays.
function ownVersion(item: string, repo: string): boolean {
	const m = item.match(/^([a-z-]+)\s+v?\d+\.\d+(?:\.\d+)?$/i);
	return !!m && m[1].toLowerCase() === repo;
}
function clean(subject: string, repo: string): string | undefined {
	let text = subject.trim();
	if (SKIP.some((re) => re.test(text))) return undefined;
	// In each "(...)": drop internal plan numbers and bare versions (the heading says the version).
	text = text
		.replace(/\(([^()]*)\)/g, (_m, inner: string) => {
			const kept = inner
				.split(/[,;]/)
				.map((item) => item.trim())
				.filter((item) => item && !/\bplans\/\d+/.test(item) && !/^v?\d+\.\d+\.\d+$/.test(item) && !ownVersion(item, repo));
			return kept.length ? `(${kept.join(", ")})` : "";
		})
		.replace(/\bplans\/\d+\b/g, "")
		.replace(/,\s*v?\d+\.\d+\.\d+(?=\s*(\(|$))/, "")
		.replace(/\s+([:,;])/g, "$1")
		.replace(/^(feat|fix|perf|refactor)(\([^)]*\))?:\s*(.)/i, (_m, _k, _s, c: string) => c.toUpperCase())
		.replace(/^Typetorch ([a-z][\w -]*?)(?= —|:|$)/, "`typetorch $1`")
		.replace(/\(#(\d+)\)/g, (_m, n: string) => `([#${n}](https://github.com/${ORG}/${repo}/pull/${n}))`)
		.replace(/\s{2,}/g, " ")
		.trim();
	// Markdown: keep angle brackets and pipes literal.
	text = text.replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\|/g, "\\|");
	return text || undefined;
}

interface Release {
	version: string;
	date: string;
	changes: string[];
}

function releasesOf(repo: string): Release[] {
	const tags = git(repo, ["tag", "-l", "v*", "--sort=-v:refname"])
		.split("\n")
		.map((t) => t.trim())
		.filter((t) => /^v\d+\.\d+\.\d+(-[\w.]+)?$/.test(t));
	const list: Release[] = [];
	for (let i = 0; i < Math.min(tags.length, RELEASES_PER_PACKAGE); i++) {
		const tag = tags[i];
		const previous = tags[i + 1];
		const date = git(repo, ["for-each-ref", "--format=%(creatordate:short)", `refs/tags/${tag}`]).trim();
		const range = previous ? `${previous}..${tag}` : tag;
		const subjects = git(repo, ["log", "--no-merges", "--format=%s", range, ...(previous ? [] : ["-n", "15"])])
			.split("\n")
			.filter(Boolean);
		const notes = NOTES[`${repo}@${tag.slice(1)}`] ?? {};
		const changes: string[] = [...(notes.first ?? [])];
		for (const subject of subjects) {
			const pr = subject.match(/\(#(\d+)\)\s*$/)?.[1];
			const reworded = pr && notes.reword?.[pr];
			const text = clean(reworded ? `${reworded} (#${pr})` : subject, repo);
			if (text && !changes.includes(text)) changes.push(text);
		}
		changes.push(...(notes.last ?? []));
		list.push({ version: tag.slice(1), date, changes });
	}
	return list;
}

const all = PACKAGES.map((pkg) => ({ ...pkg, releases: releasesOf(pkg.repo) }));

// Merged on each repo's origin/main but in no release yet (commits after the newest tag), and the backend's changes
// since the newest release of any package (it has no npm releases: it runs from main or its Docker image). Grouped by
// commit date, newest first. Run `git fetch` in each checkout first.
const MAIN = "origin/main";
// A merged subject that names something not merged yet: "<repo>#<pr>" -> the text to show instead.
const PENDING_REWORD: Record<string, string> = {
	"cli#62": "Game Server API client: Team Test servers for the swap rehearsal and preview",
};
interface Pending {
	date: string;
	title: string;
	text: string;
}
// The package.json version at a commit, so an unreleased entry says which version it ships in (e.g. "Kernel 0.5.14").
function versionAt(repo: string, sha: string): string | undefined {
	try {
		return JSON.parse(git(repo, ["show", `${sha}:package.json`])).version;
	} catch {
		return undefined;
	}
}
function pendingOf(repo: string, title: string, range: string[], after = "", released?: string): Pending[] {
	const out: Pending[] = [];
	// Newest first: a commit merged before the version bump ships in the nearest newer bumped version.
	let upcoming: string | undefined;
	for (const line of git(repo, ["log", "--no-merges", "--format=%cs%x09%H%x09%s", ...range]).split("\n")) {
		if (!line) continue;
		const [date, sha, subject] = line.split("\t");
		if (date <= after) continue;
		const pr = subject.match(/\(#(\d+)\)\s*$/)?.[1];
		const reworded = pr && PENDING_REWORD[`${repo}#${pr}`];
		const text = clean(reworded ? `${reworded} (#${pr})` : subject, repo);
		const own = released ? versionAt(repo, sha) : undefined;
		if (own && own !== released) upcoming = own;
		const named = upcoming ? `${title} ${upcoming}` : title;
		if (text) out.push({ date, title: named, text });
	}
	return out;
}
const newestRelease = all.flatMap((p) => p.releases.map((r) => r.date)).sort().at(-1);
const pending: Pending[] = [
	...all.flatMap((pkg) => (pkg.releases[0] ? pendingOf(pkg.repo, pkg.title, [`v${pkg.releases[0].version}..${MAIN}`], "", pkg.releases[0].version) : [])),
	...(newestRelease ? pendingOf("backend", "Backend", [MAIN, "-n", "200"], newestRelease) : []),
];

const lines: string[] = [
	"---",
	"description: What changed in each TypeTorch package, release by release, newest first.",
	"---",
	"",
	"<!-- Generated by scripts/sync-whats-new.ts from each package's release tags. Don't edit by hand: run `bun run sync:whats-new`. -->",
	"",
	"# What's new",
	"",
	"Every TypeTorch package's recent releases, newest first. Each entry is a change that went into that version. Update a",
	"game's packages with `bun update @typetorch/framework` (it ships inside every build, so the next deploy carries it);",
	"a new **kernel** also needs `typetorch kernel deploy` and a place publish, since the kernel lives in the place.",
	"",
	"## Latest versions",
	"",
	"| Package | Version | Released |",
	"| --- | --- | --- |",
];
for (const pkg of all) {
	const latest = pkg.releases[0];
	if (!latest) continue;
	const name = pkg.npm ? `[${pkg.npm}](https://www.npmjs.com/package/${pkg.npm})` : pkg.title;
	lines.push(`| ${name} | [${latest.version}](#${pkg.repo}-${latest.version.replace(/\./g, "")}) | ${latest.date} |`);
}

// Every release of every package on one timeline: the last 20.
const timeline = all
	.flatMap((pkg) => pkg.releases.map((r) => ({ pkg, r })))
	.sort((a, b) => (a.r.date === b.r.date ? a.pkg.title.localeCompare(b.pkg.title) : b.r.date.localeCompare(a.r.date)))
	.slice(0, 20);
if (pending.length) {
	lines.push(
		"",
		"## Merged, not released yet {#unreleased}",
		"",
		"On each repo's `main` branch, but in no npm release yet: `bun update` doesn't bring these until the next release.",
		"The backend has no npm releases: a backend running from `main` (or a Docker image built from it) has them.",
		"A version after a package's name is the first version on `main` that has the change. Not every one of them will be released: the next release of a package has all of its entries.",
	);
	const dates = [...new Set(pending.map((p) => p.date))].sort().reverse();
	for (const date of dates) {
		lines.push("", `### ${date} {#unreleased-${date}}`, "");
		for (const p of pending.filter((x) => x.date === date)) lines.push(`- **${p.title}:** ${p.text}`);
	}
}

lines.push("", "## Recent releases", "", "| Date | Package | Version | Highlights |", "| --- | --- | --- | --- |");
for (const { pkg, r } of timeline) {
	// The first sentence only: a note can be several.
	const first = (r.changes[0] ?? "Maintenance release").replace(/^(.*?\.)\s.*$/, "$1");
	const more = r.changes.length > 1 ? ` (+${r.changes.length - 1} more)` : "";
	lines.push(`| ${r.date} | ${pkg.title} | [${r.version}](#${pkg.repo}-${r.version.replace(/\./g, "")}) | ${first}${more} |`);
}

for (const pkg of all) {
	if (!pkg.releases.length) continue;
	lines.push("", `## ${pkg.title}`, "");
	const where = pkg.npm ? `\`${pkg.npm}\` on [npm](https://www.npmjs.com/package/${pkg.npm}), ` : "";
	lines.push(`${where}[releases on GitHub](https://github.com/${ORG}/${pkg.repo}/releases), [reference](/reference/${pkg.repo}).`);
	for (const r of pkg.releases) {
		lines.push("", `### ${pkg.title} ${r.version} {#${pkg.repo}-${r.version.replace(/\./g, "")}}`, "", `*${r.date}*`, "");
		if (!r.changes.length) lines.push("- Maintenance release (packaging, docs or tests only).");
		for (const change of r.changes) lines.push(`- ${change}`);
	}
}
lines.push("");

await writeFile(join(root, "whats-new.md"), lines.join("\n"));
console.log(`wrote      whats-new.md (${all.reduce((n, p) => n + p.releases.length, 0)} releases)`);
