# ops-watch DuckDB analytics (read-only)

Fast SQL over the ops-watch JSONL event streams. Added 2026-12-04.

- bin/duckdb — DuckDB v2.0.1 CLI (standalone, no deps)
- init.sql — views: ev (parsed events, live + rotated history), pings, labels, unscored, held
- owq — wrapper: ./owq "<SQL>"  or  ./owq -f queries.sql
- queries.sql — standard triage queries (Q1-Q5)

Data lives at /home/chris/ops-watch/data (bind-mounted into the ops-watch container).
This layer is READ-ONLY — it never writes to the pipeline.
Backup of operational JSONLs: /home/chris/ops-watch/data-backup-20261204-duckdb.tar.gz

Performance: 2GB of event history (live + 20 rotated files) queries in <0.5s,
vs grep-based triage that timed out at 20s+.

Gotchas learned:
- events.jsonl contains ~160 raw syslog lines + rare multi-line records;
  views use raw-line reading + json_valid guards to tolerate them.
- Envelope 'line' fields sometimes hold non-JSON text (e.g. FortiGate syslog);
  guarded via json_valid on the inner extract.
- 'inner' is a reserved word in DuckDB — use inner_line.
