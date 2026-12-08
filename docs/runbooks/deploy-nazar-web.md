# Runbook — deploy Nazar Web

| | |
|---|---|
| Nx project | `nazar-web` |
| Source | `apps/nazar/` |
| Dockerfile | `apps/nazar/Dockerfile` (build context is the repo root) |
| Workflow | `.github/workflows/nazar-web.yaml` |
| GHCR image | `ghcr.io/amel-tech/medaris-nazar-web` |
| Container port | `4002` |
| Coolify application | `nazar-web` — uuid `rcwww0wkosws0g8ks8oks4c4`, project *Medaris*, environment `development`, server `mdrs1` (`193.111.78.115`), `https://nazar-dev.medaris.app` (the application was `nazir-web` on `https://nazir-dev.medaris.app` until MDRS-250; it was renamed in place on 2026-10-05, so the uuid is unchanged, and the `nazir-dev` domain was removed) |
| Coolify webhook secret | `NAZAR_WEB_COOLIFY_WEBHOOK` (repo secret, set 2026-10-05; MDRS-250 replaced `NAZIR_WEB_COOLIFY_WEBHOOK`). The workflow reads only the `NAZAR_WEB_*` names since #243; the old `NAZIR_WEB_*` secrets are unused. |
| Deploy token | `COOLIFY_DEPLOY_TOKEN` (org secret — present) |

The image name is not hardcoded: the workflow sets
`IMAGE_NAME: ${{ github.repository }}-nazar-web` and `REGISTRY: ghcr.io`, and
`github.repository` is `amel-tech/medaris`, so the full reference is
`ghcr.io/amel-tech/medaris-nazar-web`.

---

## 0. Build inputs

None. The image is environment-agnostic (MDRS-86): the app declares no
`NEXT_PUBLIC_*` key, so nothing from `.env.example` — which the build stage
copies only to satisfy `env.ts`'s build-time validation — reaches the browser
bundle. Every value the running app uses is read on the server at request time
from the Coolify application's environment, exactly like the two APIs, and the
same image serves `development` and `production`.

The one build-time remnant is in tedris only: `images.remotePatterns` in its
`next.config.js` is derived from `WEB__KEYCLOAK_ISSUER` in `.env.example` at
`next build`, i.e. the host of the one shared Keycloak. A different Keycloak
host would need a rebuild; a different realm does not.

---

## 1. How a release tag becomes an image tag

`docker/metadata-action` is configured with four tag rules:

```yaml
type=match,pattern=nazar-web-v(.+),group=1
type=raw,value=latest,enable=${{ (github.event_name == 'release' && github.event.release.prerelease) || github.ref == format('refs/heads/{0}', github.event.repository.default_branch) }}
type=sha
type=raw,value=stable,enable=${{ github.event_name == 'release' && github.event.release.prerelease == false }}
```

| Trigger | Tags produced |
|---|---|
| Full release published, tag `nazar-web-v1.4.0` | `1.4.0` and `stable`, moved onto the digest development pushed as `sha-<short>` (§1.1, nothing built). Only when that image does not exist: built from the tag, pushed as `1.4.0`, `sha-<short>`, `stable` |
| Full release published, tag `nazar-web-something-without-v` | `stable` only, by the same promotion — **no version tag** |
| Pre-release created, tag `nazar-web-v<semver>-rc.1` | `<semver>-rc.1`, `latest`, `sha-<short>` — **no `stable`**, so production is untouched and the deploy goes to development |
| `workflow_dispatch` / `workflow_call` on `main` | `latest`, `sha-<short>` |
| `workflow_dispatch` / `workflow_call` on any other branch | `sha-<short>` only |

`type=match` strips the `nazar-web-v` prefix and keeps capture group 1, so the
release tag `nazar-web-v1.4.0` produces the image tag **`1.4.0`** — the
prefix is not part of the image tag.

