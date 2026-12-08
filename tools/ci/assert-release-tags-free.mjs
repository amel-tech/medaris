#!/usr/bin/env node
/**
 * Fails when an open release PR proposes a version whose tag already exists
 * (MDRS-305).
 *
 * release-please treats an existing tag as a warning: `createReleasesForPullRequest`
 * in src/manifest.ts (release-please 17.1.2) catches `DuplicateReleaseError`,
 * logs "Duplicate release tag" and carries on. The component is then neither
 * tagged nor released nor deployed, and every check stays green.
 *
 * Release lines make that reachable. A hotfix from `release/**` ships
 * tedris-web 2.19.1 while `main`'s manifest still says 2.19.0; if `main` has
 * only fixes since, its next release PR proposes 2.19.1 again. The fix is for
 * `main` to take the line's versions (tools/release/sync-main.mjs); this gate
 * is what notices when that was forgotten.
 *
 * Usage:
 *   node tools/ci/assert-release-tags-free.mjs \
 *     --config release-please-config.json \
 *     --base <the manifest before the release> \
 *     --proposed <the manifest the release PR proposes, or merged> \
 *     [--allow-at <rev>]   # tags on this commit are not collisions
 *
 * Tags are read with `git tag --list` from the current checkout, which must
 * have fetched them (actions/checkout with `fetch-depth: 0` does).
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * The tags the proposed manifest would create that already exist.
 *
 * @param {{ packages: Record<string, { component?: string }> }} config
 * @param {Record<string, string>} base the target branch's manifest
 * @param {Record<string, string>} proposed the release PR's manifest
 * @param {Iterable<string>} existingTags
 * @returns {{ path: string, tag: string }[]}
 */
export function takenTags(config, base, proposed, existingTags) {
  const tags = new Set(existingTags);
  const taken = [];
  for (const [path, version] of Object.entries(proposed)) {
    if (base[path] === version) continue;
    const component = config.packages?.[path]?.component;
    if (!component) continue;
    const tag = `${component}-v${version}`;
    if (tags.has(tag)) taken.push({ path, tag });
  }
  return taken;
}

function argValue(args, name) {
  const i = args.indexOf(name);
  if (i === -1 || i + 1 >= args.length) {
    throw new Error(`missing ${name} <value>`);
  }
  return args[i + 1];
}

function main(args) {
  const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
  const config = readJson(argValue(args, "--config"));
  const base = readJson(argValue(args, "--base"));
  const proposed = readJson(argValue(args, "--proposed"));
  const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
  const tags = git("tag", "--list").split("\n").filter(Boolean);

  // --allow-at <rev>: a tag on that very commit is this release's own (a
  // re-run of the workflow after it tagged), not a collision.
  const allowAt = args.includes("--allow-at")
    ? git("rev-parse", `${argValue(args, "--allow-at")}^{commit}`)
    : null;
  const taken = takenTags(config, base, proposed, tags).filter(
    ({ tag }) =>
      allowAt === null || git("rev-parse", `${tag}^{commit}`) !== allowAt
  );
  if (taken.length === 0) {
    console.log("✔ every version the release PR proposes is untagged");
    return 0;
  }
  for (const { path, tag } of taken) {
    console.log(
      `✖ ${path}: the release PR proposes ${tag}, which already exists`
    );
  }
  console.log(
    [
      "",
      "release-please would skip these releases with a warning and deploy nothing.",
      "A release line has already shipped these versions; this branch has not taken",
      "the line's versions (docs/runbooks/release-lines.md, step 5).",
      "- Release PR still open: run node tools/release/sync-main.mjs <release line>",
      "  on this branch, merge that, and release-please updates the release PR.",
      "- Release PR already merged: nothing was tagged (this check runs first).",
      "  Revert that release commit on this branch, then do the same.",
    ].join("\n")
  );
  return 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main(process.argv.slice(2));
}
