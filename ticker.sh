#!/bin/sh
# ops-watch ticker: receiver (background) + 5-min triage cycles + safe rotation
cd /app
OPSWATCH_OUT=data/events.jsonl OPSWATCH_BIND=0.0.0.0:15140 node receiver.mjs >> logs/receiver.log 2>&1 &
echo "$(date -u +%FT%TZ) ops-watch ticker started (receiver bg, cycle ${CYCLE_SEC:-300}s, loki $LOKI_URL)" >> logs/ticker.log
while true; do
  CYCLE_START=$(date +%s)
  if [ "${LOKI_TAIL_ENABLED:-1}" = "1" ]; then
    if node loki-tail.mjs data/events.jsonl --state data/loki-state.json --url "$LOKI_URL" >> logs/loki-tail.log 2>&1; then
      echo "$(date -u +%FT%TZ) loki-tail ok" >> logs/ticker.log
    else
      echo "$(date -u +%FT%TZ) loki-tail FAILED" >> logs/ticker.log
    fi
  fi
  if node triage.mjs data/events.jsonl --live --state-file data/triage-state.json --window-min 5 >> logs/triage.log 2>&1; then
    echo "$(date -u +%FT%TZ) triage ok" >> logs/ticker.log
  else
    echo "$(date -u +%FT%TZ) triage FAILED" >> logs/ticker.log
  fi
  # daily digest (08:00 CT; exits silently unless due; never sends in quiet hours)
  if node digest.mjs --if-due >> logs/digest.log 2>&1; then
    echo "$(date -u +%FT%TZ) digest ok" >> logs/ticker.log
  else
    echo "$(date -u +%FT%TZ) digest FAILED" >> logs/ticker.log
  fi
  # Safe live rotation: preserves unread bytes. The old exact size==offset
  # condition almost never fired on a live stream and let events.jsonl hit 7.2GB.
  node rotate-events.mjs >> logs/ticker.log 2>&1 || echo "$(date -u +%FT%TZ) rotate FAILED" >> logs/ticker.log
  # Keep a bounded number of archived raw streams.
  ls -t data/processed/events-*.jsonl 2>/dev/null | tail -n +21 | while read f; do rm -f "$f"; done
  # Self-health (alerts on failure transitions + daily heartbeat)
  node health.mjs >> logs/health.log 2>&1 || echo "$(date -u +%FT%TZ) health FAILED" >> logs/ticker.log
  # keep cadence close to CYCLE_SEC even if a cycle ran long
  ELAPSED=$(( $(date +%s) - CYCLE_START ))
  REMAIN=$(( ${CYCLE_SEC:-300} - ELAPSED ))
  [ "$REMAIN" -gt 0 ] && sleep "$REMAIN"
done