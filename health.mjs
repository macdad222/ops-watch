#!/usr/bin/env node
// health.mjs — ops-watch self-monitoring. A broken monitor must not look like
// a quiet network. Runs every ticker cycle (cheap, local-only) and alerts on
// actionable failures, with a daily heartbeat so silence is also visible.
//
//   node health.mjs              # evaluate + alert on transitions
//   node health.mjs --dry        # print JSON, never send
//   node health.mjs --test       # synthetic failure through the send path
//
// State: data/health-state.json (last alert per failure + last heartbeat).
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {loadInventory} from './inventory.mjs';
import { sendTelegram } from './notify.mjs';
import { loadOpsConfig, isQuietHoursCT } from './lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = process.env.OPSWATCH_DATA_DIR || join(HERE, 'data');
const LOGS = process.env.OPSWATCH_LOG_DIR || join(HERE, 'logs');
const STATE = process.env.OPSWATCH_HEALTH_STATE || join(DATA, 'health-state.json');
const NOW = Date.now();

function ageMs(path) {
  try { return NOW - statSync(path).mtimeMs; } catch { return null; }
}
function fmtAge(ms) {
  if (ms === null) return 'never seen';
  if (!Number.isFinite(ms)) return 'unknown';
  if (ms < 60000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3600000) return `${Math.round(ms / 60000)}m`;
  return `${(ms / 3600000).toFixed(1)}h`;
}
function readJson(path, fallback = null) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; }
}
function readTail(path, bytes = 64 * 1024) {
  try {
    const size = statSync(path).size;
    const start = Math.max(0, size - bytes);
    const fd = openSync(path, 'r');
    const buf = Buffer.alloc(size - start);
    try { readSync(fd, buf, 0, buf.length, start); } finally { closeSync(fd); }
    return buf.toString('utf8');
  } catch { return ''; }
}
function lastLine(text) {
  const lines = text.split('\n').filter(Boolean);
  return lines.at(-1) || '';
}
// Heartbeats arrive as normal events, so the container can observe collectors
// on other hosts (their local health files are not mounted here).
function recentHeartbeats(path, bytes = 8 * 1024 * 1024) {
  const found = new Map();
  const history = new Map();
  const text = readTail(path, bytes);
  for (const line of text.split('\n')) {
    if (!line || !line.includes('ops-watch-heartbeat')) continue;
    try {
      const outer = JSON.parse(line);
      const inner = outer.line ? JSON.parse(outer.line) : outer;
      if (inner.program !== 'ops-watch-heartbeat' || !inner.source) continue;
      if (!history.has(inner.source)) history.set(inner.source,[]);
      const samples=history.get(inner.source); samples.push(inner.heartbeat);
      if(samples.length>15)samples.shift();
      const prev = found.get(inner.source);
      if (!prev || Date.parse(inner.timestamp || 0) >= Date.parse(prev.timestamp || 0)) found.set(inner.source, inner);
    } catch { /* torn/partial line */ }
  }
  for(const [source,rows] of history){
    const latest=found.get(source);
    if(latest?.heartbeat?.last_error && rows.length===15 && rows.at(-1)===latest.heartbeat){
      // Old shippers never cleared last_error on ordinary successful batches.
      // Preserve loss history while reporting actual recovery as a note.
      const first=rows[0],last=rows.at(-1);
      const span=Date.parse(last.ts)-Date.parse(first?.ts);
      if(span>=600000 && span<=1200000 && last.sent>first.sent &&
        rows.every((h,i)=>h && Number.isFinite(h.sent) && Number.isFinite(h.dropped) && h.dropped===first.dropped &&
          h.last_error===first.last_error && (!i || (h.sent>=rows[i-1].sent && Date.parse(h.ts)>Date.parse(rows[i-1].ts))))) latest.historicalLoss=true;
    }
  }
  return found;
}
function heartbeatAge(hb, now) {
  const ts = Date.parse(hb?.heartbeat?.ts || hb?.timestamp || '');
  return Number.isFinite(ts) ? now - ts : null;
}

