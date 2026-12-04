import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJsonlTail } from '../jsonl-tail.mjs';

const TMP = mkdtempSync(join(tmpdir(), 'opswatch-jsonl-tail-'));

test('jsonl-tail: reads a bounded tail, drops partial first line, preserves newest rows', () => {
  const p = join(TMP, 'big.jsonl');
  const rows = Array.from({ length: 1000 }, (_, i) => JSON.stringify({ ts: new Date(1700000000000 + i * 1000).toISOString(), i }));
  writeFileSync(p, rows.join('\n') + '\n');
  const r = readJsonlTail(p, { maxBytes: 3000, maxRows: 50 });
  assert.equal(r.truncated, true);
  assert.equal(r.rows.at(-1).i, 999);
  assert.ok(r.rows.length <= 50);
  assert.ok(r.bytesRead <= 3000);
});

test('jsonl-tail: sinceMs keeps only recent rows from the tail', () => {
  const p = join(TMP, 'since.jsonl');
  const now = Date.now();
  const rows = [
    { ts: new Date(now - 3 * 86400000).toISOString(), id: 'old' },
    { ts: new Date(now - 2 * 86400000).toISOString(), id: 'old2' },
    { ts: new Date(now - 3600000).toISOString(), id: 'new' },
  ];
  writeFileSync(p, rows.map(JSON.stringify).join('\n') + '\n');
  const r = readJsonlTail(p, { sinceMs: now - 86400000 });
  assert.deepEqual(r.rows.map(x => x.id), ['new']);
});

test('jsonl-tail: missing and corrupt files fail soft', () => {
  const missing = readJsonlTail(join(TMP, 'nope.jsonl'));
  assert.deepEqual(missing.rows, []);
  const p = join(TMP, 'torn.jsonl');
  writeFileSync(p, '{"ok":1}\nnot-json\n{"ok":2}\n');
  const r = readJsonlTail(p);
  assert.deepEqual(r.rows.map(x => x.ok), [1, 2]);
  assert.equal(r.parseErrors, 1);
});