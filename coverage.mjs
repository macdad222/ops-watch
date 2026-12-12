// Offline only: no inference, no decision writes, no raw evidence in output.
import {readJsonlTailWithRotated} from './jsonl-tail.mjs';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
const pin='jev-1.14.0';
const binary=x=>x==='ping'||x==='hold';
const probability=x=>Number.isFinite(x)&&x>=0&&x<=1;
export function audit(rows){
  const cycles=new Map(), seen=new Set(), selected=new Set(), proposed=new Set(), disagreements=new Set();
  const out={pin,cycles:0,excluded:0,eligible:0,slots:0,overlap:0,projectedOverlap:0,paired:0,pingHold:0,strongRoutine:0,lowV1Benign:0,holdPing:0,noScore:0,digest:0,prestep:0,cap:0,invalid:0};
  for(const r of rows){
    if(r?.mode!=='shadow'||!r.cycle_id){out.invalid++;continue}
    if(!cycles.has(r.cycle_id))cycles.set(r.cycle_id,[]);
    cycles.get(r.cycle_id).push(r);
  }
  for(const group of cycles.values()){
    const calls=group.filter(r=>r.type==='call'&&r.ok===true);
    const items=group.filter(r=>r.type!=='call');
    if(!calls.length||calls.some(r=>r.jev_model!==pin)||!items.length||items.some(r=>!r.sig)||new Set(items.map(r=>r.sig)).size!==items.length){out.excluded++;continue}
    out.cycles++;
    const capped=[],other=[];
    let slots=0,overlap=0;
    for(const r of items){
      const a=r.v1_decision,b=r.v2_decision;
      if(b==='prestep'){out.prestep++;continue}
      const cap=b==='unscored'&&r.error==='v2-cap';
      if(!cap&&!binary(b)&&b!=='digest'&&b!=='unscored'){out.invalid++;continue}
      seen.add(r.sig);out.eligible++;
      // Cap rows have no stored V1 probability. Their overlap is potential only.
      if(cap){out.cap++;if(binary(a))capped.push(r.sig);continue}
      slots++;selected.add(r.sig);
      if(!binary(a)){other.push(r.sig);continue}
      overlap++;proposed.add(r.sig);
      if(!probability(r.v1_benignProb)){out.noScore++;continue}
      if(b==='digest'){out.digest++;continue}
      if(!binary(b))continue;
      out.paired++;
      if(a==='ping'&&b==='hold'){out.pingHold++;disagreements.add(r.sig);
        if(probability(r.probs?.routine_noise)&&r.probs.routine_noise>=0.95)out.strongRoutine++;
        if(r.v1_benignProb<=0.1)out.lowV1Benign++}
      if(a==='hold'&&b==='ping')out.holdPing++;
    }
    // Keep all existing overlaps and at least half the original slots for discovery
    // when available. Replace only the tail of non-overlap slots.
    capped.sort((a,b)=>Number(proposed.has(a))-Number(proposed.has(b)));
    const swaps=Math.min(capped.length,Math.max(0,Math.floor(slots/2)-overlap));
    for(const sig of [...other.slice(0,other.length-swaps),...capped.slice(0,swaps)])proposed.add(sig);
    out.slots+=slots;out.overlap+=overlap;out.projectedOverlap+=overlap+swaps;
  }
  return {...out,uniquePingHold:disagreements.size,uniqueEligible:seen.size,uniqueSelected:selected.size,projectedUnique:proposed.size};
}
export function review(e={}){
  const minimum={days:7,paired:500,positive:30,negative:30};
  const blockers=Object.entries(minimum).filter(([k,n])=>!Number.isSafeInteger(e[k])||e[k]<n).map(([k])=>k);
  if(!probability(e.coverage)||e.coverage<0.9)blockers.push('coverage');
  for(const k of ['misses','criticalMisses'])if(e[k]!==0)blockers.push(k);
  if(e.version!==pin)blockers.push('version');
  for(const k of ['complete','retentionConfirmed'])if(e[k]!==true)blockers.push(k);
  return {status:blockers.length?'shadow':'human-review',blockers};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const input=readJsonlTailWithRotated(join(process.env.OPSWATCH_DATA_DIR||'data','jev-v2-shadow.jsonl'),{maxBytes:128*1024*1024,maxRows:400000,sinceMs:Date.now()-86400000});
  console.log(JSON.stringify({sampleOnly:true,truncated:input.truncated,parseErrors:input.parseErrors,...audit(input.rows)}));
}
