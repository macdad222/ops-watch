// Build-time adapter for the independently shipped JEV client. No runtime config or data reads.
import {readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
export function relocate(source){
  const from="new URL('decisions.log', import.meta.url)";
  if(source.split(from).length!==2)throw Error('Unexpected decision client; review ledger path');
  return source.replace(from,"new URL('../data/decisions-active.jsonl', import.meta.url)");
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const p='jev/jev-gate.mjs';writeFileSync(p,relocate(readFileSync(p,'utf8')));
}
