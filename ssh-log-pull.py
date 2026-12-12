#!/usr/bin/env python3
"""ssh-log-pull.py — pull remote log files via SSH, ship to ops-watch (UDP JSON).

ops-watch Phase 2 (2026-10-22). macOS Local Network (TCC) restriction discovered on
the M6 mini (.135): launchd-spawned python gets EHOSTUNREACH sending UDP to LAN
targets, while ssh-launched processes work. The push shipper (udp-shipper.py) is
unusable there until Python gets a Local Network grant in the GUI.

This collector inverts the flow: it runs on the mini (whose launchd python IS
granted), SSHes OUT to remote hosts (inbound ssh there is allowed and key-based),
tails files by byte offset, and ships lines to the ops-watch receiver over UDP —
a path already proven working from the mini.

Reliability rules (2026-12-01):
  * every datagram is <= 1200 bytes (Docker NAT drops fragmented UDP >~8KB)
  * offsets advance ONLY after every datagram in a poll cycle is sent
  * failed cycles replay from the old offset (duplicates beat silent loss)
  * a heartbeat envelope + local health file make the collector observable

Usage:
  python3 ssh-log-pull.py \
    --host chrismacfarland@192.168.5.135 \
    --file /path/a.log --program omlx-serve \
    --file /path/b.log --program embed-proxy ...

State (per host:file byte offsets) persists in state/ssh-log-pull-state.json.
"""
import argparse
import datetime
import json
import os
import re
import socket
import subprocess
import sys
import time

from shipper_common import (
    chunk_envelopes,
    commit_offsets,
    make_heartbeat,
    mark_delivery,
    payload_line_count,
    send_payloads,
    send_payloads_ex,
    write_json_atomic,
)

POLL_SEC = 30
MAX_LINE = 2000
MAX_READ_BYTES = 1024 * 1024  # bound one SSH tail per file per cycle
HEARTBEAT_SEC = 60
HERE = os.path.dirname(os.path.abspath(__file__))
STATE_FILE = os.path.join(HERE, "state", "ssh-log-pull-state.json")
HEALTH_FILE = os.path.join(HERE, "state", "ssh-log-pull-health.json")


def detect_level(line: str) -> str:
    u = line.upper()
    # Word-boundary matching: "errors=0" in INFO cache-scan lines must NOT
    # count as an error (false-positive error-burst alert, 2026-12-04).
    if re.search(r"\b(TRACEBACK|CRITICAL|FATAL|PANIC)\b", u):
        return "error"
    if re.search(r"\bERROR\b", u) or re.search(r"\b[A-Z]+ERROR\b", u) or "EADDRINUSE" in u or "UNHANDLED" in u:
        return "error"
    if "WARN" in u:
        return "warn"
    return "info"


def local_ip() -> str:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        return s.getsockname()[0]
    except Exception:
        return "127.0.0.1"
    finally:
        s.close()


def ssh_out(host, cmd, timeout=15):
    """Run a command on host via ssh, return stdout bytes or None on failure."""
    try:
        r = subprocess.run(
            ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8",
             "-o", "StrictHostKeyChecking=accept-new", host, cmd],
            capture_output=True, timeout=timeout)
        if r.returncode != 0:
            return None
        return r.stdout
    except Exception:
        return None


def remote_size(host, path):
    """Return file size on host, or None if unreachable/missing."""
    out = ssh_out(host, f"stat -f %z '{path}' 2>/dev/null")
    if out is None:
        return None
    try:
        return int(out.strip())
    except ValueError:
        return None


def load_state():
    try:
        with open(STATE_FILE) as f:
            return json.load(f)
    except Exception:
        return {}


