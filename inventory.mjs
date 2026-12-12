// Metadata only: no endpoint execution, log samples, network requests or notification decisions.
import {readFileSync,existsSync,writeFileSync,renameSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
const lower=s=>String(s??'').trim().toLowerCase();
const pair=(host,program)=>JSON.stringify([lower(host),lower(program)]);
const validId=s=>typeof s==='string' && /^[a-z0-9][a-z0-9._-]{0,79}$/.test(s);
const demand=v=>{if(!v)throw Error('Invalid or ambiguous inventory')};
const fresh=(ts,now,ttl)=>Number.isFinite(ts)&&ts<=now&&now-ts<=ttl;
export function compile(spec,probes={},now=Date.now()){
  demand(spec?.version===1 && Array.isArray(spec.services) && spec.services.length>0);
  const aliases=new Map(),keys=new Map(),byId=new Map(),users=new Map();
  const verified=Date.parse(spec.verifiedAt);
  demand(Number.isFinite(verified));
  for(const [id,names] of Object.entries(spec.hosts)){
    demand(validId(id)&&Array.isArray(names));
    for(const key of [id,...names].map(lower)){
      demand(key && !['n/a','unknown-host'].includes(key) && (!aliases.has(key)||aliases.get(key)===id));aliases.set(key,id);
    }
  }
  for(const s of spec.services){
    demand(validId(s.id)&&!byId.has(s.id)&&validId(s.program)&&Object.hasOwn(spec.hosts,s.host));
    demand(typeof s.label==='string'&&s.label.trim()&&s.label.length<=64&&!/[\r\n<>]/.test(s.label));
    demand(['critical','standard'].includes(s.tier));
    const k=pair(s.host,s.program);demand(!keys.has(k));keys.set(k,s);byId.set(s.id,s);
    if(s.pool)demand(Array.isArray(s.pool)&&s.pool.length>=2&&new Set(s.pool).size===s.pool.length);
    demand(Array.isArray(s.depends??[]));
  }
  const visiting=new Set(),done=new Set();
  function visit(id){
    if(done.has(id))return;
    demand(byId.has(id)&&!visiting.has(id));visiting.add(id);const s=byId.get(id);
    for(const dep of [...s.depends??[],...s.pool??[]]){
      visit(dep);if(!users.has(dep))users.set(dep,new Set());users.get(dep).add(id);
    }
    visiting.delete(id);done.add(id);
  }
  for(const id of byId.keys())visit(id);
  const planned=new Set();
  for(const w of spec.maintenance??[]){
    const a=Date.parse(w.start),b=Date.parse(w.end);demand(byId.has(w.service)&&a<b&&b-a<=86400000);
    if(a<=now&&now<b)planned.add(w.service);
  }
  const stale=!fresh(verified,now,30*86400000);
  function status(id){const p=probes?.[id];return p&&fresh(p.at,now,180000)&&typeof p.ok==='boolean'?(p.ok?'up':'down'):'unknown'}
  function availability(s){
    const pool=(s.pool??[]).map(status);
    if(!pool.length)return status(s.id);
    if(pool.includes('unknown'))return 'unknown';
    if(pool.every(x=>x==='down'))return 'all-probes-failed';
    if(pool.every(x=>x==='up'))return 'redundant';
    return pool[0]==='up'?'reduced-redundancy':'using-fallback';
  }
  function downstream(id){
    const ids=new Set();const pending=[id];
    while(pending.length){for(const k of users.get(pending.pop())??[])if(!ids.has(k)){ids.add(k);pending.push(k)}}
    return [...ids];
  }
  function describe(id){
    const s=byId.get(id);if(!s||stale)return null;
    const direct=[...users.get(id)??[]];
    const related=downstream(id).map(k=>byId.get(k)).filter(x=>x.pool);
    return {id,label:s.label,tier:s.tier,planned:planned.has(id),state:availability(s),
      dependents:direct.map(k=>byId.get(k).label),pools:related.map(x=>({label:x.label,state:availability(x)}))};
  }
  function lookup(host,program){const h=aliases.get(lower(host));return h?describe(keys.get(pair(h,program))?.id):null}
  function classify(host,program){
    if(!host||!program||['n/a','unknown-host'].includes(lower(host)))return 'missingIdentity';
    if(stale)return 'unmapped';
    if(lookup(host,program))return 'matched';
    if(programs.has(lower(program)))return 'possibleMove';
    return 'unmapped';
  }
  const programs=new Set(spec.services.map(x=>lower(x.program)));
  return {lookup,describe,classify,stale,status:stale?'stale':'ready',hosts:Object.keys(spec.hosts).length,services:byId.size,
    pools:[...byId.values()].filter(s=>s.pool).map(s=>({id:s.id,state:stale?'unknown':availability(s)}))};
}
function read(file){const st=lstatSync(file);demand(st.isFile()&&st.size<=1024*1024);return JSON.parse(readFileSync(file,'utf8'))}
export function loadInventory(dir,now=Date.now()){
 const base=join(dir,'inventory'),file=join(base,'services.json');
 if(!existsSync(file))return {status:'absent'};
 try{
   let probes={};try{probes=read(join(base,'probes.json'))}catch{/* missing observations mean unknown */}
   return compile(read(file),probes,now);
 }catch{return {status:'invalid'}}
}
export function summarizeInventory(inv,clusters){
 const stats={status:inv.status,hosts:inv.hosts,services:inv.services,pools:inv.pools,matched:0,unmapped:0,missingIdentity:0,possibleMove:0};
 for(const c of clusters){
   stats[inv.classify?.(c.host,c.program)??'unmapped']++;
 }
 return stats;
}
export function recordInventory(dir,inv,clusters){
 const stats=summarizeInventory(inv,clusters);
 if(inv.status!=='absent'){
   const dest=join(dir,'service-coverage.json'),tmp=dest+'.'+randomUUID();
   writeFileSync(tmp,JSON.stringify({...stats,at:Date.now()})+'\n',{mode:0o600,flag:'wx'});renameSync(tmp,dest);
 }
 return stats;
}
const meanings={unknown:'Health unverified',up:'Probe succeeded',down:'Probe failed',redundant:'All backends passed',
 'all-probes-failed':'All backend probes failed; verify user impact','reduced-redundancy':'Primary passed; redundancy reduced',
 'using-fallback':'Primary failed; fallback passed'};
// Enrich only after rating. Keep the existing card key, severity, grouping and delivery intact.
export function annotate(groups,inv){
 if(inv?.status!=='ready')return groups;
 for(const g of groups){
   const entries=g.meta.map(m=>inv.lookup(m.host,m.program));const s=entries[0];
   if(!s||entries.some(x=>x?.id!==s.id))continue;
   const detail=[s.label, s.tier+' priority'];
   if(s.planned)detail.push('planned maintenance');
   if(s.state!=='unknown'||s.pools.length)detail.push(meanings[s.state]);
   if(s.pools.length)detail.push(...s.pools.slice(0,2).map(p=>p.label+': '+meanings[p.state]));
   else if(s.dependents.length)detail.push('Potential dependency impact: '+s.dependents.slice(0,2).join(', '));
   g.serviceContext=detail.join(' · ');
 }
 return groups;
}
