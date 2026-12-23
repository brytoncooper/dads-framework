# npm release

The **Prepare npm release artifacts** workflow (`release-artifacts.yml`) on the public repository builds, tests, signs, and optionally publishes the exact release tarballs. It holds no npm token. Its publish job proves its GitHub identity to npm through trusted publishing (OIDC), so a release needs no staging and no 2FA prompts after the [one-time setup](#set-up-trusted-publishing).

## Release scopes

The `scope` input selects a release track. The testing packages have their own version, so either track can ship without republishing the other:

- **`framework` (18 packages):** every framework package, versioned by root `package.json`. It skips the seven native Rust builds. Its adoption proof installs the testing packages from npm at the version in `packages/testing/core/package.json`, so that version must already be published. Use this scope when only the framework version changed.
- **`testing` (13 packages):** `@dads-framework/testing`, its five companion packages (`@dads-framework/path-aliases`, `@dads-framework/testing-dst`, `@dads-framework/testing-esbuild`, `@dads-framework/testing-eslint`, `@dads-framework/testing-nx`), and the seven `@dads-framework/testing-native-*` packages, versioned by `packages/testing/core/package.json`. Wave 1 is the seven native binary packages plus the four standalone companions; Wave 2 is `@dads-framework/testing`; Wave 3 is `@dads-framework/testing-nx`.
- **`all` (31 packages):** both tracks. Use it to publish only when both versions changed. The Windows native build is not byte-reproducible, so rebuilding a testing version that is already on npm produces a different digest and the publish job refuses the whole release.

## Publish a release

1. Confirm that every package in the scope has a trusted publisher that has not expired. The first release of each package needs the [one-time setup](#set-up-trusted-publishing) within the two days before it.
2. Run **Prepare npm release artifacts** from `main` with the scope and **publish** selected, or from a terminal:

```bash
gh workflow run release-artifacts.yml --repo brytoncooper/dads-framework --ref main -f scope=framework -f publish=true
```

3. Approve the **`release`** environment deployment gate in the GitHub Actions run when the `publish` job pauses for review.

With `publish` off, which is the default, the workflow stops after signing without waiting on the `release` environment and leaves npm untouched.

The publish job runs `scripts/release/publish-oidc.mjs`, which:

- verifies every tarball and provenance bundle against `release.json`;
- reads every package from npm before publishing any. An exact version with the same integrity and provenance is skipped. A different integrity, missing provenance, or an unreadable answer stops the release with nothing published;
- publishes the missing packages one dependency wave at a time, with the provenance bundle from the signing job and the `latest` tag;
- waits for npm to serve each package with matching integrity and provenance before it starts the next wave.

### Recover a failed publish

Use **Re-run failed jobs** on the same run. The publish job reuses the archives that run already signed, skips what npm has, and resumes. Do not use **Re-run all jobs** or start a new run after some packages have been published, because a rebuilt archive can differ from the published one. If a failure happened before anything was published, a complete new run is fine.

To see what a downloaded release would do, check out its commit and add `--dry-run`. It verifies the archives and reads npm, but publishes nothing:

```bash
node scripts/release/publish-oidc.mjs "$release_dir" "$npm_release" --dry-run
```

[Verify the archives](#prepare-and-verify-the-archives) shows how to set both variables.

### Check the published release

Complete a clean registry install, run `npm audit signatures` in it, and run the commands for the packages that shipped:

- `testing` or `all`: `npx --yes --package @dads-framework/testing@<testing-version> dad-test --help`
- `framework` or `all`: `npx --yes --package @dads-framework/toolbox@<version> dad --help` and `npx --yes create-dads@<version> --help`

## Set up trusted publishing

Each package needs one trusted publisher, and the package must already exist on npm. npm expires a new trusted publisher that has not completed a publish within two days, so register only the scope you are about to release. The first successful publish makes it permanent.

From a checkout of `main`, in an interactive terminal, signed in to npm as a maintainer with 2FA enabled:

```bash
tooling=$(mktemp -d)
npm install --prefix "$tooling" --registry=https://registry.npmjs.org/ --ignore-scripts --no-audit --no-fund --save-exact npm@11.21.2
node scripts/release/configure-npm-trust.mjs "$tooling/node_modules/npm" --scope framework
```

Use `--scope testing` or `--scope all` to match the release. When npm opens its 2FA page, select the option to skip two-factor authentication for the next five minutes. Add `--dry-run` to validate the settings without signing in or changing anything.

The script registers the repository `brytoncooper/dads-framework`, the workflow filename `release-artifacts.yml`, the protected GitHub environment `release`, and permission to run `npm publish`. It waits two seconds between npm calls, as npm recommends; `--delay-ms` changes that. Running it again is safe: it skips packages that already have this publisher and never replaces a different one.

npm does not report whether a publisher has expired. If a skipped package was registered more than two days ago and never published this way, revoke it with `node "$tooling/node_modules/npm/bin/npm-cli.js" trust revoke <package> --id=<id>` and run the script again.

Because every trusted publisher is bound to the protected `release` environment, GitHub enforces the `main` branch deployment policy and required reviewer approval before issuing the OIDC token npm exchanges for publishing. Changing the environment name in `.github/workflows/release-artifacts.yml` requires revoking and recreating every trusted publisher.

[npm trust](https://docs.npmjs.com/cli/v11/commands/npm-trust/) · [Trusted publishing](https://docs.npmjs.com/trusted-publishers/)

## Fallback: stage and approve by hand

Use this path when trusted publishing is unavailable. It publishes the same signed archives from a maintainer's workstation.

### Prepare and verify the archives

1. Run **Prepare npm release artifacts** from `main` with the scope to release and **publish** off. Use the complete workflow when retrying so every artifact comes from the same run attempt.
2. Download only the `dads-npm-release-<scope>-<commit>-<attempt>` artifact from a successful run. Keep every tarball and Sigstore bundle listed in `release.json` together with the manifest. Check out that public commit on the operator's workstation.
3. Use Node 24 and npm 11.21.2. From the release commit's checkout, set
   `release_dir` to the absolute path of the extracted artifact directory
   containing `release.json`. Verify the contents and provenance before
   using the archive filenames in npm commands (`sign-release.mjs verify` reads
   `scope` from `release.json` and verifies the exact inventory for that scope).

```bash
tooling=$(mktemp -d)
npm install --prefix "$tooling" --registry=https://registry.npmjs.org/ --ignore-scripts --no-audit --no-fund --save-exact npm@11.21.2
npm_release="$tooling/node_modules/npm"
node scripts/release/sign-release.mjs verify "$release_dir" "$npm_release"
node "$npm_release/bin/npm-cli.js" whoami --registry=https://registry.npmjs.org/
```

Use the npm session of an organization maintainer with publish rights. Complete authentication on that workstation.

### Stage and approve

For each entry, use the `filename` and `provenance` paths in `release.json`. Run the npm commands from the release artifact directory. Stay within this exact inventory and use the explicit `latest` tag for stable releases.

```bash
node "$npm_release/bin/npm-cli.js" stage publish "./$filename" \
  --provenance-file="./$provenance" --access public --tag latest \
  --registry=https://registry.npmjs.org/ --ignore-scripts --json
```

Retain each returned stage ID. Review each package name, version, tag and checksum before approving with 2FA. Use the numbered dependency waves in the manifest when approving. Finish publishing and checking one wave before approving the next.

#### Resume safely

- Check `npm view "$package@$version" dist --prefer-online --json`. A published version must match the manifest's SHA-512 integrity and carry provenance. An exact match can be skipped. Stop on a different digest, missing provenance, unexpected version or permission/network error.
- For a confirmed absent version, check `npm stage list "$package" --json`. Use `npm stage view "$stage_id" --json` to confirm the target and tag. Run `npm stage download "$stage_id"` from a clean temporary directory and compare that tarball's SHA-512 to the manifest. Resume the matched pending stage and stop on mismatches. Stage only missing entries.
- On npmjs.com, batch approval can cover up to 100 staged versions with one 2FA challenge when available. Approvals within a batch can succeed independently. Refresh the staging and registry views after each batch and reconcile before retrying. For individual approval use `npm stage approve "$stage_id"`.
- After publishing, read `dist.integrity` and `dist.attestations` again and compare to the manifest and expected GitHub workflow, commit and run. Then [check the published release](#check-the-published-release).
