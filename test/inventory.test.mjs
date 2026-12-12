import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {compile,loadInventory,recordInventory,annotate} from '../inventory.mjs';
import {groupItems,renderCardHtml} from '../cards.mjs';
const spec=JSON.parse(readFileSync(new URL('../examples/inventory.example.json',import.meta.url)));
const at=Date.parse(spec.verifiedAt);
const probes=(a,b)=>({main:{at,ok:a},spare:{at,ok:b}});
const env=mkdtempSync(join(tmpdir(),'inventory-'));process.env.OPSWATCH_DATA_DIR=env;
const {deliver}=await import('../triage.mjs');
const item=(host='beta')=>({cluster:{source:'example',host,program:'engine',sig:'abcd',samples:[],count:1},verdict:{level:'P1',why:'example'}});
test('aliases collapse; same process on another host stays distinct',()=>{
 const inv=compile(spec,{},at);assert.equal(inv.hosts,3);assert.equal(inv.lookup('ALPHA.EXAMPLE','Engine').id,'main');assert.equal(inv.lookup('beta','engine').id,'spare');assert.equal(inv.lookup('hub','engine'),null);
});
for(const [a,b,state] of [[true,true,'redundant'],[true,false,'reduced-redundancy'],[false,true,'using-fallback'],[false,false,'all-probes-failed'],[null,true,'unknown']])test('route '+state,()=>{
 const inv=compile(spec,probes(a,b),at);assert.equal(inv.describe('route').state,state);assert.equal(inv.describe('link').pools[0].state,state);
});
test('stale or future health never establishes impact',()=>{
 for(const t of [at-180001,at+1]){const data=probes(true,false);data.main.at=t;assert.equal(compile(spec,data,at).describe('route').state,'unknown')}
 assert.equal(compile(spec,{},at+31*86400000).lookup('hub','router'),null);
});
test('cycles, dangling links, invalid windows and duplicate aliases are rejected',()=>{
 for(const change of [x=>x.hosts.beta.push('ALPHA'),x=>x.services[3].depends=['route'],x=>x.services[1].depends=['gone'],x=>x.maintenance.push({service:'main',start:'x',end:'y'}),x=>x.services[0].pool=['main','main']]){const v=structuredClone(spec);change(v);assert.throws(()=>compile(v,{},at))}
});
test('maintenance is time bounded and informational only',()=>{
 const x=structuredClone(spec);x.maintenance=[{service:'spare',start:spec.verifiedAt,end:new Date(at+60000).toISOString()}];
 assert(compile(x,{},at).describe('spare').planned);assert(!compile(x,{},at+60000).describe('spare').planned);
});
test('missing and malformed inventory degrade to normal operation',()=>{
 assert.equal(loadInventory(env).status,'absent');mkdirSync(join(env,'inventory'));writeFileSync(join(env,'inventory/services.json'),'{');assert.equal(loadInventory(env).status,'invalid');
});
test('aggregate coverage distinguishes missing, moved and unknown without raw samples',()=>{
 const c=recordInventory(env,compile(spec,{},at),[item().cluster,item('hub').cluster,item('').cluster,{host:'alpha',program:'other',samples:['private marker']}]);assert.deepEqual([c.matched,c.possibleMove,c.missingIdentity,c.unmapped],[1,1,1,1]);assert(!readFileSync(join(env,'service-coverage.json'),'utf8').includes('private marker'));
});
test('do not infer a single service for mixed cards',()=>{
 const inv=compile(spec,{},at);const group={meta:[item('alpha').cluster,item('beta').cluster]};annotate([group],inv);assert(!group.serviceContext);
});
test('enrichment follows classification; receipt and alert severity unchanged',async()=>{
 const inv=compile(spec,probes(true,false),at);let body='';const result=await deliver([item()],{inventory:inv,cfg:{},pingState:{lastP1:{}},now:at,rateFn:async groups=>groups.map(g=>{assert(!g.serviceContext);return {...g,rating:'needs_attention'}}),send:async text=>{body=text;return {result:{message_id:11}}}});
 assert.equal(result.sent.length,1);assert.match(body,/redundancy reduced/);assert.match(body,/needs attention/);
});
test('missing probes preserve identity, stale registry supplies no context',()=>{
 const root=mkdtempSync(join(tmpdir(),'offline-'));mkdirSync(join(root,'inventory'));
 writeFileSync(join(root,'inventory/services.json'),JSON.stringify(spec));
 const inv=loadInventory(root,at);assert.equal(inv.status,'ready');assert.equal(inv.pools[0].state,'unknown');
 const group=groupItems([item()]);annotate(group,inv);assert.match(group[0].serviceContext,/Health unverified/);
 assert.equal(loadInventory(root,at+31*86400000).status,'stale');
});
test('maintenance cannot silence a priority emergency or alter its severity',async()=>{
 const x=structuredClone(spec);x.maintenance=[{service:'spare',start:spec.verifiedAt,end:new Date(at+60000).toISOString()}];
 const inv=compile(x,probes(true,false),at);const p=item();p.verdict.level='P0';let delivered=false;
 const r=await deliver([p],{cfg:{quiet_hours_ct:{start:'00:00',end:'23:59'}},inventory:inv,pingState:{lastP1:{}},now:at,
 send:async(body,opt)=>{assert.match(body,/planned maintenance/);assert.match(body,/needs attention/);assert(!opt.silent);delivered=true;return {result:{message_id:18}}}});
 assert(delivered);assert.equal(r.sent[0].verdict.level,'P0');
});
