#!/usr/bin/env node
// Local aggregate report. No provider requests or notification changes.
import {join,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {readJsonlTailWithRotated} from './jsonl-tail.mjs';
const ratio=(a,b)=>b?+(a/b).toFixed(6):null;
const binary=x=>x==='ping'||x==='hold';
const num=x=>Number.isFinite(x)&&x>=0?x:0;
const bucket=()=>({hold_hold:0,hold_ping:0,ping_hold:0,ping_ping:0});
function finish(m){const paired=Object.values(m).reduce((a,b)=>a+b,0);return {paired,agreement:ratio(m.hold_hold+m.ping_ping,paired),matrix:m}}
const count=(a,k)=>a[k]=(a[k]??0)+1;
export function report(input,{now=Date.now(),hours=24,pin='jev-1.14.0'}={}){
 if(!Number.isFinite(hours)||hours<=0||hours>720)throw Error('Hours must be in (0,720]');
 const cut=now-hours*3600000,cycles=new Map(),versions={},latencies=[];
 let invalid=0,attempts=0,retries=0,splits=0,failed=0,tin=0,tout=0,drift=0,missingModel=0;
 const rows=[];
 for(const r of input.rows){
  const at=Date.parse(r?.ts);if(!Number.isFinite(at)||at>now||!r.cycle_id){invalid++;continue}if(at<cut)continue;
  if(!r.sig&&r.type!=='call'){invalid++;continue}
  if(!cycles.has(r.cycle_id))cycles.set(r.cycle_id,{at,models:new Set()});
  const c=cycles.get(r.cycle_id);c.at=Math.min(c.at,at);
  if(r.type!=='call'){rows.push(r);continue}
  attempts++;tin+=num(r.tokens_in);tout+=num(r.tokens_out);
  if(r.retry){retries++;continue}
  if(r.split&&!r.ok&&r.clusters===undefined){splits++;continue}
  if(r.ok!==true){failed++;continue}
  const m=/^jev-\d+\.\d+\.\d+$/.test(r.jev_model)?r.jev_model:'unknown';
  count(versions,m);c.models.add(m);if(m==='unknown')missingModel++;else if(m!==pin)drift++;
  if(Number.isFinite(r.latency_ms))latencies.push(r.latency_ms);
 }
 const totals={scored:0,prestep:0,cap:0,providerOrParse:0,otherUnscored:0,invalidDecision:0},byModel={},matrix=bucket();
 const cross={};const seen=new Set();let duplicate=0;
 for(const r of rows){
  const key=JSON.stringify([r.cycle_id,r.sig]);if(seen.has(key))duplicate++;seen.add(key);
  const b=r.v2_decision,a=r.v1_decision;
  const classify=x=>['ping','hold','digest','prestep','unscored'].includes(x)?x:'missing';
  count(cross,classify(a)+'_'+classify(b));
  if(b==='prestep')totals.prestep++;
  else if(b==='unscored'){
   if(/^v2-cap\b/.test(r.error||'')||/^v2-cap\b/.test(r.v2_reason||''))totals.cap++;
   else if(/jev|provider|unparsed|timeout/i.test(r.error||r.v2_reason||''))totals.providerOrParse++;
   else totals.otherUnscored++;
  }else if(binary(b)||b==='digest')totals.scored++;else totals.invalidDecision++;
  if(!binary(a)||!binary(b))continue;
  const models=cycles.get(r.cycle_id).models;
  const version=models.size===1?[...models][0]:models.size?'mixed':'unknown';
  const sub=byModel[version]??=bucket();sub[a+'_'+b]++;matrix[a+'_'+b]++;
 }
 const times=[...cycles.values()].map(c=>c.at).sort((a,b)=>a-b),first=times[0],last=times.at(-1);
 const span=times.length?(last-first)/3600000:null;
 const gaps=times.filter((t,i)=>i&&t-times[i-1]>450000).length;
 const partial=!times.length||first-cut>450000||now-last>450000||gaps>0||!!input.truncated||!!input.parseErrors||invalid>0||duplicate>0;
 latencies.sort((a,b)=>a-b);const pct=p=>latencies[Math.ceil(latencies.length*p)-1]??null;
 const terminal=attempts-retries-splits;
 return {schema:2,window_hours:hours,span_hours:span===null?null:+span.toFixed(3),partial,cycles:times.length,gaps,
  first:first===undefined?null:new Date(first).toISOString(),last:last===undefined?null:new Date(last).toISOString(),
  truncated:!!input.truncated,parse_errors:input.parseErrors??0,invalid,duplicate_cycle_signatures:duplicate,
  cluster_rows:rows.length,clusters_scored:totals.scored,coverage:ratio(totals.scored,rows.length),
  unscored_rows:totals.cap+totals.providerOrParse+totals.otherUnscored,prestep_holds:totals.prestep,totals,cross,
  ...finish(matrix),by_model:Object.fromEntries(Object.entries(byModel).map(([k,m])=>[k,finish(m)])),
  attempts,terminal,failed,retries,splits,v2_error_rate:ratio(failed,terminal),versions,pin,off_pin_calls:drift,missingModel,
  p50_ms:pct(.5),p95_ms:pct(.95),tokens:{in:tin,out:tout,estimated_observed_usd:+(tin*.042/1e6).toFixed(6)}};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const args=process.argv.slice(2),i=args.indexOf('--hours'),hours=i<0?24:Number(args[i+1]);
 const root=process.env.OPSWATCH_DATA_DIR||join(dirname(fileURLToPath(import.meta.url)),'data');
 const data=readJsonlTailWithRotated(join(root,'jev-v2-shadow.jsonl'),{maxBytes:128*1024*1024,maxRows:400000,sinceMs:Date.now()-hours*3600000});
 const r=report(data,{hours});
 if(args.includes('--json'))console.log(JSON.stringify(r,null,2));else{
  console.log(`${r.partial?'PARTIAL':'Observed'}: ${r.span_hours??'unknown'}h span / ${hours}h requested; ${r.cycles} cycles, ${r.gaps} gaps`);
  console.log(`Scored ${r.clusters_scored}/${r.cluster_rows}; pre-step ${r.prestep_holds}; cap ${r.totals.cap}; provider/parse ${r.totals.providerOrParse}`);
  console.log(`Binary agreement (not accuracy): ${r.agreement??'N/A'} on ${r.paired} pairs; V1 rows / V2 columns`,r.matrix);
  console.log('By V2 model',r.by_model);console.log('Recorded calls',r.versions,`terminal failures ${r.failed}/${r.terminal}; p95 ${r.p95_ms??'N/A'} ms; observed input estimate $${r.tokens.estimated_observed_usd}`);
 }
}
