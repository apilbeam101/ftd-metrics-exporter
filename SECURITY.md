# Security policy

## Reporting a vulnerability

Report suspected vulnerabilities privately via [GitHub Security Advisories](https://github.com/apilbeam101/ftd-metrics-exporter/security/advisories/new) for this repository. Do not open a public issue for a suspected vulnerability.

Given this exporter handles Cisco FMC/SCC credentials, please include:

- The affected version (`ftd_exporter_build_info` metric, or the image/npm tag).
- Whether the finding is in the exporter's own code, a runtime dependency (`prom-client`, `undici`), or the base container image — see "Container image CVEs" below, since the last category has a different, non-code response.
- **Redacted** logs or config only — see the README's troubleshooting section for how to redact before sharing.

## Supported versions

Pre-1.0 (`0.x`): only the most recently published minor version receives fixes, matching the project's rapid pre-1.0 iteration pace. Once 1.0 ships, this section will be updated with the supported major/minor lines.

## Container image CVEs (base image, not source code)

`node:26-slim` (Debian-based) is the runtime base for the published image. A CVE reported against a Debian package in the image is **not** a defect in this project's source and is not addressed by a source-code fix — it's addressed by rebuilding against a patched base image. Policy:

- **The published image is rebuilt monthly** (1st of the month, `.github/workflows/rebuild.yml`), picking up whatever Debian security patches have landed in `node:26-slim` since the previous rebuild. The Dockerfile also runs `apt-get upgrade` in the runtime stage, so a Debian security fix is applied when an image is built even if `node:26-slim` itself has not been rebuilt upstream yet. The monthly rebuild builds the latest *release tag's* source, so this takes effect for images built from the first release that includes the `apt-get upgrade` layer onward; a rebuild of an earlier release still uses that release's own Dockerfile.
- **Only the moving tags are rebuilt and republished**: `latest`, the major tag (e.g. `1`), and the minor tag (e.g. `1.2`). **Exact-version tags (e.g. `1.2.3`) are never overwritten** — pinning an exact version is a genuine immutability guarantee, not just a convention. If you need the latest base-image patches without waiting for the next source release, pin the minor or major tag instead of an exact version.
- **The published image is scanned after every rebuild, and again mid-month** (`.github/workflows/scan.yml`). `rebuild.yml` smoke-tests the rebuilt image before pushing, then scans the exact digest it pushed; an independent run on the 15th scans `latest`. Only **fixable** high/critical findings are reported — a finding with no fixed package available can't be resolved by a rebuild or a release — with results posted to this repository's Security tab and a tracking issue opened, updated, or closed to match. The mid-month run is what surfaces a rebuild that silently stopped running (scheduled workflows in a public GitHub repo are auto-disabled after 60 days of no repository activity), and catches an advisory severe enough to warrant an out-of-band rebuild rather than waiting for the 1st.
- **The Docker Hub mirror, if you pull from it, is published at release time only and is not rebuilt monthly.** Use GHCR (`ghcr.io/apilbeam101/ftd-metrics-exporter`) for images that carry the rebuilt base-image patches.
- **The rebuild refreshes the base image only, not npm dependencies.** It builds the latest release tag's source and lockfile, so a fixable finding in an npm package needs a source release.
- **A Node.js runtime security release** is handled with a patch release rather than waiting for the next monthly rebuild, so a fresh exact-version tag carries the fixed runtime (existing exact-version tags stay on the runtime they were built with). The Dockerfile deliberately tracks the floating `node:26`/`node:26-slim` tags, so this needs no Dockerfile change, only a rebuild.
- **A CVE affecting only the build stage** (the `node:26` builder, which never ships — see the Dockerfile) is not a runtime exposure and is not tracked here.

This means: at any point in time, a published image can be carrying an unpatched Debian advisory for up to roughly a month between rebuilds (a fix only reaches an image on its next rebuild, whether that is the monthly one or an out-of-band one). If that window is unacceptable for your deployment, rebuild the image yourself from source against a current base image rather than relying solely on the published schedule.

## How the project looks for problems

- **Dependabot** tracks npm dependencies, the Dockerfile base images, and GitHub Actions versions.
- **Trivy image scans** run after every monthly rebuild and again mid-month (`.github/workflows/scan.yml`), as described above.
- **gitleaks** scans for committed secrets on each push to `main` and each pull request (the pushed or proposed commit range), plus a full-history scan monthly (`.github/workflows/secrets.yml`).
- **CodeQL default setup** is used for code scanning of the repository's source.

## Provenance and verification

Published images carry build provenance and an SBOM attestation, both for release builds (`release.yml`) and for the monthly rebuilds that re-point the moving tags (`rebuild.yml`). Exact-version tags carry the attestations from their original release build. The SBOM is generated against the multi-arch image digest and covers whichever platform the SBOM tool resolves. Provenance on an exact-version tag identifies the release run for that tag. Provenance on a moving tag (`latest`, the major or minor tag) identifies the monthly rebuild run (`rebuild.yml` at `refs/heads/main`), not the release tag; the source commit actually built is recorded in the image itself (`FTD_EXPORTER_COMMIT`, exposed as `ftd_exporter_build_info`). So verify a moving tag without pinning `--source-ref` to the release tag. Verify what you're running with:

```
gh attestation verify oci://ghcr.io/apilbeam101/ftd-metrics-exporter:<tag> -R apilbeam101/ftd-metrics-exporter
```

npm publishing is currently disabled; when it is enabled the package is published with `npm publish --provenance`.

## Dependency hygiene

- Two runtime dependencies (`prom-client`, `undici`), tracked by Dependabot and `npm audit` in CI.
- `package-lock.json` is committed; CI and the published image both use `npm ci` exclusively.
- No `postinstall`/`preinstall` lifecycle scripts in the published package — installing with `--ignore-scripts` should work identically.
- No live-credential CI job exists or will be added — live verification against a real SCC/FMC is a manual maintainer step recorded in [docs/RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md), never automated.
