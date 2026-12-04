#!/bin/bash
# ops-watch daily trim (2026-10-23; updated 2026-12-01)
# - deletes old raw event archives and rotated ledgers
# - rotates triage.log / loki-tail.log / digest.log / health.log
# - DOES NOT touch the Jev decision ledger's current generation
# - events.jsonl is bounded by rotate-events.mjs (unread-tail preserving)
# Host crontab: run daily from the ops-watch directory on .120.
set -u
D=/home/chris/ops-watch
cd "$D" 2>/dev/null || true
echo "=== daily-trim $(date -u +%FT%TZ) ==="
find "$D/data" -maxdepth 1 -name 'events.jsonl.*' -mtime +3 -print -delete 2>/dev/null
for f in triage.log loki-tail.log digest.log health.log; do
  [ -f "$D/logs/$f" ] || continue
  if [ -s "$D/logs/$f" ]; then
    mv "$D/logs/$f" "$D/logs/$f.prev"
    : > "$D/logs/$f"
    echo "rotated $f ($(du -h "$D/logs/$f.prev" | cut -f1) -> .prev)"
  fi
done
find "$D/logs" -name '*.prev' -mtime +2 -print -delete 2>/dev/null
find "$D/data/processed" -maxdepth 1 -name 'events-*.jsonl' -mtime +3 -print -delete 2>/dev/null
# JSONL caps keep one prior generation; remove anything older than a week.
find "$D/data" -maxdepth 1 -name '*.jsonl.1' -mtime +7 -print -delete 2>/dev/null
find "$D/data" -maxdepth 1 -name '*.jsonl.*' -mtime +7 -print -delete 2>/dev/null
# heartbeats + collector health files are tiny but should not accumulate
find "$D/data" -maxdepth 1 -name '*-health.json' -mtime +7 -print -delete 2>/dev/null
find "$D/data" -maxdepth 1 -name 'heartbeats.jsonl*' -mtime +7 -print -delete 2>/dev/null
echo "sizes after trim:"
du -sh "$D/data" "$D/logs" 2>/dev/null
df -h / | tail -1