`latest` deliberately does **not** use metadata-action's `{{is_default_branch}}`
helper. That helper strips `refs/heads/` off the ref and compares what is left
to the default branch; on a `release` the ref is `refs/tags/<tag>`, so the strip
is a no-op and the compare can never match, and its event fallback covers only
create/discussion/issues/schedule — never `release`. Left that way, a release
pushed the version tag and `sha-…` but left `:latest` pointing at the **previous**
image, so a Coolify service configured to pull `:latest` (Path B in §3.2) would
re-pull the old build while the workflow run went green. The explicit expression
above moves `latest` on the default branch and on a pre-release. A full release
has not moved it since 2026-10-12: production pulls `stable`, the release
commit's own push to `main` has already moved `latest`, and a release moving
it again could race a newer development build.

`type=sha` was added by MDRS-16 and is what guarantees the list is never empty.
Before it, a dispatch from a non-default branch matched neither rule,
metadata-action emitted no tags at all, and the push step failed.

The job's own `if:` gate is separate from — and slightly wider than — the tag
pattern:

```yaml
if: ${{ github.event_name != 'release' || startsWith(github.event.release.tag_name, 'nazar-web-') }}
```

Read it as: *on a release, the tag must be ours; on anything else, run.* So a
release tagged `nazar-web-something-without-v` **runs the job but produces no
version tag** — only `stable`. Always tag releases as `nazar-web-v<semver>`.

MDRS-16 rewrote this gate. The old form enumerated allowed events
(`== 'workflow_dispatch' || == 'workflow_call' || startsWith(…)`), which is a
trap: inside a reusable workflow the `github` context is the **caller's**, so
`github.event_name` is never `'workflow_call'`. It only worked while the
dispatcher was `workflow_dispatch`-only; since MDRS-86 `cd-development.yaml`
calls this workflow on every push to `main`, so under the old gate
`github.event_name` would be `'push'`, no clause would match, and every deploy
would have been skipped silently and reported success.

> The 43 historical tags MDRS-9 preserved were pushed on 2026-09-22
> (`gh api --paginate repos/amel-tech/medaris/tags --jq '.[].name' | wc -l` →
> `43`), so release-please finally has a release anchor per component. The
> component's own anchor is the GitHub release `nazar-web-v0.2.0`, created by
> hand on 2026-10-05 at `dac3ff7f` (the commit `nazir-web-v0.2.0` points at)
> when MDRS-250 renamed the component. A `release` event runs the workflow file
> as it is at the tagged commit, which there was still `nazir-web.yaml`; its tag
> guard skipped it (run `37269771049`), so that anchor built and deployed
> nothing. The first `medaris-nazar-web` `<semver>` and `stable` tags therefore
> come from `nazar-web-v0.2.1` (not verified against GHCR's tag list: listing
> it needs `read:packages`).

### 1.1 A full release promotes the development image

A full release does not build (2026-10-12). Its commit reached `main` before
the release existed, and **CD (development)** built `sha-<short>` from it and
deployed that image to development. The release run's *Promote the
development image* step (`tools/ci/promote-image.sh`):

