#!/usr/bin/env node
// rotate-events.mjs — safe live rotation for the raw event stream.
//
// The old ticker waited for `size == triage offset`, which is effectively never
// true on a live receiver (events arrive between triage finishing and the check).
// Result: events.jsonl grew to 7.2GB.
//
// This helper preserves unread bytes instead of dropping them:
//   1. read the current triage offset
//   2. if events.jsonl exceeds the cap, copy bytes [offset, size) to a temp file
//   3. move the original into processed/ and atomically install the unread tail
//      as the new events.jsonl
//   4. reset the triage offset to 0 (lastP1 is preserved)
//
// The receiver opens the path per append, so after the rename new events land
// in the new file. Any event written to the old inode in the tiny race window
// remains preserved in the archive.
import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync,
  readSync, renameSync, statSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = process.env.OPSWATCH_DATA_DIR || join(HERE, 'data');
const EVENTS = join(DATA, 'events.jsonl');
const STATE = process.env.OPSWATCH_TRIAGE_STATE || join(DATA, 'triage-state.json');
const PROCESSED = join(DATA, 'processed');
const CAP = Number(process.env.OPSWATCH_EVENTS_CAP_BYTES || 50 * 1024 * 1024);

function readState() {
  try { return JSON.parse(readFileSync(STATE, 'utf8')); } catch { return { offset: 0, lastP1: {} }; }
}
function writeStateAtomic(obj) {
  const tmp = `${STATE}.tmp`;
  writeFileSync(tmp, JSON.stringify(obj));
  renameSync(tmp, STATE);
}

const size = existsSync(EVENTS) ? statSync(EVENTS).size : 0;
if (size <= CAP) {
  console.log(JSON.stringify({ rotated: false, size, cap: CAP }));
  process.exit(0);
}

const state = readState();
const offset = Math.max(0, Math.min(Number(state.offset) || 0, size));
const unread = size - offset;
if (unread > CAP) {
  // Triage is far behind; rotating would just recreate a huge active file.
  // Leave the file intact and let the health check surface the backlog.
  console.log(JSON.stringify({ rotated: false, reason: 'triage-backlog', size, offset, unread, cap: CAP }));
  process.exit(0);
}

mkdirSync(PROCESSED, { recursive: true });
const stamp = Date.now();
const archive = join(PROCESSED, `events-${stamp}.jsonl`);
const tailTmp = join(DATA, `.events-tail-${stamp}.tmp`);

const fd = openSync(EVENTS, 'r');
try {
  const buf = Buffer.alloc(unread);
  if (unread) readSync(fd, buf, 0, unread, offset);
  writeFileSync(tailTmp, buf);
} finally { closeSync(fd); }

renameSync(EVENTS, archive);
renameSync(tailTmp, EVENTS);
writeStateAtomic({ offset: 0, lastP1: state.lastP1 || {} });
console.log(JSON.stringify({ rotated: true, size, offset, unread, archive }));