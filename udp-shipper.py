#!/usr/bin/env python3
"""udp-shipper.py — tail local log files and ship each line to ops-watch (UDP JSON).

Phase 2 of ops-watch (2026-10-22): fleet Macs (mini .56, M6 mini .135, M5Max) ship
launchd service logs to the ops-watch receiver on .120:15140 without touching app code.

Usage:
  python3 udp-shipper.py --target 192.168.5.120:15140 \
    --file /path/a.log --program svc-a \
    --file /path/b.err --program svc-b

Behavior:
  * starts at EOF (never replays history on first deploy)
  * polls every 2s, handles rotation (inode change) and truncation (size < offset)
  * wraps each line: {"source":"jarvon-fleet","host":<ip>,"program":<program>,
    "detected_level":info|warn|error,"timestamp":<iso>,"message":<line>}
    (fields map onto ops-watch rules: program→job, detected_level→level matching)
  * every datagram is <= 1200 bytes; oversized messages are truncated, never dropped
  * on send failure the batch is retried once after recreating the socket; if it
    still fails it is logged and dropped (UDP is best-effort, and a stale file
    offset would be worse than a visible loss for the live tailer)
  * emits a heartbeat envelope every 60s so silence is observable
"""
import argparse
import datetime
import json
import os
import re
import socket
import sys
import time

from shipper_common import (
    chunk_envelopes,
    make_heartbeat,
    mark_delivery,
    payload_line_count,
    send_payloads,
    send_payloads_ex,
    write_json_atomic,
)

POLL_SEC = 2.0
MAX_LINE = 2000
HEARTBEAT_SEC = 60
HERE = os.path.dirname(os.path.abspath(__file__))
HEALTH_FILE = os.path.join(HERE, "state", "udp-shipper-health.json")


def detect_level(line: str) -> str:
    u = line.upper()
    # Word-boundary matching: "errors=0" in INFO cache-scan lines must NOT
    # count as an error (false-positive error-burst alert, 2026-12-04).
    if re.search(r"\b(TRACEBACK|CRITICAL|FATAL|EMERG|PANIC)\b", u):
        return "error"
    if re.search(r"\bERROR\b", u) or re.search(r"\b[A-Z]+ERROR\b", u) or " ERR " in u or "EADDRINUSE" in u or "UNHANDLED" in u:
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


class Tailed:
    def __init__(self, path):
        self.path = path
        self.inode = None
        self.offset = 0
        self.fh = None
        self._open(start_at_eof=True)

    def _open(self, start_at_eof=False):
        try:
            if self.fh:
                self.fh.close()
            self.fh = open(self.path, "r", errors="replace")
            self.inode = os.stat(self.path).st_ino
            if start_at_eof:
                self.offset = os.fstat(self.fh.fileno()).st_size
            else:
                self.offset = min(self.offset, os.path.getsize(self.path))
            self.fh.seek(self.offset)
        except FileNotFoundError:
            self.fh = None
            self.inode = None
            self.offset = 0

    def poll(self):
        """Return new lines since last poll, handling rotation/truncation."""
        try:
            st = os.stat(self.path)
        except FileNotFoundError:
            self.fh = None
            return []
        if self.fh is None or st.st_ino != self.inode:
            self._open(start_at_eof=(self.inode is None))
            return []
        if st.st_size < self.offset:  # truncated
            self._open()
            return []
        if st.st_size == self.offset:
            return []
        lines = []
        with open(self.path, "r", errors="replace") as f:
            f.seek(self.offset)
            data = f.read()
            self.offset += len(data.encode("utf-8", "replace"))
        for ln in data.splitlines():
            if ln.strip():
                lines.append(ln[:MAX_LINE])
        return lines


def make_socket():
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    # A UDP sendto can BLOCK forever when the socket holds a stale unresolved route
    # (observed on .135 after a receiver restart coincided with a network flap).
    sock.settimeout(2.0)
    return sock


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", default="192.168.5.120:15140")
    ap.add_argument("--source", default="jarvon-fleet")
    ap.add_argument("--file", action="append", default=[], help="log file path")
    ap.add_argument("--program", action="append", default=[], help="program name, pairs with --file")
    args = ap.parse_args()
    if len(args.file) != len(args.program):
        print("each --file needs a --program", file=sys.stderr)
        sys.exit(2)
    thost, tport = args.target.split(":")
    tport = int(tport)
    addr = (thost, tport)
    sock = make_socket()
    host_ip = local_ip()
    tailers = [Tailed(p) for p in args.file]
    print(f"udp-shipper: {len(tailers)} file(s) -> udp://{args.target} (source={args.source}, host={host_ip})", flush=True)

    stats = {"sent": 0, "dropped": 0, "truncated": 0, "last_error": None}
    last_heartbeat = 0.0
    os.makedirs(os.path.dirname(HEALTH_FILE), exist_ok=True)

    def send_envelopes(envelopes):
        nonlocal sock
        payloads, truncated = chunk_envelopes(envelopes)
        stats["truncated"] += truncated
        sent, failed_payloads = send_payloads_ex(sock, payloads, addr)
        stats["sent"] += sent
        mark_delivery(stats, sent, failed_payloads)
        if failed_payloads:
            # Retry ONLY the failed datagrams on a fresh socket. Retrying the
            # whole batch would duplicate the payloads that already went out.
            try:
                sock.close()
            except Exception:
                pass
            sock = make_socket()
            sent2, still_failed = send_payloads_ex(sock, failed_payloads, addr)
            stats["sent"] += sent2
            if still_failed:
                stats["dropped"] += payload_line_count(still_failed)
                stats["last_error"] = f"{len(still_failed)}/{len(payloads)} datagrams failed after retry"
                print(f"send failed ({len(still_failed)}/{len(payloads)} datagrams); dropped {payload_line_count(still_failed)} line(s); socket recreated", flush=True)
            else:
                stats["last_error"] = None

    while True:
        envelopes = []
        now = datetime.datetime.now(datetime.timezone.utc).isoformat()
        for t, prog in zip(tailers, args.program):
            for line in t.poll():
                envelopes.append({
                    "source": args.source,
                    "host": host_ip,
                    "program": prog,
                    "detected_level": detect_level(line),
                    "timestamp": now,
                    "message": line,
                })
        if envelopes:
            send_envelopes(envelopes)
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