// jsonl-tail.mjs — bounded readers for append-only JSONL ledgers.
//
// Several ops-watch ledgers grew past Node's ~512MB string limit. readFileSync()
// on those files throws ERR_STRING_TOO_LONG and took the daily digest down.
// These helpers read a bounded byte window from the END of a file, discard the
// partial first line, parse complete rows, and optionally keep only the last N.
// They never mutate the file and never throw on a missing/corrupt ledger.
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';

export const MB = 1024 * 1024;

export function readJsonlTail(path, { maxBytes = 64 * MB, maxRows = 200000, sinceMs = null, tsField = 'ts' } = {}) {
  const empty = { rows: [], bytesRead: 0, size: 0, truncated: false, parseErrors: 0 };
  try {
    if (!existsSync(path)) return empty;
    const size = statSync(path).size;
    if (!size) return { ...empty, size };
    const start = Math.max(0, size - maxBytes);
    const length = size - start;
    const buf = Buffer.alloc(length);
    const fd = openSync(path, 'r');
    try { readSync(fd, buf, 0, length, start); } finally { closeSync(fd); }
    let text = buf.toString('utf8');
    let truncated = start > 0;
    if (start > 0) {
      const nl = text.indexOf('\n');
      if (nl < 0) return { rows: [], bytesRead: length, size, truncated: true, parseErrors: 0 };
      text = text.slice(nl + 1);
    }
    const lines = text.split('\n');
    const rows = [];
    let parseErrors = 0;
    // Walk backwards so maxRows keeps the newest records and old rows are never
    // allowed to push recent ones out of the window.
    for (let i = lines.length - 1; i >= 0 && rows.length < maxRows; i--) {
      const line = lines[i];
      if (!line) continue;
      let row;
      try { row = JSON.parse(line); } catch { parseErrors++; continue; }
      if (sinceMs != null) {
        const t = Date.parse(row?.[tsField] || '');
        if (Number.isFinite(t) && t < sinceMs) {
          // Append-only files are chronological; once we cross the cutoff while
          // walking backwards, older rows are out of scope too.
          break;
        }
      }
      rows.push(row);
    }
    rows.reverse();
    return { rows, bytesRead: length, size, truncated, parseErrors };
  } catch {
    return empty;
  }
}

// Convenience: return just the rows.
export function readJsonlRows(path, opts = {}) {
  return readJsonlTail(path, opts).rows;
}

// Read the active file plus its one rotated generation. Caps rotate to
// `<file>.1`; a 24h digest window can straddle that boundary.
export function readJsonlTailWithRotated(path, opts = {}) {
  const current = readJsonlTail(path, opts);
  const prior = readJsonlTail(`${path}.1`, opts);
  const rows = [...prior.rows, ...current.rows];
  rows.sort((a, b) => {
    const ta = Date.parse(a?.ts || '');
    const tb = Date.parse(b?.ts || '');
    if (Number.isFinite(ta) && Number.isFinite(tb)) return ta - tb;
    return 0;
  });
  return {
    rows,
    bytesRead: current.bytesRead + prior.bytesRead,
    size: current.size + prior.size,
    truncated: current.truncated || prior.truncated,
    parseErrors: current.parseErrors + prior.parseErrors,
  };
}

// True when a file has grown beyond a byte budget. Used by retention/health.
export function fileExceeds(path, maxBytes) {
  try { return statSync(path).size > maxBytes; } catch { return false; }
}