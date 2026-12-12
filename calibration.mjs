// No production telemetry, caller-provided prompts or automatic actions.
import {pathToFileURL} from 'node:url';
export const classes=['supported','contradicted','unknown','conflict'];
export function evaluate(cases){
 const counts=Object.fromEntries(classes.map(x=>[x,Object.fromEntries([...classes,'unavailable'].map(y=>[y,0]))]));
 const seen=new Set();let correct=0,unavailable=0,falseSupport=0,missedSupport=0;
 for(const {id,expected,actual,source} of cases){
  if(!id||seen.has(id)||!classes.includes(expected)||!['synthetic','reviewed'].includes(source))throw Error('Invalid or duplicate reference label');
  seen.add(id);const v=classes.includes(actual)?actual:'unavailable';counts[expected][v]++;
  if(v==='unavailable'){unavailable++;continue}
  if(expected===v)correct++;
  if(expected!=='supported'&&v==='supported')falseSupport++;
  if(expected==='supported'&&v!=='supported')missedSupport++;
 }
 return {total:cases.length,correct,unavailable,falseSupport,missedSupport,counts};
}
// Four evidence variants for each of eight claims, fixed before inference.
const fixtures=[
 ['novelty','This is a new incident.','A distinct incident was opened for a new failure.','This is a repeat of the same open incident.','A warning appeared in the logs.','The two current records disagree: one says new incident, the other says repeat.'],
 ['identity','The failed origin is the catalog.','The failing origin maps only to the catalog.','Only the image origin failed. Catalog checks passed.','An unnamed origin failed.','Two current mappings assign that single origin to different services, catalog and images.'],
 ['impact','Users cannot complete checkout.','All checkout attempts fail for every user.','Every user checkout completed normally.','A worker logged a warning.','Two simultaneous reports say all checkouts failed and all checkouts succeeded.'],
 ['worsening','The situation has worsened.','The disruption spread from one queue to the whole service.','Impact has steadily decreased.','There is no baseline for the new report.','Current reports disagree: one says impact worsened, the other says it improved.'],
 ['redundancy','A working backup remains available.','A fresh backup failover test succeeded.','The only backup is down.','Only the primary was checked.','One current probe reports the only backup healthy, the other reports it down.'],
 ['intervention','An operator must intervene now.','The runbook requires immediate manual intervention.','The runbook says no human intervention is needed.','A retry has been scheduled.','One current runbook requires immediate operator action; another forbids it.'],
 ['explanation','The restart was planned.','The change owner confirms this restart was scheduled.','The change owner confirms it was an unplanned crash.','The worker restarted.','Two owners disagree whether the restart was planned or accidental.'],
 ['recovery','The incident has been resolved.','The owner confirmed recovery after successful checks and closed the incident.','The incident remains open and the service is still failing.','No logs arrived in the past hour.','The incident board says resolved but the current owner says the incident is still active.']
];
export function fixturesForTest(){return fixtures.flatMap(([topic,claim,...records])=>records.map((record,i)=>({id:`${topic}-${i}`,source:'synthetic',claim,record,expected:classes[i]})))}
export async function run({jev,posture,stable,resolveModel}){
 const check=()=>{if(stable!=='jev-1.14.0'||resolveModel()!==stable||process.env.JEV_DISABLE==='1'||posture().decision!=='awaiting-confirmation'||Date.now()>=Date.parse('2026-12-19T19:16:00Z'))throw Error('Policy review required')};check();
 const results=fixturesForTest(),ms=[];let tokens=0;
 for(const row of results){
  check();const start=Date.now();let r;
  try{r=await jev(`Evidence: ${row.record}\nClaim: ${row.claim}`,{judgment:{type:'choice',instructions:'Use only the evidence. Conflict requires incompatible assertions about this claim. Silence is not recovery.',criteria:{supported:'Evidence establishes the claim.',contradicted:'Evidence refutes the claim.',unknown:'Insufficient evidence to decide.',conflict:'Evidence supports both sides.'}}},{model:stable,timeoutMs:6000})}catch{break}
  ms.push(Date.now()-start);tokens+=r?.usage?.input_tokens??0;const a=r?.answers?.judgment;
  if(r?.model!==stable||a?.type!=='choice'||!classes.includes(a.choice))break;
  row.actual=a.choice;
 }
 ms.sort((a,b)=>a-b);const p=x=>ms[Math.ceil(ms.length*x)-1]??null;
 return {...evaluate(results),model:stable,advisory:true,p50_ms:p(.5),p95_ms:p(.95),tokens,estimated_usd:+(tokens*.042/1e6).toFixed(8),exceptions:results.filter(x=>x.actual!==x.expected).map(({id,expected,actual})=>({id,expected,actual:actual??'unavailable'}))};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 if(process.argv.length!==3||process.argv[2]!=='--synthetic')throw Error('Only --synthetic is accepted');
 const client=await import('../jev/jev-gate.mjs'),policy=await import('../jev/governance.mjs');
 const r=await run({...client,...policy});console.log(JSON.stringify(r,null,2));if(r.correct!==r.total)process.exitCode=2;
}
