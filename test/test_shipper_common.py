import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from shipper_common import (  # noqa: E402
    MAX_DATAGRAM,
    chunk_envelopes,
    commit_offsets,
    fit_envelope,
    make_heartbeat,
    mark_delivery,
    payload_line_count,
    send_payloads_ex,
)


class ShipperCommonTests(unittest.TestCase):
    def test_recovery_requires_nonempty_success(self):
        stats = {"last_error": "failed", "dropped": 4}
        mark_delivery(stats, 0, [])
        self.assertEqual(stats["last_error"], "failed")
        mark_delivery(stats, 1, [b"failed"])
        self.assertEqual(stats["last_error"], "failed")
        mark_delivery(stats, 1, [])
        self.assertEqual(stats, {"last_error": None, "dropped": 4})

    def test_every_chunk_stays_within_datagram_budget(self):
        envs = [
            {
                "source": "jarvon-fleet",
                "host": "192.168.5.56",
                "program": "openclaw-gateway",
                "timestamp": "2026-12-01T00:00:00Z",
                "message": "x" * 2000,
            }
            for _ in range(100)
        ]
        payloads, truncated = chunk_envelopes(envs)
        self.assertGreater(len(payloads), 1)
        for payload in payloads:
            self.assertLessEqual(len(payload.encode("utf-8")), MAX_DATAGRAM)
            for line in payload.split("\n"):
                self.assertTrue(json.loads(line)["message"])
        self.assertEqual(truncated, 100)

    def test_oversized_single_envelope_is_truncated_not_dropped(self):
        line, truncated = fit_envelope(
            {"source": "s", "program": "p", "message": "z" * 10000}
        )
        self.assertTrue(truncated)
        self.assertLessEqual(len((line + "\n").encode("utf-8")), MAX_DATAGRAM)
        parsed = json.loads(line)
        self.assertTrue(parsed["truncated"])
        self.assertIn("…[truncated]", parsed["message"])

    def test_offsets_only_advance_after_full_batch_delivery(self):
        state = {"a": 10, "b": 20}
        pending = {"a": 30, "b": 50}
        commit_offsets(state, pending, False)
        self.assertEqual(state, {"a": 10, "b": 20})
        commit_offsets(state, pending, True)
        self.assertEqual(state, {"a": 30, "b": 50})

    def test_heartbeat_has_machine_readable_fields(self):
        hb = make_heartbeat("jarvon-m6mini", "192.168.5.135", {"ts": "now", "sent": 3, "dropped": 1})
        self.assertEqual(hb["program"], "ops-watch-heartbeat")
        self.assertEqual(hb["heartbeat"]["sent"], 3)
        self.assertEqual(hb["heartbeat"]["dropped"], 1)

    def test_retry_only_returns_failed_payloads_not_whole_batch(self):
        class FlakySocket:
            def __init__(self):
                self.calls = 0

            def sendto(self, data, addr):
                self.calls += 1
                if self.calls == 2:
                    raise OSError("boom")

        payloads = ["a", "b", "c"]
        sent, failed = send_payloads_ex(FlakySocket(), payloads, ("127.0.0.1", 1))
        self.assertEqual(sent, 2)
        self.assertEqual(failed, ["b"])
        self.assertEqual(payload_line_count(failed), 1)


if __name__ == "__main__":
    unittest.main()