# Changelog

All notable changes to this project are documented in this file. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning follows SemVer, where metric names, metric labels, and environment variable names are the project's versioned public API — not the TypeScript types. `Added`/`Changed`/`Fixed` describe the application itself; vulnerability fixes to the shipped image or dependencies go under `Security`, and changes to CI, the release pipeline, and other repository processes go under `CI`.

## [Unreleased]

## [0.5.0] - 2026-12-02

### Added

- `ftd_ravpn_certificate_expiry_timestamp_seconds{device_uid,device_name}` (SCC): expiry of the Secure Client certificate on remote-access VPN headends, from the device inventory the exporter already polls. Absent for devices that are not RA VPN headends. Dashboard: a new "RA VPN certificate expiry" panel. Alerts: `FtdRaVpnCertificateExpiringSoon` (under 30 days, warning) and `FtdRaVpnCertificateExpiryImminent` (under 7 days or expired, critical).
- Dashboard, VPN row: "Tunnels configured / up / down / unknown" stats counting distinct tunnels (a tunnel between two managed devices is one tunnel, not two; down if either end is down, up only if every end is up), and an "S2S tunnels per device" table with per-device-end counts for identified devices.

### Changed

- `ftd_certificate_status_info` gains a `status="not_available"` value (a certificate component that applies but whose expiry could not be read, seen on PKCS12 enrollments). It carries no `ftd_certificate_expiry_timestamp_seconds` series. Previously each such component raised a certificate parse error on every poll and was not exported.
- `interface_type` recognizes `Internal-Control` and `Internal-Data` (seen on hardware appliances); they no longer increment `ftd_exporter_unknown_enum_total` on every poll.
- SCC health entries with an absent, empty or whitespace-only `deviceName` (tunnel-only entries that SCC cannot resolve to any device) are now reported with `device_name="<unknown>"` instead of being dropped as a parse error on every poll, so their tunnels are counted. Two entries with an identical `(deviceUid, deviceName)` now keep the first and report the rest as a parse error instead of silently overwriting each other.

### Fixed

- SCC device inventory is now paged (`limit=200`, following `offset`/`count`). It previously sent no `limit`, so Cisco's default of 50 applied: a tenant with more than 50 devices of any type silently lost the rest from every inventory-derived series and from the certificate join. A malformed or failing page on any page keeps the previous complete list rather than banking a truncated one.
- SCC certificate join key: reads `deviceRecordOnFmc.uid`, falling back to the now-deprecated `uidOnFmc`.
- Two enrolled certificates colliding on one `(cert_name, cert_type)` label set now keep the one with a readable expiry rather than whichever came first.
- Dashboard: "S2S tunnels down" (overview) showed "No VPN data" instead of 0 whenever tunnels existed but none were down, so a healthy VPN fleet looked identical to one with no VPN. It now returns a real 0.
- A `SIGTERM`/`SIGINT` arriving just as the metrics port binds now runs the graceful shutdown (exit 0) instead of killing the process outright. Signal handlers are now installed before the server starts, not after.

### Security

- The runtime image applies Debian security updates (`apt-get upgrade`) at build time, so fixes no longer wait for the `node:slim` base to be rebuilt upstream. This closes the open `libzstd1`, `login.defs` and `passwd` findings in images built from the first release that includes it; the monthly rebuild builds the latest release's own source, so earlier releases are unaffected.

### CI

- Workflows follow least privilege: top-level `contents: read` with write scopes only on the jobs that need them, a timeout on every job, and no `${{ }}` expressions inside `run:` scripts.
- `release.yml` and `rebuild.yml` share a concurrency group so a tag push and the monthly rebuild never write the moving tags concurrently.
- The monthly rebuild follows the latest published GitHub Release rather than the highest git tag, so a tag whose release failed verification or was cancelled is never rebuilt and pushed to `latest`, and pre-release tags are ignored. It now also generates and attests an SBOM, as release builds already did.
- The CHANGELOG-section check runs before the image is built and pushed, not after, matches the version literally, and prints its error message.
- Trivy SARIF uploads and the tracking-issue count are limited to HIGH and CRITICAL findings. The monthly rebuild smoke-tests the image (`--version` and baked-in commit) before republishing the moving tags, records the release tag's commit rather than `main`'s, and is scanned by digest straight after; an independent mid-month scan of `latest` remains as the backstop.
- `npm run pack:check` (the package-allowlist tripwire) runs on every pull request.
- A monthly full-history gitleaks scan (`secrets.yml`). CodeQL default setup is enabled for the repository. SECURITY.md describes how the project looks for problems, and what provenance moving tags carry.
- `alerts/ftd-health.test.yaml` gains `promql_expr_test` cases for the dashboard's tunnel-count expressions, generated from the dashboard and guarded against drift by a unit test.

