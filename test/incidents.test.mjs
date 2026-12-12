import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {observe,replay,transition,shadow} from '../incidents.mjs';
import {groupItems,rateGroups} from '../cards.mjs';
import {isQuietHoursCT} from '../lib.mjs';
const dir=mkdtempSync(join(tmpdir(),'incident-test-'));
process.env.OPSWATCH_DATA_DIR=dir;
process.env.OPSWATCH_DISABLE_QWEN='1';
const {deliver,quietDelivery}=await import('../triage.mjs');
const t=Date.parse('2026-12-12T07:00Z');
const obj={key:'demo',sig:'abc',level:'P2',at:t};
const mk=(level,program='example',host='node-a')=>({cluster:{source:'test',program,host,sig:program,count:1,samples:[]},verdict:{level,why:'synthetic'}});
test('repeat, ack, escalation, two positive probes, post-resolution recurrence',()=>{
 const state={};const {id}=observe(state,obj);assert(transition(state,id,'ack',t+1));
 assert.equal(observe(state,{...obj,at:t+2}).action,'repeat');
 assert.equal(observe(state,{...obj,at:t+3,level:'P1'}).action,'escalate');
 assert(transition(state,id,'healthy',t+4));assert(!transition(state,id,'healthy',t+5));
 assert(transition(state,id,'healthy',t+60004));assert.equal(Object.values(state)[0].status,'resolved');
 assert.notEqual(observe(state,{...obj,at:t+60006}).id,id);
});
test('no inferred recovery; no merge across hosts or long gaps',()=>{
 const state={};const a=observe(state,obj);assert.notEqual(observe(state,{...obj,key:'other'}).id,a.id);
 assert.equal(observe(state,{...obj,at:t-1}).action,'ignored');
 assert.notEqual(observe(state,{...obj,at:t+7*3600000}).id,a.id);
});
test('new failure interrupts recovery; emergency never demoted',()=>{
 const state={};const a=observe(state,obj);transition(state,a.id,'healthy',t+1);
 assert.equal(observe(state,{...obj,at:t+2}).action,'escalate');
 for(const at of [t+3,t+4])assert.equal(observe(state,{...obj,at,level:'P0'}).action,'urgent');
});
test('shadow durable across calls, no raw sample, replay isolated',()=>{
 const x=mk('P1');x.cluster.samples=['sensitive-test-marker'];shadow(dir,[x],t,'one');shadow(dir,[x],t+5,'two');
 const data=readFileSync(join(dir,'incident-transitions.jsonl'),'utf8');assert(!data.includes('sensitive-test-marker'));
 assert.deepEqual(data.trim().split('\n').map(l=>JSON.parse(l).action),['open','repeat']);
 const rows=[{ts:new Date(t).toISOString(),key:'test',items:[obj]}];assert.equal(replay([...rows,...rows,{}]).incomplete,1);
});
test('quiet hours honor DST, midnight, 06:00 and approved exceptions',()=>{
 for(const iso of ['2026-12-12T06:00Z','2026-07-12T05:00Z','2026-11-01T06:30Z','2026-11-01T07:30Z'])assert(isQuietHoursCT({},new Date(iso)));
 assert(!isQuietHoursCT({},new Date('2026-12-12T12:00Z')));
 for(const name of ['m5max-watchdog','lab-sentinel'])assert(!quietDelivery({meta:[{program:name}]},{},t));
});
test('night sends are silent except emergencies; P0 above volume cap',async()=>{
 const sent=[];const send=async(_,o)=>{sent.push(o);return {result:{message_id:sent.length}}};
 const opts={cfg:{pings:{max_per_cycle:1}},pingState:{lastP1:{}},now:t,send};
 await deliver([mk('P1')],opts);assert(sent[0].silent);
 await deliver([mk('P1','z'),mk('P0','a'),mk('P0','b')],opts);
 assert.deepEqual(sent.map(s=>s.silent),[true,false,false]);
});
test('missing receipt never marks a card delivered',async()=>{
 const state={lastP1:{}};const d=await deliver([mk('P1','receipt')],{cfg:{},pingState:state,now:t,send:async()=>({})});
 assert.equal(d.sendFailed.length,1);assert.deepEqual(state.lastP1,{});
});
test('service names respect host scope and unknown origins stay unknown',async()=>{
 const cfg={names_by_host:{'node-a':{'omlx-serve':'Compute A'}},friendly_names:{'omlx-serve':'Wrong host'},origin_labels:{'store.example':'Storage'}};
 const groups=groupItems([mk('P1','omlx-serve'),mk('P1','omlx-serve','node-b')],{cfg});
 assert.deepEqual(groups.map(g=>g.title).sort(),['Compute A','Local model server (oMLX)']);
 for(const origin of ['store.example','other.example']){const x=mk('P1','cloudflared');x.cluster.samples=['dest='+origin];
 const [g]=await rateGroups(groupItems([x],{cfg}),{cfg,qwenFn:async()=>[{rating:'needs_attention',headline:'Unverified outage'}]});
 assert.match(g.headline,origin==='store.example'?/Storage/:/not confirmed/);assert(!g.headline.includes('Unverified'))}
});
import {relocate} from '../prepare-ledger.mjs';
test('relocation requires a known client and avoids the single-file mount',()=>{
 assert.match(relocate("new URL('decisions.log', import.meta.url)"),/data\/decisions-active\.jsonl/);
 assert.throws(()=>relocate('unknown'));
});
