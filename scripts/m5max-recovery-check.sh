#!/bin/bash
# m5max-recovery-check.sh — verify/recover the M5Max oMLX vision lane.
# Used by the "M5Max recovery watch" automation (runs on the gateway host).
# Prints ONE status line: DOWN | RECOVERED | FIXED | OK | NO_CHANGE
# State file tracks last seen status so only transitions are reported.
set -uo pipefail

HOST=192.168.5.100
SSH_USER=chrismacfarland
STATE_DIR="$HOME/.openclaw/state"
STATE_FILE="$STATE_DIR/m5max-recovery.json"
mkdir -p "$STATE_DIR"

prev="unknown"
[ -f "$STATE_FILE" ] && prev=$(python3 -c "import json;print(json.load(open('$STATE_FILE')).get('state','unknown'))" 2>/dev/null)
set_state() { echo "{\"state\":\"$1\",\"ts\":\"$(date -u +%FT%TZ)\"}" > "$STATE_FILE"; }

# --- reachability ---
if ! ssh -o ConnectTimeout=6 -o BatchMode=yes "$SSH_USER@$HOST" 'echo ok' >/dev/null 2>&1; then
  if [ "$prev" = "up" ]; then
    set_state down
    echo "DOWN: M5Max ($HOST) unreachable (was up)"
  else
    set_state down
    echo "NO_CHANGE: M5Max still down"
  fi
  exit 0
fi

SSH="ssh -o ConnectTimeout=8 -o BatchMode=yes $SSH_USER@$HOST"
fixed=""

# --- ensure canonical omlx-serve owns :8000 ---
models=$($SSH "curl -s -m 10 http://127.0.0.1:8000/v1/models -H 'Authorization: Bearer chris'" 2>/dev/null)
has_vl=$(echo "$models" | python3 -c "import json,sys
try:
    d=json.load(sys.stdin); ids=[m['id'] for m in d.get('data',[])]
    print('yes' if 'qwen3-vl-8b' in ids else 'no')
except Exception:
    print('no')" 2>/dev/null)

if [ "$has_vl" != "yes" ]; then
  # GUI app (com.omlx.app) likely hijacked :8000 with a stale/bogus list, or
  # the launchd server never started. Kill GUI, bounce canonical service.
  $SSH 'launchctl bootout gui/$(id -u)/com.omlx.app 2>/dev/null; pkill -f "oMLX.app/Contents/MacOS/oMLX" 2>/dev/null; launchctl kickstart -k gui/$(id -u)/com.chrismacfarland.omlx-serve' >/dev/null 2>&1
  sleep 25
  models=$($SSH "curl -s -m 10 http://127.0.0.1:8000/v1/models -H 'Authorization: Bearer chris'" 2>/dev/null)
  has_vl=$(echo "$models" | python3 -c "import json,sys
try:
    d=json.load(sys.stdin); ids=[m['id'] for m in d.get('data',[])]
    print('yes' if 'qwen3-vl-8b' in ids else 'no')
except Exception:
    print('no')" 2>/dev/null)
  fixed="bounced omlx-serve; "
fi

# --- ensure vision-url-adapter (:8014) ---
adapter=$($SSH "lsof -nP -iTCP:8014 -sTCP:LISTEN >/dev/null 2>&1 && echo up || echo down" 2>/dev/null)
if [ "$adapter" != "up" ]; then
  $SSH 'launchctl kickstart -k gui/$(id -u)/com.chrismacfarland.vision-url-adapter' >/dev/null 2>&1
  sleep 4
  adapter=$($SSH "lsof -nP -iTCP:8014 -sTCP:LISTEN >/dev/null 2>&1 && echo up || echo down" 2>/dev/null)
  fixed="${fixed}bounced adapter; "
fi

# --- functional probes ---
embed=$($SSH "curl -s -m 25 -X POST http://127.0.0.1:8000/v1/embeddings -H 'Content-Type: application/json' -H 'Authorization: Bearer chris' -d '{\"model\":\"mlx-community--all-MiniLM-L6-v2-4bit\",\"input\":\"probe\"}' | python3 -c \"import json,sys
try:
    d=json.load(sys.stdin); print('ok' if d.get('data') else 'bad')
except Exception: print('bad')\"" 2>/dev/null)
vl=$($SSH "curl -s -m 60 -X POST http://127.0.0.1:8014/v1/chat/completions -H 'Content-Type: application/json' -d '{\"model\":\"qwen3-vl-8b\",\"messages\":[{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"One word: what color is this image?\"},{\"type\":\"image_url\",\"image_url\":{\"url\":\"https://www.google.com/images/branding/googlelogo/1x/googlelogo_color_272x92dp.png\"}}]}],\"max_tokens\":20}' | python3 -c \"import json,sys
try:
    d=json.load(sys.stdin); c=(d['choices'][0]['message'].get('content') or '')
    print('ok' if 'Google' in c or 'logo' in c.lower() else 'bad:'+c[:40])
except Exception as e: print('bad')\"" 2>/dev/null)

set_state up
if [ "$has_vl" != "yes" ]; then
  echo "FIXED: M5Max reachable but omlx still missing VL models after bounce (embed=$embed vl=$vl) ${fixed}"
elif [ "$adapter" != "up" ]; then
  echo "FIXED: M5Max reachable, adapter still down after bounce (embed=$embed vl=$vl) ${fixed}"
elif [ "$embed" != "ok" ] || [[ "$vl" != ok* ]]; then
  echo "FIXED: M5Max up; probes embed=$embed vl=$vl ${fixed}"
elif [ "$prev" != "up" ]; then
  echo "RECOVERED: M5Max back online, MiniLM + VL models serving, adapter :8014 up, probes green"
elif [ -n "$fixed" ]; then
  echo "FIXED: M5Max up; auto-repaired: ${fixed}probes embed=$embed vl=$vl"
else
  echo "NO_CHANGE: M5Max up and healthy"
fi