## [0.4.3] - 2026-10-26

### Security

- `undici` 8.12.3 (from 8.12.1, which `0.4.2` shipped): fixes GHSA-4qv8-2p9j-2685 (EventSource parser unbounded memory), GHSA-f72v-6w45-q472 (SRI bypass), and GHSA-xjj6-f33q-929c (unhandled error on excessive content-encodings).
- The runtime image no longer contains npm, npx, corepack, or yarn. They were only needed for the build-time production install, and npm's own bundled dependency tree carried 13 fixable Trivy findings (`brace-expansion`, `ip-address`, `postcss-selector-parser`, npm's bundled `undici`). `node` and `/bin/sh` remain.

### Changed

- Dependency refresh within existing ranges: `@biomejs/biome` 2.6.3 (its new Markdown formatter is disabled in `biome.json`, keeping docs formatting unchanged), `@opentelemetry/api` 1.10.0 (via `prom-client`), and dev-only transitive updates.
- CI: `actions/setup-node` 7.1.0, `docker/login-action` and `github/codeql-action/upload-sarif` minor/patch bumps.

## [0.4.2] - 2026-10-26

### Security

- Published image rebuilt on Node.js 26.12.1 (the 2026-10-21 Node security release: Brotli decoder out-of-bounds write CVE-2026-111497, plus TLS hostname-verification fixes CVE-2026-105483/-106069/-106072). The `0.4.1` image shipped Node 26.11.1. No application code change. Standalone installs should run Node.js 24.22.1+ or 26.12.1+.

### Changed

- CI: single-version jobs (lint, unit, audit, release verify, etc.) now run on Node 26, matching the published image's runtime. The OS matrix still covers Node 24 and current.

## [0.4.1] - 2026-10-14

### Changed

- Dependency refresh within existing ranges: `@biomejs/biome` 2.5.15, `@types/node` 26.6.5, `undici` 8.12.1 (includes the fix for the WebSocket `permessage-deflate` denial-of-service advisory GHSA-3wwx-pv8p-q78v).
- CI: the DCO sign-off check now exempts commits authored by Dependabot.
- Internal cleanup of unused exports; no change to the metric surface, labels, or environment variables.

## [0.4.0] - 2026-09-14

### Added

- Remaining SCC device-inventory fields (**SCC only**, same `GET /v1/inventory/devices` request `ftd_device_info`/`ftd_device_connectivity_up` already polls, zero extra cost): new `ftd_device_status_info` (`config_state`/`conflict_detection_state`/`license_status`/`compliance_status`); new `ftd_device_ha_role_info` (one series per HA node, `role="active|standby|unknown"`, `node_type="primary|secondary"` — the join key back to `ftd_ha_node_info` — keyed by `node_name` since HA peers share both `device_uid` and `device_name` on this endpoint). See [DESIGN.md §4.6.3](docs/DESIGN.md#463-remaining-device-inventory-fields-scc-only).

### Changed

- `ftd_device_info` gained `software_version`/`serial`/`performance_tier` labels — an additive change to an existing metric's identity, not a new metric (see DESIGN.md §13's semver policy, clarified in this release to spell out that case explicitly).

### Fixed

- DESIGN.md's scope table had guessed four version-field names (`snortVersion`/`vdbVersion`/`geoDbVersion`/`sruVersion`) for this same endpoint; a live check found two don't exist anywhere and two exist but on a different, fleet-scoped endpoint (`GET /v1/inventory/managers`) — not modeled in this release, corrected in the doc instead of shipped as a guess.

