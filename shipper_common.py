#!/usr/bin/env python3
"""Shared UDP shipping helpers for ops-watch collectors.

Why this exists:
  Docker NAT drops fragmented UDP datagrams (>~8KB on this fleet). The old
  collectors joined a whole poll batch into one datagram, which produced
  `EMSGSIZE` and permanently lost the batch. These helpers keep every
  datagram below a safe byte budget and let callers commit file offsets only
  after every chunk has been handed to the socket successfully.

No third-party dependencies.
"""
import json
import os

# Conservative: the fleet runbook says stay <=1300B to avoid fragmentation.
MAX_DATAGRAM = 1200
TRUNCATION_MARK = "…[truncated]"


def _encoded_len(line: str) -> int:
    return len((line + "\n").encode("utf-8"))


def fit_envelope(env: dict, max_bytes: int = MAX_DATAGRAM) -> tuple[str, bool]:
    """Return (json_line, was_truncated) that fits one datagram.

    The message is shortened first (logs are the bulk). If a caller supplied
    absurdly large metadata, source/program are bounded too. We never emit a
    line larger than max_bytes.
    """
    line = json.dumps(env, ensure_ascii=False)
    if _encoded_len(line) <= max_bytes:
        return line, False

    out = dict(env)
    msg = str(out.get("message", ""))
    # Binary-search the longest message prefix that fits.
    lo, hi = 0, len(msg)
    while lo < hi:
        mid = (lo + hi + 1) // 2
        candidate = dict(out)
        candidate["message"] = msg[:mid] + (TRUNCATION_MARK if mid < len(msg) else "")
        candidate["truncated"] = True
        if _encoded_len(json.dumps(candidate, ensure_ascii=False)) <= max_bytes:
            lo = mid
        else:
            hi = mid - 1
    out["message"] = msg[:lo] + (TRUNCATION_MARK if lo < len(msg) else "")
    out["truncated"] = True
    line = json.dumps(out, ensure_ascii=False)
    if _encoded_len(line) <= max_bytes:
        return line, True

    # Pathological metadata fallback — keep the event, bound the noisy fields.
    for key in ("source", "program", "host"):
        if key in out:
            out[key] = str(out[key])[:64]
    out["message"] = ""
    out["truncated"] = True
    line = json.dumps(out, ensure_ascii=False)
    if _encoded_len(line) <= max_bytes:
        return line, True
    # Last resort: a minimal valid envelope.
    minimal = {
        "source": str(out.get("source", "unknown"))[:32],
        "program": str(out.get("program", ""))[:32],
        "timestamp": out.get("timestamp"),
        "message": "",
        "truncated": True,
    }
    return json.dumps(minimal, ensure_ascii=False), True


def chunk_envelopes(envelopes, max_bytes: int = MAX_DATAGRAM):
    """Pack envelopes into datagram payloads, preserving order and line count.

    Returns (payloads, truncated_count). Each payload is a newline-joined
    string no larger than max_bytes. A single oversized envelope is truncated
    by fit_envelope, never dropped.
    """
    payloads = []
    current = []
    current_bytes = 0
    truncated = 0
    for env in envelopes:
        line, was_truncated = fit_envelope(env, max_bytes)
        truncated += 1 if was_truncated else 0
        line_bytes = len(line.encode("utf-8"))
        extra = line_bytes + (1 if current else 0)  # newline between records
        if current and current_bytes + extra > max_bytes:
            payloads.append("\n".join(current))
            current = []
            current_bytes = 0
            extra = line_bytes
        current.append(line)
        current_bytes += extra
    if current:
        payloads.append("\n".join(current))
    return payloads, truncated


def send_payloads_ex(sock, payloads, addr):
    """Send payloads in order. Returns (sent_count, failed_payloads).

    Failed payloads are returned verbatim so a caller can retry only what did
    not go out. Retrying the whole batch would duplicate delivered lines.
    """
    sent = 0
    failed = []
    for payload in payloads:
        try:
            sock.sendto(payload.encode("utf-8"), addr)
            sent += 1
        except OSError:
            failed.append(payload)
    return sent, failed


def send_payloads(sock, payloads, addr) -> tuple[int, int]:
    """Compatibility wrapper: (sent_count, failed_count)."""
    sent, failed = send_payloads_ex(sock, payloads, addr)
    return sent, len(failed)


def payload_line_count(payloads) -> int:
    return sum(p.count("\n") + 1 for p in payloads if p)


def commit_offsets(state: dict, pending: dict, all_sent: bool) -> dict:
    """Advance offsets only when every datagram for the batch was sent.

    Replaying a batch after a partial failure can duplicate a few lines; it
    must never skip lines that were read but not delivered.
    """
    if all_sent:
        state.update(pending)
    return state


def mark_delivery(stats, sent, outstanding):
    """Clear a sticky error only after actual data was sent, never on an idle poll."""
    if sent > 0 and not outstanding:
        stats["last_error"] = None


def make_heartbeat(source: str, host: str, stats: dict) -> dict:
    return {
        "source": source,
        "host": host,
        "program": "ops-watch-heartbeat",
        "timestamp": stats.get("ts"),
        "heartbeat": {
            "ts": stats.get("ts"),
            "sent": int(stats.get("sent", 0)),
            "dropped": int(stats.get("dropped", 0)),
            "truncated": int(stats.get("truncated", 0)),
            "last_error": stats.get("last_error"),
        },
        "message": "ops-watch collector heartbeat",
    }


def write_json_atomic(path: str, obj) -> None:
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(obj, f)
    os.replace(tmp, path)