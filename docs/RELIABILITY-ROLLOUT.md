# Reliability runbook

## Before rollout

Back up the active source, deployment descriptor, runtime settings and image ID on the service owner. Verify the archive. Use a separate worktree for publication. Never stage runtime data, private inventory, credentials, raw events or replay fixtures. Ignore rules are not retroactive; untracking a file does not remove it from earlier revisions.

From the standalone checkout, Node 24 and Python 3:

```sh
OPSWATCH_DISABLE_QWEN=1 node --import ./test/offline.mjs --test test/*.test.mjs
python3 -B -m unittest discover -s test -p 'test_*.py'
```

Leave `OPSWATCH_CONTRACT` unset. The offline bootstrap supplies a no-network adapter for the separately provisioned JEV dependency. Do not use it in production. The runtime build expects a reviewed `jev-gate.mjs` in the build context. Prefer a clean build directory with only reviewed runtime files and no service state. Never use a test send as a health probe.

## Delivery contract

- Evaluate `quiet_hours_ct` in America/Chicago. Start inclusive, end exclusive, including midnight crossings. Quiet cards use silent Telegram delivery, not deletion or digest-only routing. Emergencies and the two explicit watchdog exceptions keep normal priority. Other channels and phone settings are outside this contract. Daily digest remains deferred during quiet hours, including manual force. Health failures send silently during quiet hours; healthy heartbeats wait.
- P0 precedes the card volume cap. Failed sends and missing card receipts are queued without advancing repeat state. Check `sendFailed` and triage failure markers. Verify Telegram receipts separately from process success; an accepted message ID does not prove someone read it.
- Use `names_by_host[host][program]` for host-specific labels. Unknown model hosts receive a neutral title. Use `origin_labels[hostname]` only for explicitly mapped destinations. A connection error alone does not establish a user-visible outage.

## Storage and self-health

The build adapter relocates the decision writer into `data/decisions-active.jsonl`. Use the directory mount; binding the writer's file itself prevents rename-based rotation. Preserve the legacy ledger as restricted history. Readers of the old path must migrate. Active file rotates before the next append at 64 MiB. The previous generation may be pruned by normal retention. Health flags growth past 65 MiB. Recheck this mapping if the upstream client changes.

Run `node health.mjs --dry` to inspect without sending. A new drop or stale collector requires investigation. A legacy error is historical only after 15 consistent samples with increasing successful sends and no new drops over 10–20 minutes. New shipper code clears stale errors on a nonempty successful batch, never an empty poll. UDP send counts are not end-to-end acknowledgments; confirm arrival independently. Inspect the latest marker for each stage, not only the last successful stage.

## Rollback

Confirm the intended image and host directory, then restore the saved image and compose definition together. Restore only the reviewed application files, not data volumes. Keep the current event offset, feedback and both ledger generations. Check receiver ingress, a complete triage cycle, digest schedule, and `health.mjs --dry`. Restore collector code separately if needed. Collector restarts can skip local lines written during the gap. Do not expand alert suppression to hide a failed rollout.