## [0.3.0] - 2026-08-25

### Added

- `scripts/demo-metrics-server.ts`: fabricates a full-coverage synthetic fleet through the real collector code, kept in-repo for regenerating dashboard screenshots (e.g. `dashboards/ftd-health-dashboard.png`, added alongside it).
- Smart License status (`ftd_license_registration_info`, `ftd_license_authorization_info`, `ftd_license_eval_used`, `ftd_license_eval_expires_in_days`, `ftd_license_last_synchronized_timestamp_seconds`, `ftd_license_last_renewed_timestamp_seconds`) on **both backends**, fleet/manager-scoped — the upstream response carries no device identifier at all. `SCC_LICENSE_POLL_INTERVAL_SECONDS`/`FMC_LICENSE_POLL_INTERVAL_SECONDS` (default 3600s).
- Certificate status (`ftd_certificate_expiry_timestamp_seconds`, `ftd_certificate_status_info`) on **both backends**, per enrolled certificate's CA/identity component. `SCC_CERTIFICATE_POLL_INTERVAL_SECONDS`/`FMC_CERTIFICATE_POLL_INTERVAL_SECONDS` (default 3600s).
- `ftd_exporter_license_errors_total`/`ftd_exporter_certificate_errors_total` self-metrics.

### Fixed

- Dashboard "Per-device summary" panel (id 12) used the `joinByField` transform across 6 instant-query targets; `joinByField` assumes one frame per target, but Prometheus's datasource returns one frame *per series* for an instant query, so any target matching more than one device collapsed the whole join to a single bogus row — reproducible on nearly every real fleet. First fixed by switching to `merge`, then found (see next entry) that `merge` alone doesn't fully solve this shape either.
- Five dashboard table panels — "Per-device summary" (id 12), "Current HA role" (id 30), "Interface inventory", "Exporter build info", and "S2S tunnels not up" — were broken by `merge`'s real behavior: it concatenates same-shaped frames into rows but never promotes a Prometheus series' labels to table fields, so `organize`'s label-keyed renames matched nothing. Fixed per panel shape (`labelsToFields` alone, `labelsToFields`+`merge`, or `joinByLabels` pivoting on `__name__` with a PromQL-level `group_left`/`max by(...)` normalization where target label schemas differed); "Per-device summary" also dropped its HA columns entirely rather than force the same asymmetric-schema join a second time. Found live against a real Grafana 13.1.3 instance during the Stage 16 soak test. Adversarial review caught two more real bugs before this shipped: a `sum by(...)` that would silently add two scrape targets' values together under a multi-exporter overlap, and a `group_left` match list missing `job`/`instance` that would hard-error the whole panel under the same overlap. Added a regression test guarding the root cause generically (`test/unit/dashboard-and-alerts.test.ts`: every use of `merge` must be preceded by `labelsToFields`). Full writeup in [DESIGN.md §14.15](docs/DESIGN.md).
- Certificate-expiry field names/endpoint corrected before shipping, based on a live check against both backends rather than the original guess.
- Adversarial review found and fixed 9 issues before merge: degenerate license/certificate refreshes were treated as successful instead of failures on both backends, SCC's domain-UUID lookup bypassed the shared rate-limit guard, FMC's license/certificate refresh wasn't actually protected the way a comment claimed, duplicate certificates could silently overwrite each other, timestamp parsing accepted invalid calendar dates, and a couple of smaller enum/metric-exposition edge cases.

### Changed

- DESIGN.md §2.3: two narrow extension interfaces (`LicenseStatusBackend`, `DeviceCertificatesBackend`) added alongside the existing SCC-only `SccHealthBackend` pattern, since both new capabilities are implemented on both backends — `HealthBackend` itself stays untouched.
- `DeviceInventoryEntry` (SCC device inventory) gained `uidOnFmc`, live-confirmed to be `devices/certificates`' join key on SCC — a *third* device identifier distinct from both `/health/metrics`'s `deviceUid` and this same endpoint's own `uid`.

