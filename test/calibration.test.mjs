import test from 'node:test';import assert from 'node:assert/strict';
import {report} from '../compare-shadow.mjs';import {evaluate,fixturesForTest,run as judge} from '../calibration.mjs';
const now=Date.parse('2026-12-12T12:00Z');const row=(a,b,id='a')=>({ts:new Date(now).toISOString(),cycle_id:'c',sig:id,v1_decision:a,v2_decision:b});
const run=rows=>report({rows},{now});
test('no data is not zero errors or perfect agreement',()=>{const r=run([]);assert.equal(r.agreement,null);assert.equal(r.coverage,null);assert.equal(r.v2_error_rate,null);assert(r.partial)});
test('paired only, cap separate from error',()=>{
 const r=run([row('ping','ping'),row('hold','ping','b'),row(null,'hold','c'),row('ping','prestep','d'),row('digest','digest','e'),{...row('ping','unscored','f'),error:'v2-cap'},{...row(null,'unscored','g'),error:'jev error/unparsed'}]);
 assert.equal(r.agreement,.5);assert.equal(r.paired,2);assert.equal(r.clusters_scored,4);assert.equal(r.totals.cap,1);assert.equal(r.totals.providerOrParse,1);assert.equal(r.prestep_holds,1);assert.equal(r.failed,0);
});
test('retry and split parents not terminal; input pricing',()=>{
 const call={cycle_id:'c',type:'call',ts:new Date(now).toISOString(),ok:false};const r=run([{...call,retry:true},{...call,split:true},{...call,split:true,clusters:2},{...call,ok:true,tokens_in:1000000,tokens_out:2000,jev_model:'jev-1.14.0'},row('hold','hold')]);
 assert.equal(r.terminal,2);assert.equal(r.v2_error_rate,.5);assert.equal(r.tokens.estimated_observed_usd,.042);assert.equal(r.by_model['jev-1.14.0'].paired,1);
});
test('mixed versions stay separate',()=>{const r=run([row('ping','hold'),...['jev-1.13.0','jev-1.14.0'].map(jev_model=>({...row(),sig:null,type:'call',ok:true,jev_model}))]);assert.equal(r.by_model.mixed.paired,1);assert.equal(r.off_pin_calls,1)});
test('no samples or raw errors in output',()=>{const r=run([{...row('ping','hold'),features:{samples:['private marker']},error:'private marker'}]);assert(!JSON.stringify(r).includes('private marker'))});
test('gaps, malformed rows and duplicates visible',()=>{const r=run([row(),row(),{...row(),cycle_id:'b',ts:new Date(now-900000).toISOString()},{}]);assert.equal(r.invalid,1);assert.equal(r.gaps,1);assert.equal(r.duplicate_cycle_signatures,1);assert(r.partial)});
test('unavailable differs from unknown; mute is not truth',()=>{const a=evaluate([{id:'1',source:'reviewed',expected:'unknown',actual:'supported'},{id:'2',source:'reviewed',expected:'supported',actual:'unknown'},{id:'3',source:'synthetic',expected:'supported'}]);assert.deepEqual([a.falseSupport,a.missedSupport,a.unavailable],[1,1,1]);assert.throws(()=>evaluate([{id:'1',source:'mute',expected:'unknown'}]))});
test('32 balanced cases',()=>{const data=fixturesForTest();assert.equal(data.length,32);assert.equal(new Set(data.map(x=>x.id)).size,32);for(const c of ['supported','contradicted','unknown','conflict'])assert.equal(data.filter(x=>x.expected===c).length,8)});
test('deadline and model drift withhold requests',async()=>{let called=false;const o={jev:async()=>{called=true},resolveModel:()=> 'jev-1.14.0',stable:'jev-1.14.0',posture:()=>({decision:'switch-required'})};await assert.rejects(judge(o));await assert.rejects(judge({...o,stable:'jev-preview'}));assert(!called)});
test('full hourly sample becomes partial on truncation',()=>{const rows=Array.from({length:12},(_,i)=>({...row('hold','hold'),cycle_id:String(i),ts:new Date(now-300000*i).toISOString()}));assert(!report({rows},{now,hours:1}).partial);assert(report({rows,truncated:true},{now,hours:1}).partial)});
import {rollup} from '../rollup.mjs';
import {rateGroups,groupItems,renderCardMessages} from '../cards.mjs';
test('aggregate recalculates from counts, never averages percentages',()=>{
 const a=run([row('ping','hold')]),b=run([row('ping','ping'),row('hold','hold','b')]);
 const r=rollup({rows:[{...a,ts:new Date(now-300000).toISOString()},{...b,ts:new Date(now).toISOString()}]},now);
 assert.equal(r.agreement,2/3);assert.equal(r.coverage,1);assert(r.partial);assert.equal(rollup({rows:[]},now).agreement,null);
});
test('fallback and successful model plus severity override remain distinct',async()=>{
 const g=groupItems([{sig:'test',host:'test',program:'worker',level:'P1'}]);
 const [a]=await rateGroups(g,{qwenFn:async()=>{throw new SyntaxError('example')}});assert.equal(a.ratingSource,'parse-error');
 const [b]=await rateGroups(g,{qwenFn:async()=>[{rating:'no_action'}]});const [card]=renderCardMessages({groups:[b],pingId:'example'}).cards;
 assert.equal(card.ratingSource,'model');assert.deepEqual(card.overrides,['floor']);
});
