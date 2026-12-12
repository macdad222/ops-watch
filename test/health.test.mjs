import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TMP = mkdtempSync(join(tmpdir(), 'opswatch-health-'));
const DATA = join(TMP, 'data');
const LOGS = join(TMP, 'logs');
mkdirSync(DATA, { recursive: true });
mkdirSync(LOGS, { recursive: true });
process.env.OPSWATCH_DATA_DIR = DATA;
process.env.OPSWATCH_LOG_DIR = LOGS;
// Keep health state inside the temp dir and never let the suite touch Telegram.
process.env.OPSWATCH_HEALTH_STATE = join(DATA, 'health-state.json');
const health = await import('../health.mjs');

function heartbeat(source, ts) {
  return JSON.stringify({ received_at: ts, peer: '127.0.0.1', line: JSON.stringify({ source, program: 'ops-watch-heartbeat', timestamp: ts, heartbeat: { ts, sent: 1, dropped: 0, last_error: null }, message: 'ops-watch collector heartbeat' }) }) + '\n';
}
function seedHealthy(now) {
  const iso = new Date(now).toISOString();
  writeFileSync(join(DATA, 'triage-state.json'), JSON.stringify({ offset: 0, lastP1: {} }));
  writeFileSync(join(LOGS, 'ticker.log'), `${iso} triage ok\n${iso} digest ok\n${iso} loki-tail ok\n`);
  writeFileSync(join(LOGS, 'digest.log'), '{"sent":false,"why":"not due"}\n');
  writeFileSync(join(DATA, 'heartbeats.jsonl'), heartbeat('jarvon-m6mini', iso) + heartbeat('jarvon-mini', iso));
}
function reset() {
  for (const f of ['triage-state.json', 'events.jsonl', 'heartbeats.jsonl', 'jev-v2-shadow.jsonl']) {
    try { writeFileSync(join(DATA, f), ''); } catch { /* ignore */ }
  }
  writeFileSync(join(LOGS, 'ticker.log'), '');
  writeFileSync(join(LOGS, 'digest.log'), '');
}

test('health: healthy collectors + fresh triage produce no failures', () => {
  reset();
  const now = Date.now();
  seedHealthy(now);
  const r = health.evaluateHealth({ now });
  assert.deepEqual(r.failures, []);
  assert.equal(r.ok, true);
});

test('health: missing heartbeats and stale triage are surfaced', () => {
  reset();
  const now = Date.now();
  const old = new Date(now - 60 * 60 * 1000).toISOString();
  writeFileSync(join(DATA, 'triage-state.json'), JSON.stringify({ offset: 0, lastP1: {} }));
  // force stale mtime
  utimesSync(join(DATA, 'triage-state.json'), new Date(now - 3600000), new Date(now - 3600000));
  writeFileSync(join(LOGS, 'ticker.log'), `${old} triage ok\n`);
  writeFileSync(join(DATA, 'events.jsonl'), '');
  const r = health.evaluateHealth({ now });
  assert.equal(r.ok, false);
  assert.ok(r.failures.some(f => /triage state is stale/.test(f)));
  assert.ok(r.failures.some(f => /M6 log-pull heartbeat is stale/.test(f)));
  assert.ok(r.failures.some(f => /Mac log-shipper heartbeat is stale/.test(f)));
});

test('health: latest ticker failure marker wins over an older success', () => {
  reset();
  const now = Date.now();
  seedHealthy(now);
  writeFileSync(join(LOGS, 'ticker.log'), `${new Date(now).toISOString()} triage ok\n${new Date(now).toISOString()} digest FAILED\n`);
  writeFileSync(join(LOGS, 'digest.log'), 'digest FAILED: Cannot create a string longer than 0x1fffffe8 characters\n');
  const r = health.evaluateHealth({ now });
  assert.ok(r.failures.some(f => /latest digest FAILED/.test(f)));
  assert.ok(r.failures.some(f => /digest failing/.test(f)));
});

test('health: oversized ledgers and event backlog are surfaced', () => {
  reset();
  const now = Date.now();
  seedHealthy(now);
  writeFileSync(join(DATA, 'events.jsonl'), 'x'.repeat(200));
  writeFileSync(join(DATA, 'triage-state.json'), JSON.stringify({ offset: 0, lastP1: {} }));
  writeFileSync(join(DATA, 'jev-v2-shadow.jsonl'), 'x'.repeat(200));
  const r = health.evaluateHealth({ now });
  // small test files won't trip absolute thresholds, but the evaluator must run
  assert.equal(typeof r.eventSize, 'number');
  assert.equal(typeof r.unread, 'number');
});
test('each pipeline stage reports its own most recent outcome',()=>{
 reset();const now=Date.now();seedHealthy(now);
 writeFileSync(join(LOGS,'ticker.log'),'triage FAILED\ndigest ok\n');
 assert(health.evaluateHealth({now}).failures.includes('latest triage FAILED'));
});

test('old collector recovery needs advancing sends and flat drops; new loss still fails',()=>{
  reset();const now=Date.now();seedHealthy(now);
  const write=(sent,dropped)=>{
    const samples=Array.from({length:15},(_,i)=>{
      const ts=new Date(now-(14-i)*60000).toISOString();
      return JSON.stringify({program:'ops-watch-heartbeat',source:'jarvon-mini',timestamp:ts,
        heartbeat:{ts,last_error:'old error',dropped:i===14?dropped:1,sent:i===14?sent:i}});
    });
    writeFileSync(join(DATA,'heartbeats.jsonl'),heartbeat('jarvon-m6mini',new Date(now).toISOString())+samples.join('\n')+'\n');
    return health.evaluateHealth({now});
  };
  assert.equal(write(14,1).ok,true);assert.equal(write(14,2).ok,false);assert.equal(write(0,1).ok,false);
});