## [0.2.0] - 2026-08-11

### Added

- `dashboards/ftd-health.json`: a generated Grafana dashboard (37 panels across 8 rows, exporter health first) covering both backends' full metric surface.
- `alerts/ftd-health.yaml`: 14 Prometheus alert rules across 8 groups, with `alerts/ftd-health.test.yaml` promtool unit tests covering every rule in both directions. `FtdExporterAbsent` is built on Prometheus's own `up{job="ftd-metrics"}` rather than an `ftd_*` series, so it still fires once the exporter process itself has died and every other rule has gone silent.
- `docs/DASHBOARDS_AND_ALERTS.md` documenting both, and the import/provisioning steps for Grafana and Prometheus.
- `ftd_device_info`/`ftd_device_connectivity_up` (SCC only), sourced from SCC's device inventory on its own poll cadence (`SCC_INVENTORY_POLL_INTERVAL_SECONDS`, default 300s) — closes the gap where a device SCC reports as fully `UNREACHABLE` was silently absent from every other `ftd_*` metric.
- `FtdDeviceUnreachable` alert and two dashboard stat panels ("Devices in SCC inventory", "Devices unreachable") built on the metrics above.
- `ftd_exporter_scc_inventory_errors_total` self-metric.
- `interface_type` now goes through a recognize-or-flag diagnostic path (`ftd_exporter_unknown_enum_total`) for an unrecognized value, without ever changing what is actually rendered (DESIGN.md §4.4's carve-out for this field).

### Fixed

- The "Devices with an unhealthy signal" dashboard panel undercounted distinct devices via `count by (device_uid)` alone — silently wrong once two nodes of an SCC HA pair (which share one `device_uid`, confirmed live) breach different thresholds at once. Fixed to `count by (device_uid, device_name)`.
- The named-interface alert filter (`FtdInterfaceDown`/`FtdInterfaceErrors`) could suppress a genuinely-down named interface on one SCC HA peer because of an unnamed interface at the same hardware id on the other peer — the two peers share one `device_uid`. Fixed by adding `device_name` to the filter's match/fold label lists.

### Changed

- `haHealthMetrics` is no longer documented as experimental on the SCC backend — validated against a real HA pair (2026-08-11). Remains experimental on FMC.
- DESIGN.md's framing of `device_uid` as a stable per-device join key is corrected for the SCC HA case: both peers share one `device_uid`, distinguished only by `device_name` (§14.14).

## [0.1.0] - 2026-08-07

Pre-1.0 (`0.x`) — see [docs/RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md) for the remaining items before a 1.0 cut.

### Added

- Standalone (npm/Node.js), Docker, and Kubernetes deployment paths, all three live-verified against a real SCC tenant.
- Two backends: Security Cloud Control (SCC/cdFMC) and standalone on-prem FMC.
- `ftd_*` device health metrics (CPU, memory, disk, interfaces; chassis/HA/RA VPN/S2S experimental on both backends) and `ftd_exporter_*` self-observability metrics.
- `--dump-raw` capture mode for contributing sanitized fixtures.
- Repository hygiene: CI (OS/Node matrix, secret scanning, `npm audit`, no-native-addons check), release automation (GHCR multi-arch image with provenance/SBOM, npm publish with provenance), Dependabot, monthly base-image rebuild and vulnerability scan.

### Experimental

- Chassis, HA, and RA VPN/S2S VPN metric groups on both backends — field names may change in a minor release until validated against real hardware/configurations.

[Unreleased]: https://github.com/apilbeam101/ftd-metrics-exporter/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/apilbeam101/ftd-metrics-exporter/compare/v0.4.3...v0.5.0
[0.4.3]: https://github.com/apilbeam101/ftd-metrics-exporter/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/apilbeam101/ftd-metrics-exporter/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/apilbeam101/ftd-metrics-exporter/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/apilbeam101/ftd-metrics-exporter/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/apilbeam101/ftd-metrics-exporter/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/apilbeam101/ftd-metrics-exporter/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/apilbeam101/ftd-metrics-exporter/releases/tag/v0.1.0
