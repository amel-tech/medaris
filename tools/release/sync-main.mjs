#!/usr/bin/env node
/**
 * After a release from a release line, make `main` take the line's versions
 * (MDRS-305, docs/runbooks/release-lines.md step 5).
 *
 * Run it in a checkout of `main` (a fresh branch from origin/main). It edits
 * the working tree and commits nothing:
 *
 *   * `.release-please-manifest.json` and each released app's `package.json`
 *     take the line's version, for every component the line released past
 *     `main`'s version (never lower);
 *   * each such app's `CHANGELOG.md` takes the line's new sections on top;
 *   * `release-please-config.json` gets `last-release-sha` = the commit the
 *     line was cut from.
 *
 * Why `last-release-sha`: release-please finds a component's last release by
 * the version in the manifest, then walks `main`'s history back to that
 * release's commit (src/manifest.ts, release-please 17.1.2). The line's
 * release commit is not on `main`, so without a stop the walk would run to its
 * depth limit and put hundreds of commits into the next changelog. The cut
 * commit is on `main`, and everything up to it was released (on `main` or on
 * the line), so it is the right stop. Later releases on `main` are newer than
 * it and are found first, so the setting stays harmless until the next sync
 * replaces it.
 *
 * Usage:
 *   git fetch origin --tags
 *   node tools/release/sync-main.mjs release/<name>
 */

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const MANIFEST = ".release-please-manifest.json";
const CONFIG = "release-please-config.json";

/** -1, 0 or 1 for two plain `x.y.z` versions. */
export function compareVersions(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  if (pa.length !== 3 || pb.length !== 3 || [...pa, ...pb].some(Number.isNaN)) {
    throw new Error(`not a plain x.y.z version: ${a} / ${b}`);
  }
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

/** Paths whose line version is newer than main's: `{ path, from, to }`. */
export function versionsToTake(mainManifest, lineManifest) {
  const out = [];
  for (const [path, to] of Object.entries(lineManifest)) {
    const from = mainManifest[path];
    if (from !== undefined && compareVersions(to, from) > 0) {
      out.push({ path, from, to });
    }
  }
  return out;
}

/**
 * The line's changelog sections that main's changelog lacks, put on top of
 * main's. release-please writes `# Changelog`, then one `## [<version>](…)`
 * (or `## <version>`) section per release, newest first; the sections above
 * main's current version are the new ones.
 */
export function mergeChangelog(mainText, lineText, mainVersion) {
  const heading = new RegExp(
    `^## \\[?${mainVersion.replaceAll(".", "\\.")}[\\]( ]`,
    "m"
  );
  const lineStart = lineText.search(/^## /m);
  const lineEnd = lineText.search(heading);
  if (lineStart === -1 || lineEnd === -1 || lineEnd < lineStart) {
    throw new Error(`the line's CHANGELOG has no section for ${mainVersion}`);
  }
  const fresh = lineText.slice(lineStart, lineEnd);
  const mainStart = mainText.search(/^## /m);
  if (mainStart === -1) return `${mainText.trimEnd()}\n\n${fresh}`;
  return mainText.slice(0, mainStart) + fresh + mainText.slice(mainStart);
}

/** Replaces the first `"version": "…"` only, keeping the file's formatting. */
export function setPackageVersion(text, version) {
  const re = /("version"\s*:\s*")[^"]*(")/;
  if (!re.test(text)) throw new Error("package.json has no version field");
  return text.replace(re, `$1${version}$2`);
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" });
}

function main(args) {
  const line = args[0];
  if (!line?.startsWith("release/")) {
    console.error("usage: node tools/release/sync-main.mjs release/<name>");
    return 2;
  }
  const lineRef = `origin/${line}`;
  const root = git("rev-parse", "--show-toplevel").trim();
  const cut = git("merge-base", lineRef, "origin/main").trim();
  const read = (p) => readFileSync(join(root, p), "utf8");
  const write = (p, text) => writeFileSync(join(root, p), text);
  const atLine = (p) => git("show", `${lineRef}:${p}`);

  const mainManifest = JSON.parse(read(MANIFEST));
  const lineManifest = JSON.parse(atLine(MANIFEST));
  const take = versionsToTake(mainManifest, lineManifest);
  if (take.length === 0) {
    console.log(
      `main already has every version ${line} released; nothing to do.`
    );
    return 0;
  }

  for (const { path, from, to } of take) {
    mainManifest[path] = to;
    write(
      `${path}/package.json`,
      setPackageVersion(read(`${path}/package.json`), to)
    );
    write(
      `${path}/CHANGELOG.md`,
      mergeChangelog(
        read(`${path}/CHANGELOG.md`),
        atLine(`${path}/CHANGELOG.md`),
        from
      )
    );
    console.log(`${path}: ${from} -> ${to}`);
  }
  write(MANIFEST, `${JSON.stringify(mainManifest, null, 2)}\n`);

  const config = JSON.parse(read(CONFIG));
  const { $schema, "last-release-sha": before, ...rest } = config;
  write(
    CONFIG,
    `${JSON.stringify({ $schema, "last-release-sha": cut, ...rest }, null, 2)}\n`
  );
  console.log(`${CONFIG}: last-release-sha ${before ?? "(unset)"} -> ${cut}`);
  console.log(
    "\nReview with `git diff`, then commit on a branch and open a pull request into main."
  );
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main(process.argv.slice(2));
}
