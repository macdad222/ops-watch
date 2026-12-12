# Incident tracking: observer mode

The production triage decision remains authoritative. `incidents.mjs` receives the proposed live items **before** the existing mute, cooldown, rating and delivery steps. It records a parallel history; it never authorizes, drops, delays or sends a message. V2 model shadowing is a separate feature. Neither classifier agreement nor repeated signatures establish ground truth.

## What to expect

- One fingerprint per source + host + program + signature. Raw samples and account identifiers are not copied into the incident history. Missing host, program or signature prevents correlation; it does not block normal delivery.
- First observation opens a new stable ID. Repeats update time and count. Increased severity and relapse during recovery escalate. A continuing episode comes up for review after 12 hours. A gap over 6 hours starts another episode, **not** a recovery declaration. P0 observations always produce an urgent shadow action.
- `transition(records,id,'ack',at)` and `transition(records,id,'healthy',at)` are reducer interfaces, not connected to Telegram or real service probes. Two positive observations at least one minute apart are required for resolution. Old timestamps are rejected. No automatic recovery notices or incident-level suppression are active.
- Single writer per directory. `data/incidents-shadow.json` is replaced atomically and keeps at most 10,000 recent fingerprints, aged out after seven days. `active` counts retained records, not confirmed outages. `data/incident-transitions.jsonl` rolls at 16 MiB with one prior generation. Snapshot and history are not an atomic pair. `unkeyed` includes ignored duplicate or late observations.
- Use `OPSWATCH_INCIDENT_SHADOW=0` at the service boundary to stop observation. Never interpret a missing or failed observer as an all-clear. Look for `incidentShadow.failed` in triage output.

## Replay without production access

Use a private JSONL file sorted oldest first. One record per previously sent card. Hash the service + host identity consistently; keep only time, key, signature and level. Do not commit real input or output.

```json
{"ts":"2026-01-03T07:00:00Z","key":"fixture-a","items":[{"sig":"demo","level":"P1"}]}
{"ts":"2026-01-03T11:05:00Z","key":"fixture-a","items":[{"sig":"demo","level":"P1"}]}
```

```sh
node incidents.mjs --replay /path/to/private-fixture.jsonl
```

Expected for the example: two cards, one repeat-only, one new or changed. `quiet` counts cards inside the time window, not messages eligible to silence. A card with one new signature is not repeat-only. Previously delivered traffic omits the suppressed stream and can use older names. Do not translate these numbers directly into expected savings.

## Release gates for future notification changes

Review at least a week of paired observations, emergencies, escalations, relapses, false merges, missing identities and user labels. Separately validate positive probes and acknowledgement ownership. Require a human decision before switching from observation to incident-driven delivery. Preserve receipts and existing emergency behavior throughout.
