import {readJsonlTailWithRotated} from './jsonl-tail.mjs';
import {join,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
export function rollup(input,now=Date.now(),hours=24){
 if(!Number.isFinite(hours)||hours<=0||hours>720)throw Error('Bad window');
 const start=now-hours*3600000,rows=input.rows.filter(x=>Date.parse(x.ts)>=start&&Date.parse(x.ts)<=now);
 const totals={cluster_rows:0,clusters_scored:0,cap:0,prestep:0,terminal:0,failed:0,inputs:0};
 const matrix={hold_hold:0,hold_ping:0,ping_hold:0,ping_ping:0};
 const versions={};let last=null,gaps=0;
 for(const r of rows){
  const ts=Date.parse(r.ts);if(last!==null&&ts-last>450000)gaps++;last=ts;
  for(const key of ['cluster_rows','clusters_scored','terminal','failed'])totals[key]+=r[key];
  totals.inputs+=r.tokens.in;totals.cap+=r.totals.cap;totals.prestep+=r.totals.prestep;
  for(const k of Object.keys(matrix))matrix[k]+=r.matrix[k];
  for(const [k,v] of Object.entries(r.versions))if(/^jev-\d+\.\d+\.\d+$/.test(k)||k==='unknown')versions[k]=(versions[k]??0)+v;
 }
 if(![...Object.values(totals),...Object.values(matrix)].every(n=>Number.isSafeInteger(n)&&n>=0))throw Error('Invalid counter');
 const first=Date.parse(rows[0]?.ts),paired=Object.values(matrix).reduce((a,b)=>a+b,0);
 return {hours,cycles:rows.length,span_hours:rows.length?+((last-first)/3600000).toFixed(3):null,
 partial:!!(input.truncated||input.parseErrors||!rows.length||first-start>450000||now-last>450000||gaps),gaps,versions,...totals,matrix,paired,
 agreement:paired?(matrix.hold_hold+matrix.ping_ping)/paired:null,coverage:totals.cluster_rows?totals.clusters_scored/totals.cluster_rows:null};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const root=process.env.OPSWATCH_DATA_DIR||join(dirname(fileURLToPath(import.meta.url)),'data');
 console.log(JSON.stringify(rollup(readJsonlTailWithRotated(join(root,'calibration-cycles.jsonl'),{maxBytes:20*1024*1024,maxRows:50000}),Date.now(),Number(process.argv[2]??24)),null,2));
}
