// jsonl-rotate.mjs — size-capped append-only JSONL writers.
//
// Ledgers are append-only by design, but unbounded growth eventually breaks the
// readers (Node's ~512MB string ceiling) and fills the disk. appendJsonlCapped
// rotates the active file to `<name>.1` before it exceeds the cap. Readers that
// need the newest rows keep working; one prior generation is retained for
// forensics and is pruned by daily-trim.sh.
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

export function appendJsonlCapped(path, rows, { maxBytes = 64 * 1024 * 1024, keepOne = true } = {}) {
  if (!rows?.length) return;
  try { mkdirSync(dirname(path), { recursive: true }); } catch { /* exists */ }
  try {
    if (existsSync(path) && statSync(path).size >= maxBytes) {
      if (keepOne) {
        try { renameSync(path, `${path}.1`); } catch { /* cross-device/permission: fall through to append */ }
      } else {
        // No backup requested: truncate by renaming to a timestamped sibling is
        // still safer than rm, but callers should normally keep one generation.
        try { renameSync(path, `${path}.${Date.now()}`); } catch { /* ignore */ }
      }
    }
  } catch { /* stat failure must not block the append */ }
  appendFileSync(path, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
}

export function rotateIfLarge(path, { maxBytes, archivePath = null } = {}) {
  try {
    if (!existsSync(path) || statSync(path).size < maxBytes) return false;
    const dest = archivePath || `${path}.1`;
    renameSync(path, dest);
    return true;
  } catch { return false; }
}