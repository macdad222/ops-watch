# Service inventory and impact context

An optional, local-only lookup adds context **after** classification. It never executes endpoints from configuration. An inventory match is not proof that a service is healthy, that an incident is resolved, or that a customer is affected. The observer cannot mute, downgrade or authorize a notification. The first consumer is live alert cards; digests use identities when available, not guesses from historical titles.

## Install and verify

1. Start from [the fictional example](../examples/inventory.example.json). Keep real data outside Git and out of Docker build contexts. Under the service data mount create `inventory/` with mode 0700 and owner-readable `services.json` and `probes.json` (0600). Ensure the container user can read these files. Publish via temporary files and atomic rename in the same directory. No code reload is necessary for data changes.
2. Give each host a unique ID and verified aliases. Use the literal emitting host and program from telemetry. Verify placement against the service manager, not the old alert title. Aliases are case insensitive. The same program on two machines requires two records. Do not publish network addresses, host identifiers or real snapshots.
3. A service has a stable `id`, `host`, `program`, short display `label`, and operator-assigned `tier` (`critical` or `standard`). Labels are visible in cards, so use descriptive display names, not secrets or addresses. `depends` lists upstream service IDs. `pool` lists two or more independently probed service IDs, primary first. Use only verified relationships. A dependency that shares a host is not automatically a failover route.
4. Set `verifiedAt` to the UTC time when the placements were actually checked. Future dates and records older than 30 days disable enrichment. Recheck after moves or role changes. Reject duplicate aliases, duplicate placements, cycles and missing dependency IDs. Missing or invalid settings do not stop triage.
5. Optional planned work: `{"service":"spare","start":"2026-12-15T08:00:00Z","end":"2026-12-15T10:00:00Z"}` in `maintenance`. Use explicit offsets. Intervals are start-inclusive, end-exclusive, no more than 24 hours. This only annotates matching cards. No real maintenance window is set by the example.

## Health and fallback

A trusted local publisher should emit only service IDs with boolean `ok` and observation time `at` (Unix milliseconds). Example: `{"main":{"ok":true,"at":1797076800000},"spare":{"ok":false,"at":1797076800000}}`. Supply fresh times; never refresh the timestamp on cached data. Do not include requests or raw responses. Missing, future, malformed or older-than-180-second observations mean **unknown**, not down. Pool states:

| State | Reading |
|---|---|
| redundant | All backend probes passed |
| reduced-redundancy | Primary passed; at least one backup failed |
| using-fallback | Primary failed and at least one alternative passed; not proof of a specific request route |
| all-probes-failed | No passing backend; verify actual impact |
| unknown | At least one input is not usable |

Impact is evaluated at annotation time, not at the original event time. A direct dependent is only potentially affected. A backend pool may be shown on a transitive dependency. Mixed-service cards and ambiguous hosts are not enriched. Service priority is not incident severity. No inventory fields are added to the model input by the annotation step.

## Operations

Run `node health.mjs --dry` to inspect stale inventory, possible moves and degraded pools. Inspect `data/service-coverage.json` for the last live cycle: matched, missingIdentity, possibleMove and unmapped counts, measured per cluster, not per card or device. A known program at an unrecognized placement is a review candidate, not authorization to update the map. Observe multiple cycles and compare registry and probe freshness before declaring coverage. Keep the coverage file private.

To roll back enrichment, move the two inventory files into private recovery storage, then confirm normal triage. The next cycle reads no inventory; earlier coverage files may still exist, so check timestamps. Do not remove incident state or replay production notifications. Test offline as described in [the rollout guide](RELIABILITY-ROLLOUT.md); include `examples/` with `test/` in an isolated runtime test.
