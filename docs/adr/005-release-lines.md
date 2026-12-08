# ADR-005: Release Lines for a Tested Commit or a Hotfix

**Status:** Proposed
**Date:** 2026-12-08
**Authors:** Muhammed Taha Ayan
**Issue:** MDRS-305
**Amends:** nothing in ADR-001 or ADR-004; it adds a second place releases can be cut from

## Context

Every merge to `main` deploys to development, and a production release is cut
from `main`'s head (ADR-004). When development testing is not finished and
production needs a fix, the only way out is to revert every untested change on
`main` first.

On 2026-12-08 this blocked a real fix: production tedris-web runs 2.19.0
(`ffce2a2`, 27 Nov), the fix for lost exam answers after a reconnect is on
`main` (#491, `c7550766`), and the release PR that would carry it (#487) also
ships everything else merged since 27 Nov. MDRS-305.

Two facts about release-please 17.1.2 (the version release-please-action
v4.3.0 bundles) decide the design; both were read in its source:

1. **It finds a component's last release by the version in the target
   branch's manifest.** `buildPullRequests` in `src/manifest.ts` walks the
   GitHub releases and takes the one whose tag version equals the manifest's.
2. **It collects commits by walking the branch's history in `git log` order
   and stops at that release's commit.** `mergeCommitsGraphQL` in
   `src/github.ts` reads `history` through GraphQL; `commitsAfterSha` keeps
   what comes before the release commit. The order is by date, not by first
   parent.

## Decision

### D1 — Release lines

A release can be cut from a branch `release/<name>` as well as from `main`. A
line is cut from one commit of `main`:

- a commit that passed development testing, to release it while `main`'s head
  is not ready;
- the commit production runs (its release tag), to ship a hotfix on top.

`tools/release/cut-release-line.sh` cuts it and checks that release-please on
the line will find every component's last release (fact 1).

### D2 — The line runs what `main` runs

- `release-please.yaml` runs on `release/**` with the line as `target-branch`
  and keeps one release PR into it.
- `cd-development.yaml` runs on `release/**`. It builds the apps whose own
  files differ from the cut commit (`git merge-base HEAD origin/main`, with
  `.github/`, `tools/` and `docs/` left out), moves `latest` and deploys them
  to development, so the hotfix is tested there and the release commit's image
  exists.
- The per-app workflows are unchanged on a release: they promote the image
  development built from the release commit to `<version>` and `stable` by
  digest (`tools/ci/promote-image.sh` finds CD runs by commit, whatever the
  branch).
- CI, Security and Traceability run on pull requests into `release/**`;
  Traceability exempts the line's release PR branch as it does `main`'s.

### D3 — `main` takes the line's versions

After a line ships, `tools/release/sync-main.mjs` writes, for a pull request
into `main`: the line's versions in the manifest and the apps' `package.json`,
the line's new `CHANGELOG.md` sections, and `last-release-sha` = the cut
commit. Without the last, release-please on `main` would look for the line's
release commit in `main`'s history, not find it, and collect commits to its
depth limit (fact 2).

### D4 — A version that is already tagged fails the run

release-please skips a release whose tag exists with only a warning
(`DuplicateReleaseError` in `createReleasesForPullRequest`): nothing would be
tagged or deployed and every check would stay green. `release-please.yaml`
runs `tools/ci/assert-release-tags-free.mjs` against the open release PR and
fails when it proposes an existing tag, which is what a forgotten D3 causes.

## Alternatives Considered

- **(a) A long-lived `production` branch, moved forward by fast-forward to
  tested `main` commits, taking hotfixes, with release-please on it and a
  merge back into `main` after each release.** Rejected on fact 2: after the
  merge back, the release commit is newer than every `main` commit merged
  while the release was being prepared, so the next walk stops at the release
  commit before reaching them. Those commits drop out of the next changelog
  and out of the version bump. The merge back also turns `main`'s history
  non-linear and adds a pull request to every release.
- **(b) Promote any `sha-…` image to `stable` by `workflow_dispatch`, apart
  from release-please.** Rejected: production then runs code that no tag or
  changelog describes, and tedris shows `package.json`'s version in its header
  and the APIs report it as `service.version`, so what production says it
  runs would be wrong. It also cannot ship "production plus one fix": that
  commit does not exist anywhere.
- **Revert the untested work on `main`, release, revert the reverts.** The
  situation this ADR exists to end.

## Consequences

### Positive

- A hotfix ships what production runs plus the fix, as a patch version with
  its own changelog, and nothing on `main` is reverted.
- A tested commit can be released while `main` moves on.
- Production still runs an image development ran, promoted by digest.

### Negative

- Development is shared: while a line's image is deployed there, the apps the
  line changed run the line, not `main`. The runbook ends with a CD dispatch
  on `main` that gives development back.
- `main` needs one more pull request after each line release (D3). Forgetting
  it is caught by D4, not silently.
- A line cut before this change needs one extra commit carrying the workflows;
  the cut script adds it.

### Neutral

- Releases from `main` are unchanged: same release PR, tags, changelogs and
  promotion.
- Tags of a line's releases point at commits that are not on `main`; the
  versions and changelogs on `main` still list them after D3.

## Related

- `docs/runbooks/release-lines.md` — the steps.
- ADR-004 (one release PR), MDRS-87 (production channel), MDRS-305.