1. looks for `ghcr.io/amel-tech/medaris-nazar-web:sha-<short>`, where `<short>`
   is the first 7 characters of the release commit (`type=sha`; 7 is
   metadata-action's default length at the pinned SHA);
2. if it is missing while a `cd-development.yaml` run for that commit is
   queued or in progress, polls every 20 s for up to 20 minutes and looks
   again;
3. found: `docker buildx imagetools create` points `<semver>` and `stable` at
   that exact digest (no pull, no rebuild) and checks that both tags now
   resolve to it. Then the production webhook, unchanged;
4. not found (no CD run for the commit, or one that was cancelled, failed, or
   did not build this app): the job builds from the tag as before, pushes
   `sha-<short>`, `<semver>` and `stable`, and raises the warning *Production
   gets an image development never ran*.

The job summary (*Record the image*) says which path ran, the digest and the
tags. A promoted image keeps the labels its development build wrote
(`org.opencontainers.image.created` is that build's time); only the tags are
the release's.

Why the fallback exists: release-please merges several release PRs within
minutes, and CD (development) keeps one pending run per concurrency group, so
a newer push to `main` replaces a pending one and a release commit can end up
with no development build at all (2026-10-12 04:34 to 04:36: 7 CD runs, 5
cancelled). Production then still gets that commit, built from its tag, but
not bytes development ran; the warning says so.

---

## 2. Normal deploy

To release a tested commit while `main`'s head is not ready, or to ship a
hotfix on top of what production runs, use a release line:
[release-lines.md](release-lines.md) (MDRS-305). It ends in the same
release path as below.

Two channels (MDRS-87), told apart by the event that started the run:

| Channel | Coolify application | Pulls | Started by | Webhook secret |
|---|---|---|---|---|
| development | the `development` one in the header | `latest` | any *development* path below | `NAZAR_WEB_COOLIFY_WEBHOOK` |
| production | `nazar-web` — uuid `de3njzkkyu419i8ebujm8crl`, environment `production`, `https://nazar.medaris.app` (was `nazir-web` until MDRS-250) | `stable` | *Release path* below, full releases only | `NAZAR_WEB_PROD_COOLIFY_WEBHOOK` |

Release-please is not part of the development channel: its release PR stays
open until someone decides to ship, and merging it is the production trigger.

* **Release path (production)** — merge release-please's release PR while it
  lists `nazar-web`; it ships every component it lists (or create a GitHub
  release tagged `nazar-web-v<semver>` by hand). The workflow
  promotes the image development built from the release commit to
  `<semver>` and `stable` (§1.1; it builds from the tag only when that
  image does not exist) and calls the **production** webhook. `latest` does
  not move. A **pre-release** does none of that: `stable` is guarded on
  `github.event.release.prerelease == false`, so an `-rc` is built, moves
  `latest` and goes to development like any other `main` build.
* **Automatic path (development)** — every push to `main` runs **CD
  (development)** (`.github/workflows/cd-development.yaml`), which calls this
  workflow when `nx affected` lists this app — including for a change to a lib
  it depends on. Nothing to click; the run appears under the dispatcher's name.
* **Manual path (development)** — Actions → **Nazar Web** → *Run workflow* on `main`.
* **Fan-out path, by hand (development)** — Actions → **CD (development)** → *Run workflow*
  with `dry_run: false` (default `true` only reports). Same dispatcher, same
  affected computation; useful to redeploy after a Coolify-side change with
  no commit.

Each run writes the digest and the exact tag list to its job summary
("Record the image"). **That summary is the rollback record** — copy the
digest before you need it.

---

## 3. Rollback

### 3.1 Find the version you want to go back to

```bash
# Every tag ever pushed for this image, newest first.
gh api -H "Accept: application/vnd.github+json" \
  "/orgs/amel-tech/packages/container/medaris-nazar-web/versions" \
  --jq '.[] | {id, tags: .metadata.container.tags, created: .created_at}'
```

This needs a token with `read:packages`. Without one, read the digest off the
job summary of the run you want to return to
(Actions → **Nazar Web** → the run → "Record the image").

You can always address an old build by its immutable digest:
`ghcr.io/amel-tech/medaris-nazar-web@sha256:<digest>`.

### 3.2 Re-point the deployment

Read from Coolify through its API on 2026-09-15 (MDRS-86), not assumed: the
`nazar-web` application has build pack `dockerimage`, so Coolify never builds
from git and the GHCR image is exactly what runs.

Configuration and the running container are two different facts, so both are
recorded here:

| | Value |
|---|---|
| Coolify configuration (what the next deploy pulls) | `ghcr.io/amel-tech/medaris-nazar-web:latest` (MDRS-250; it was `ghcr.io/amel-tech/medaris-nazir-web:latest`, set 2026-09-20); health check still off — Next answers `/` with a locale redirect (307/308) and Coolify's check expects 200, so a dedicated health route is needed before it can be enabled |
| Running container | `latest` as pushed by the first `main` run (`sha-5d52210`) — deployed 2026-09-20 through the API, `GET https://nazir-dev.medaris.app/` → 200 after redirects, and the served page and its chunks carry no `localhost` value |
| Rollback value | the previous `sha-<short>` tag of `medaris-nazar-web`; across the MDRS-250 rename, a digest of the old `ghcr.io/amel-tech/medaris-nazir-web` (same env names inside the container, so it runs on the renamed application); before MDRS-86, `ghcr.io/amel-tech/madrasah-frontend-nazir-web:nazir-dev` (last built 2026-06-18) |


`latest` is deliberate: it is the tag every workflow run on the default branch
and every release already moves, so `development` follows `main` without a
tag of its own, and a future `production` environment pins `<semver>` instead.
Path B below is therefore the live path; Path A is what a pinned environment
would use.


**Path A — the service pulls a pinned tag or digest.**
Edit the image reference in the Coolify service configuration to the previous
tag/digest and redeploy from the Coolify UI.
The two fields are **Docker Image** and **Docker Image Tag** on the application's
*General* tab; through the API they are `docker_registry_image_name` and
`docker_registry_image_tag` on `PATCH /api/v1/applications/rcwww0wkosws0g8ks8oks4c4`.

**Path B — the application pulls a moving tag (`latest` for development, `stable` for production).**
The commands below say `latest`; for production substitute `stable` and the
production webhook secret.
Move `latest` back to the old digest, then fire the same webhook the workflow
uses. No rebuild, so the bytes are provably the ones that worked:

```bash
echo "$GHCR_PAT" | docker login ghcr.io -u <your-github-username> --password-stdin

# Re-point :latest at a known-good digest (no rebuild, no re-push of layers).
docker buildx imagetools create \
  --tag ghcr.io/amel-tech/medaris-nazar-web:latest \
  ghcr.io/amel-tech/medaris-nazar-web@sha256:<good-digest>

# Confirm the move landed.
docker buildx imagetools inspect ghcr.io/amel-tech/medaris-nazar-web:latest

# Tell Coolify to pull it. Same request the workflow makes.
curl --fail-with-body --silent --show-error \
     --request POST "$COOLIFY_WEBHOOK" \
     --header "Authorization: Bearer $COOLIFY_DEPLOY_TOKEN"
```

`$COOLIFY_WEBHOOK` is the value of the `NAZAR_WEB_COOLIFY_WEBHOOK` repo secret.
Its value is Coolify's deploy endpoint for this application,
`https://coolify.medaris.net/api/v1/deploy?uuid=rcwww0wkosws0g8ks8oks4c4&force=false` — a
*deploy*, not a restart, so for a `dockerimage` application it re-resolves the
tag before starting the container. **TODO(verify against Coolify):** confirm on
the first MDRS-86 deploy that the digest Coolify runs afterwards is the one the
workflow pushed; until then treat "re-pull" as documented, not measured.

### 3.3 Roll production back

Production pulls `stable`, and every full release leaves an immutable
`<semver>` tag on the digest it shipped. Rolling back is pointing `stable` at
an earlier `<semver>`'s digest, then calling the production webhook. Nothing
is rebuilt.

```bash
echo "$GHCR_PAT" | docker login ghcr.io -u <your-github-username> --password-stdin

IMAGE=ghcr.io/amel-tech/medaris-nazar-web
# The digest of the version to return to (§3.1 lists them).
good=$(docker buildx imagetools inspect "$IMAGE:<previous semver>" --format '{{.Manifest.Digest}}')

docker buildx imagetools create --tag "$IMAGE:stable" "$IMAGE@$good"
# Must print the same digest.
docker buildx imagetools inspect "$IMAGE:stable" --format '{{.Manifest.Digest}}'

# $PROD_COOLIFY_WEBHOOK is the value of the NAZAR_WEB_PROD_COOLIFY_WEBHOOK secret.
curl --fail-with-body --silent --show-error \
     --request POST "$PROD_COOLIFY_WEBHOOK" \
     --header "Authorization: Bearer $COOLIFY_DEPLOY_TOKEN"
```

Leave the `<semver>` tags where they are: they are the rollback points. The
next full release moves `stable` again.

### 3.4 What NOT to do

Do not re-run the old workflow run to roll back. A re-run checks out the same
commit but rebuilds from scratch: base images, `pnpm install` and the app build
all re-resolve, so you get *a* build of that commit, not *the* build that was
running. Re-point the tag or the digest instead.

---

## 4. Verify

```bash
docker run --rm -p 4002:4002 ghcr.io/amel-tech/medaris-nazar-web:<tag>
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:4002/
```

Expect the container log to show `▲ Next.js` and `✓ Ready in …`, and the request
to return **`200` or `307`** — these apps route through next-intl, which
redirects `/` to `/<locale>`, so a 307 is healthy, not a fault. (Measured on a
locally built `apps/landing` image: `Ready in 186ms`, then `HTTP 307`.)

A Next.js app also needs its runtime env; a bare `docker run` without the app's
`.env` can render an error page on a perfectly good image, so treat an
unexpected status as "check env first", not "bad image".

Then confirm the deployed service, not just the image:

* Coolify shows the service healthy and the container restarted within the last
  few minutes. The service answers at `https://nazar-dev.medaris.app`; its logs are on
  the application's *Logs* tab in Coolify, and in `docker logs` on `mdrs1`.
* The running container reports the digest you intended:

```bash
docker buildx imagetools inspect ghcr.io/amel-tech/medaris-nazar-web:latest \
  --format '{{.Manifest.Digest}}'
```

---

## 5. Known blockers

The first three items this section carried (webhook secret unset, image build
unverified in CI, `NEXT_PUBLIC_*` placeholders baked into the bundle) are
closed by MDRS-86 and kept here only as history:

1. **Webhook secret** — `NAZIR_WEB_COOLIFY_WEBHOOK` was set on 2026-09-16; the
   deploy step's guard no longer fires.
2. **Image build in CI** — run `35536080527` (`.github/workflows/nazir-web.yaml`
   on `main` at `5d52210`, 2026-09-20) built, pushed `latest` + `sha-5d52210`
   and called the webhook, all green. Before MDRS-86 this image could not build
   in CI at all (`TS6305`, see the migration record).
3. **`NEXT_PUBLIC_*` placeholders** — MDRS-16 measured a server chunk in the
   built image carrying `NEXT_PUBLIC_TEDRISAT_API_BASE_URL:"http://localhost:3001"` and the other `localhost` values from
   `.env.example`. MDRS-86 removed every `NEXT_PUBLIC_*` key from the app
   instead of passing real values as build args, so there is nothing left to
   inline (§0). Verified at the source (`git grep NEXT_PUBLIC -- '*.ts' '*.tsx'`
   on `main` matches only comments) and on the served page and its referenced
   JS on 2026-09-20; the server chunks of the deployed image were not
   re-inspected.

4. **Order of operations: create the repo secrets BEFORE merging.** The runner
   stage does `rm -f ./apps/nazar/.env`, which is the right call — the
   placeholders are literals such as `NEXTAUTH_SECRET=NEXT_AUTH_SECRET` and
   `KEYCLOAK_CLIENT_SECRET=KEYCLOAK_CLIENT_SECRET`, and a predictable
   session-signing key that silently satisfies validation is worse than a crash.
   But `apps/nazar/env.ts` marks `KEYCLOAK_CLIENT_ID`, `KEYCLOAK_CLIENT_SECRET`,
   `KEYCLOAK_ISSUER`, `NEXTAUTH_URL` and `NEXTAUTH_SECRET` as required, so with
   the `.env` gone and nothing supplied by Coolify, the environment validation
   fails. Measured, not assumed: `docker run` on the built image with no env
   leaves the container in state **`running`** — it does *not* exit — while
   `instrumentation.js` throws and **every page returns HTTP 500**. That is the
   quieter and more dangerous half of the failure: a container that stays `Up`
   satisfies a naive container-status healthcheck, so Coolify can report the
   service green while it serves nothing. (With the full env supplied the same
   image returns HTTP 200, so the image itself is sound.) Sequence it: populate
   the GitHub repo secrets **and** the Coolify service environment from the
   Coolify values first, then merge and deploy. If that cannot happen in one
   step, land the workflow and Dockerfile changes but hold the deploy trigger —
   otherwise the first run after merge takes this frontend down.

**Production (MDRS-87, MDRS-250).** `NAZAR_WEB_PROD_COOLIFY_WEBHOOK` was set on
2026-10-05 and points at the `production` application in §2. That application
was configured for the new name before the first `nazar-web` release
(client `nazar`, `NEXTAUTH_URL=https://nazar.medaris.app`, image
`medaris-nazar-web:stable`), so it has nothing to pull until that release
pushes `stable`. If the secret is ever missing, a release still pushes
`<semver>` + `latest` + `sha-…` + `stable` to GHCR and then the *Deploy to
Coolify* step exits 1 naming that secret; it never falls back to the
development webhook.