def make_socket():
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.settimeout(2.0)
    return sock


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", default="192.168.5.120:15140")
    ap.add_argument("--source", required=True)
    ap.add_argument("--host", required=True, help="ssh target, e.g. user@192.168.5.135")
    ap.add_argument("--file", action="append", default=[])
    ap.add_argument("--program", action="append", default=[])
    args = ap.parse_args()
    if len(args.file) != len(args.program):
        print("each --file needs a --program", file=sys.stderr)
        sys.exit(2)
    thost, tport = args.target.split(":")
    tport = int(tport)
    addr = (thost, tport)
    sock = make_socket()
    host_ip = args.host.split("@")[-1]

    os.makedirs(os.path.dirname(STATE_FILE), exist_ok=True)
    state = load_state()

    def save_state():
        try:
            write_json_atomic(STATE_FILE, state)
        except Exception as e:
            print(f"state save failed: {e}", flush=True)

    # initialize offsets at EOF so we never replay old history
    for path in args.file:
        key = f"{args.host}:{path}"
        if key not in state:
            size = remote_size(args.host, path)
            state[key] = size if size is not None else 0
    save_state()
    print(f"ssh-log-pull: {len(args.file)} file(s) on {args.host} -> udp://{args.target} (source={args.source})", flush=True)

    stats = {"sent": 0, "dropped": 0, "truncated": 0, "last_error": None}
    last_heartbeat = 0.0

    while True:
        pending = {}
        envelopes = []
        cycle_truncated = 0
        for path, program in zip(args.file, args.program):
            key = f"{args.host}:{path}"
            off = state.get(key, 0)
            # Bound each read so one huge log cannot stall the collector.
            data = ssh_out(args.host, f"tail -c +{off + 1} '{path}' 2>/dev/null | head -c {MAX_READ_BYTES}")
            if data is None:
                continue  # ssh hiccup; retry next cycle, offset unchanged
            if not data:
                continue
            # Hold back a trailing partial line (no newline yet). If the whole read
            # cap is one giant line, emit the fragment and advance rather than
            # stalling forever; the next cycle continues the same line.
            if not data.endswith(b"\n"):
                cut = data.rfind(b"\n")
                if cut < 0:
                    cut = len(data)
                data = data[:cut]
            pending[key] = off + len(data)
            now = datetime.datetime.now(datetime.timezone.utc).isoformat()
            for ln in data.decode("utf-8", errors="replace").splitlines():
                if not ln.strip():
                    continue
                envelopes.append({
                    "source": args.source,
                    "host": host_ip,
                    "program": program,
                    "detected_level": detect_level(ln),
                    "timestamp": now,
                    "message": ln[:MAX_LINE],
                })

        payloads, cycle_truncated = chunk_envelopes(envelopes)
        sent, failed_payloads = send_payloads_ex(sock, payloads, addr)
        stats["sent"] += sent
        stats["truncated"] += cycle_truncated
        all_sent = len(failed_payloads) == 0
        mark_delivery(stats, sent, failed_payloads)
        if all_sent:
            commit_offsets(state, pending, True)
            save_state()
        else:
            stats["dropped"] += payload_line_count(failed_payloads)
            stats["last_error"] = f"{len(failed_payloads)}/{len(payloads)} datagrams failed; offsets held"
            print(f"send failed ({len(failed_payloads)}/{len(payloads)} datagrams); holding offsets (replay next cycle)", flush=True)
            try:
                sock.close()
            except Exception:
                pass
            sock = make_socket()
        if cycle_truncated:
            print(f"truncated {cycle_truncated} oversized envelope(s) to fit UDP", flush=True)

        now_s = time.time()
        if now_s - last_heartbeat >= HEARTBEAT_SEC:
            ts = datetime.datetime.now(datetime.timezone.utc).isoformat()
            hb = make_heartbeat(args.source, host_ip, {**stats, "ts": ts})
            try:
                hb_payloads, _ = chunk_envelopes([hb])
                send_payloads(sock, hb_payloads, addr)
            except Exception:
                pass
            try:
                write_json_atomic(HEALTH_FILE, {**hb["heartbeat"], "source": args.source})
            except Exception:
                pass
            last_heartbeat = now_s
        time.sleep(POLL_SEC)


if __name__ == "__main__":
    main()