export function evaluateHealth({ now = NOW } = {}) {
  const cfg = loadOpsConfig();
  const failures = [];
  const notes = [];
  const inv=loadInventory(DATA,now);
  if(inv.status==='invalid'||inv.status==='stale') notes.push(`Service inventory ${inv.status}; enrichment skipped`);
  for(const pool of inv.pools??[])if(pool.state!=='redundant')notes.push(`Backend pool ${pool.id}: ${pool.state}`);

  const coverage = readJson(join(DATA,'service-coverage.json'),{});
  if(inv.status==='ready' && coverage.possibleMove>0 && now-coverage.at<900000)notes.push(`Unexpected service placement: ${coverage.possibleMove} clusters; verify mappings`);
  const triageAge = ageMs(join(DATA, 'triage-state.json'));
  if (triageAge === null) failures.push('triage state has never been written');
  else if (triageAge > 15 * 60 * 1000) failures.push(`triage state is stale (${fmtAge(triageAge)})`);

  // ticker.sh logs explicit success/failure markers, so the last marker is the
  // current state, not an ancient failure that was later fixed.
  const tickerLog = readTail(join(LOGS, 'ticker.log'));
  for (const stage of ['triage', 'digest', 'loki-tail']) {
    const marker = [...tickerLog.matchAll(new RegExp(`${stage} (?:ok|FAILED)`, 'g'))].at(-1)?.[0];
    if (marker?.endsWith('FAILED')) failures.push(`latest ${marker}`);
  }

  const digestLog = readTail(join(LOGS, 'digest.log'));
  const lastDigest = lastLine(digestLog);
  if (lastDigest.startsWith('digest FAILED:')) failures.push(`digest failing: ${lastDigest.slice(0, 140)}`);

  const eventsPath = join(DATA, 'events.jsonl');
  const eventSize = existsSync(eventsPath) ? statSync(eventsPath).size : 0;
  const state = readJson(join(DATA, 'triage-state.json'), { offset: 0 });
  const unread = Math.max(0, eventSize - (Number(state.offset) || 0));
  if (eventSize > 500 * 1024 * 1024) failures.push(`events.jsonl is ${(eventSize / 1048576).toFixed(0)}MB`);
  if (unread > 50 * 1024 * 1024) failures.push(`triage backlog is ${(unread / 1048576).toFixed(0)}MB`);

  for (const [name, maxMb] of [['decisions-active.jsonl', 65], ['jev-v2-shadow.jsonl', 160], ['digest-queue.jsonl', 96], ['held.jsonl', 96]]) {
    const p = join(DATA, name);
    if (existsSync(p)) {
      const mb = statSync(p).size / 1048576;
      if (mb > maxMb) failures.push(`${name} is ${mb.toFixed(0)}MB`);
    }
  }

  // Heartbeats are diverted to their own small file by the receiver so they
  // cannot be buried by a multi-GB firewall stream or lost on rotation.
  // Fall back to the main stream for pre-split deployments.
  const heartbeatPath = join(DATA, 'heartbeats.jsonl');
  const beats = existsSync(heartbeatPath)
    ? recentHeartbeats(heartbeatPath, 4 * 1024 * 1024)
    : recentHeartbeats(eventsPath);
  const collector = beats.get('jarvon-m6mini');
  const collectorAge = heartbeatAge(collector, now);
  if (collectorAge === null || collectorAge > 5 * 60 * 1000) {
    failures.push(`M6 log-pull heartbeat is stale (${fmtAge(collectorAge)})`);
  } else if (collector?.heartbeat?.last_error) {
    failures.push(`M6 log-pull: ${String(collector.heartbeat.last_error).slice(0, 140)}`);
  }
  const shipper = beats.get('jarvon-mini');
  const shipperAge = heartbeatAge(shipper, now);
  if (shipperAge === null || shipperAge > 5 * 60 * 1000) {
    failures.push(`Mac log-shipper heartbeat is stale (${fmtAge(shipperAge)})`);
  } else if (shipper?.historicalLoss) {
    notes.push('Mac log-shipper: historical loss; sends advancing without new drops across 15 heartbeats');
  } else if (shipper?.heartbeat?.last_error) {
    failures.push(`Mac log-shipper: ${String(shipper.heartbeat.last_error).slice(0, 140)}`);
  }
  if (cfg?.health?.enabled === false) notes.push('health disabled in config');
  return { ok: failures.length === 0, failures, notes, eventSize, unread, triageAge };
}

function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

export async function runHealth({ send = sendTelegram, now = NOW, force = false } = {}) {
  const result = evaluateHealth({ now });
  const state = readJson(STATE, { alerts: {}, lastHeartbeat: 0 });
  const quiet = isQuietHoursCT(loadOpsConfig(), new Date(now));
  const key = result.failures.join('|');
  const last = state.alerts?.[key] || 0;
  const cooldownMs = 6 * 3600 * 1000;
  let sent = false;
  if (result.failures.length && (force || now - last > cooldownMs)) {
    await send(`🩺 <b>ops-watch needs attention</b>\n${result.failures.map(f => `• ${esc(f)}`).join('\n')}`, {silent:quiet});
    state.alerts = state.alerts || {};
    state.alerts[key] = now;
    sent = true;
  }
  const heartbeatDue = now - (state.lastHeartbeat || 0) > 24 * 3600 * 1000;
  if (heartbeatDue && result.ok && !quiet) {
    if (result.ok) await send(`💚 ops-watch daily heartbeat: healthy. events=${(result.eventSize / 1048576).toFixed(1)}MB unread=${(result.unread / 1048576).toFixed(1)}MB`);
    state.lastHeartbeat = now;
    sent = true;
  }
  writeFileSync(STATE, JSON.stringify(state));
  return { ...result, sent };
}

async function main() {
const args = process.argv.slice(2);
if (args.includes('--dry')) {
  console.log(JSON.stringify(evaluateHealth(), null, 2));
} else if (args.includes('--test')) {
  const r = await runHealth({ force: true, send: async body => { console.log('TEST ALERT:\n' + body); return { result: { message_id: 1 } }; } });
  console.log(JSON.stringify(r));
} else {
  const r = await runHealth().catch(e => { console.error('health FAILED:', e.message); process.exit(1); });
  console.log(JSON.stringify(r));
}
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
