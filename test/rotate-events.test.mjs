import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('..', import.meta.url));
const script = join(HERE, 'rotate-events.mjs');
const run = (env) => JSON.parse(execFileSync(process.execPath, [script], { env: { ...process.env, ...env }, encoding: 'utf8' }));

test('rotate-events: preserves unread bytes and resets offset on a live file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opswatch-rotate-'));
  const events = join(dir, 'events.jsonl');
  const state = join(dir, 'triage-state.json');
  const processed = join(dir, 'processed');
  const line = JSON.stringify({ n: 1, pad: 'x'.repeat(100) }) + '\n';
  writeFileSync(events, line.repeat(1000));
  const size = Buffer.byteLength(line.repeat(1000));
  const readThrough = Buffer.byteLength(line.repeat(700));
  writeFileSync(state, JSON.stringify({ offset: readThrough, lastP1: { keep: 1 } }));
  // cap below the full file (~120KB) but above the unread tail (~36KB)
  const cap = Buffer.byteLength(line.repeat(500));
  const r = run({ OPSWATCH_DATA_DIR: dir, OPSWATCH_TRIAGE_STATE: state, OPSWATCH_EVENTS_CAP_BYTES: String(cap) });
  assert.equal(r.rotated, true);
  assert.equal(r.offset, readThrough);
  assert.equal(r.unread, size - readThrough);
  const tail = readFileSync(events, 'utf8');
  assert.equal(tail, line.repeat(300));
  assert.equal(JSON.parse(readFileSync(state, 'utf8')).offset, 0);
  assert.deepEqual(JSON.parse(readFileSync(state, 'utf8')).lastP1, { keep: 1 });
  assert.ok(r.archive.startsWith(processed));
  assert.equal(readFileSync(r.archive, 'utf8'), line.repeat(1000));
});

test('rotate-events: leaves a huge backlog intact instead of recreating it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opswatch-rotate-backlog-'));
  const events = join(dir, 'events.jsonl');
  const state = join(dir, 'triage-state.json');
  writeFileSync(events, 'a\n'.repeat(1000));
  writeFileSync(state, JSON.stringify({ offset: 10, lastP1: {} }));
  const r = run({ OPSWATCH_DATA_DIR: dir, OPSWATCH_TRIAGE_STATE: state, OPSWATCH_EVENTS_CAP_BYTES: '100' });
  assert.equal(r.rotated, false);
  assert.equal(r.reason, 'triage-backlog');
  assert.equal(readFileSync(events, 'utf8'), 'a\n'.repeat(1000));
  assert.equal(JSON.parse(readFileSync(state, 'utf8')).offset, 10);
});