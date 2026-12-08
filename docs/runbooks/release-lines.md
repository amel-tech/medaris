# Runbook — release lines: release a tested commit, or ship a hotfix

Decision record: [ADR-005](../adr/005-release-lines.md) (MDRS-305).

A **release line** is a branch `release/<name>` cut from one commit of `main`.
Use one when production must get something other than `main`'s head:

| Case | Cut from | Then |
|---|---|---|
| **Release a tested commit** — development passed commit `X`, but `main` has moved on with untested work | `X` | release it |
| **Hotfix** — production needs a fix now, and `main` holds untested work | the commit production runs: the component's current release tag | a pull request with the fix, then release it |

When `main`'s head itself is tested, none of this applies: merge release-please's
release PR on `main`, as before.

On a release line, the same machinery as on `main` runs:

- **CI, Security and Traceability** run on pull requests into `release/**`.
- **CD (development)** runs on every push to the line. It builds
  `sha-<short>` for the apps whose files differ from the cut commit, moves
  `latest` and deploys them to **development**.
- **release-please** keeps a release PR into the line
  (`release-please--branches--release/<name>`), from the line's own manifest.
- Merging that PR tags `<component>-v<version>` on the line. The per-app
  workflows **promote the image development built from that release commit**
  to `<version>` and `stable`, by digest, and call the production webhook.
  This is the same path as a release from `main`: [§1.1 of each deploy
  runbook](deploy-tedris-web.md#11-a-full-release-promotes-the-development-image).

Nothing here merges, deploys or changes a setting by itself: each step below
is a person's action.

---

## 1. Cut the line

```bash
git fetch origin --tags
tools/release/cut-release-line.sh <commit or tag> <name>          # checks, prints
tools/release/cut-release-line.sh <commit or tag> <name> --push   # and pushes
```

- `<name>` is lowercase: `2026-12-08-tedris-web-hotfix`, `2026-12-10`.
- Hotfix: cut from the component's release tag, e.g. `tedris-web-v2.19.0`.
- The script refuses a commit that is not on `main`, a name that exists, and
  a commit at which some component's last release tag cannot be found (the line's
  release-please would not know where to start).
- A commit older than MDRS-305 gets one extra commit on the line that takes
  `.github/workflows`, `tools/ci` and `tools/release` from `main`; without it
  the line would run none of the workflows above. CD (development) ignores
  `.github/`, `tools/` and `docs/` on a line, so this commit deploys nothing.

## 2. Hotfix only: bring the fix

Open a pull request **into the line** with the fix: cherry-pick the commit
that fixed it on `main`, or write it there.

```bash
git switch -c taha/<issue>-hotfix origin/release/<name>
git cherry-pick -x <fix commit on main>
git push -u origin HEAD
# pull request: base release/<name>, title like the original, Linear key included
```

CI runs on it. Merge it (squash). CD (development) builds the hotfixed app
from the line and deploys it to development.

If the fix is not on `main` yet, it goes to `main` too, in its own pull
request. Nothing on `main` is reverted.

## 3. Test on development

Development now runs the line's image for the apps the line changed: the apps
whose own files, or whose libraries, the line touched (a change to
`libs/common` deploys both APIs from the line). Every other app keeps running
`main`. Test there.

A push to `main` that touches the same app replaces the line's image in
development. Hold such merges until the test is done, or redeploy the line
(Actions → **CD (development)** → *Run workflow* on `release/<name>`,
`dry_run: false`).

## 4. Release

release-please opened a release PR into the line, titled
`chore(repo): release release/<name>`. It lists only what the line holds:
for a hotfix, the fix as a patch version (`tedris-web 2.19.1`).

Merging it is the production decision. It tags and releases each component it
lists; each component's workflow promotes the line's release-commit image to
`stable` and calls the production webhook. Watch the runs as for any release:
the job summary *Record the image* must say **promoted**.

## 5. Bring `main` up to the line's versions

```bash
git fetch origin --tags
git switch -c taha/sync-<name> origin/main
node tools/release/sync-main.mjs release/<name>
git diff        # manifest, package.json versions, CHANGELOG sections, last-release-sha
```

Commit with `chore(repo): take the versions released from release/<name>`,
open a pull request into `main`, merge it.

Why it matters: `main`'s manifest still names the old versions. Its next
release PR would propose a version the line already tagged (`2.19.1` again);
release-please skips an existing tag with a warning, so that component would
silently not ship. release-please.yaml fails the run when that happens
(`tools/ci/assert-release-tags-free.mjs`), naming this step.

## 6. Give development back to `main`

Actions → **CD (development)** → *Run workflow* on `main`, `dry_run: false`,
`base: <the cut commit>`. It rebuilds and redeploys every app that changed on
`main` since the cut, so development runs `main` again.

## 7. The line afterwards

Keep it while production runs its release: a second hotfix goes into the same
line (step 2 on), and release-please proposes the next patch. Once a release
from `main` has shipped, the line has no use; delete it
(`git push origin --delete release/<name>`).

---

## What can go wrong

| Symptom | Cause | Fix |
|---|---|---|
| A push to the line runs no CD (development) | The line was cut before MDRS-305 without the tooling commit | Re-cut with the script, or take `.github/workflows` from `main` in a pull request into the line |
| *Record the image* says "built from the release tag" | CD (development) did not build the line's release commit (cancelled, failed) | The release still deployed, built from its tag; the warning says it never ran in development. Re-run CD on the line and promote by hand (deploy runbook §3) if that matters |
| `Refuse a version that is already tagged` fails on `main` | Step 5 was not done | Release PR still open: do step 5. Release PR already merged: nothing was tagged; revert the release commit on `main`, then do step 5 |
| The release PR on the line lists other components | Those components changed on the line, or step 1 cut from a commit after their last release | Expected for "release a tested commit". For a hotfix, cut from the release tag |
