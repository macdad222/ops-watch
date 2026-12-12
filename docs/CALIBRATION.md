# Advisory calibration

V1 remains responsible for live alerts. The shadow evaluator cannot suppress or send a notification. Do not treat agreement as accuracy or use these counters alone to promote V2.

- `node compare-shadow.mjs --hours 24 --json` reads the local shadow ledger. Check the observed span, partial flag, gaps, model versions and scoring coverage first. Only paired hold/ping decisions enter binary agreement. Missing decisions, digest, pre-step holds and cap exclusions are not negative labels.
- `node rollup.mjs 168` reads bounded per-cycle counters collected after rollout. It cannot reconstruct earlier cycles. It sums the matrix before computing agreement. Do not compare mixed-version windows as a single model evaluation.
- Card metadata records rating source separately from deterministic overrides. A successful model call does not imply its recommendation determined the final rating.
- `node calibration.mjs --synthetic` is an optional hosted benchmark requiring the sibling private JEV client and governance modules and separate approval. Only fixed fictional fixtures are permitted. Exit 2 indicates at least one mismatch or missing response. Keep the test set fixed and report conflicts separately from unknowns.

Offline checks: `OPSWATCH_DISABLE_QWEN=1 node --import ./test/offline.mjs --test test/*.test.mjs` and `python3 -B -m unittest discover -s test -p 'test_*.py'`. Do not enable the live contract test for offline validation.

## Fixed-slot replay (offline, not a routing change)

Run `node coverage.mjs` from the service directory. The bounded shadow sample is not necessarily a full day. Restrict to cycles with successful calls on the pinned V2 model only, excluding duplicate signatures within a cycle. Preserve existing overlap; replace tail slots without V1 binary decisions with capped V1 ping/hold candidates, preferring signatures not yet selected in replay. Stop when half the slots overlap or candidates run out. Preserve pre-step decisions outside this pool. Count attempted slots, not tokens or successful verdicts. Cap rows lack V1 probabilities: projected overlap is an opportunity, not a scored pair or a predicted result. Discovery and overlap samples are biased; do not infer accuracy. Strong routine and low V1 benign counters use 0.95 and 0.10 respectively for descriptive analysis only.

Proposed review minimums (not automatic promotion): seven complete days on one approved version, at least 500 comparable binary pairs, at least 90% of eligible distinct signatures scored at least once, 30 independently confirmed actionable and 30 non-actionable incidents, zero reviewed missed actions or critical misses, and confirmed retention scope. Count reviewed incidents, not repeated signatures or unlabelled silence. Require manual review of disagreements in both directions and a separate owner decision. `review()` accepts independently verified evidence only; missing fields block review. Do not pass replay projections as evidence.
