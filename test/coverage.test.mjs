import test from 'node:test';
import assert from 'node:assert/strict';
import {audit,review} from '../coverage.mjs';
const call={cycle_id:'a',mode:'shadow',type:'call',ok:true,jev_model:'jev-1.14.0'};
const row=(sig,a,b)=>({...call,type:'cluster',sig,v1_decision:a,v2_decision:b,v1_benignProb:0.4,error:b==='unscored'?'v2-cap':null});
test('reserve exploration slots; never invent outcomes for cap swaps',()=>{
 const a=audit([call,...[1,2,3,4].map(i=>row(i,null,'ping')),...[5,6,7].map(i=>row(i,'ping','unscored')),row(8,'hold','prestep')]);
 assert.equal(a.slots,4);assert.equal(a.overlap,0);assert.equal(a.projectedOverlap,2);assert.equal(a.paired,0);assert.equal(a.eligible,7);
});
test('exclude mixed, stale and duplicate cycles; no private identifiers',()=>{
 const r=row('secret','ping','hold');for(const rows of [[r],[call,r,r],[call,r,{...call,jev_model:'jev-1.13.0'}],[call,{...r,mode:'v2'}]]){
 const a=audit(rows);assert.equal(a.paired,0);assert(!JSON.stringify(a).includes('secret'))}
});
test('separate unparsed escalations and repeated disagreement from independent evidence',()=>{
 const r=row('private','ping','hold');const a=audit([call,r,{...call,cycle_id:'b'},{...r,cycle_id:'b'},{...r,sig:'other',v1_benignProb:null}]);
 assert.equal(a.pingHold,2);assert.equal(a.uniquePingHold,1);assert.equal(a.noScore,1);assert.equal(a.paired,2);
});
test('review is fail closed on missing evidence, never authorizes action',()=>{
 const evidence={days:7,paired:500,coverage:0.9,positive:30,negative:30,misses:0,criticalMisses:0,complete:true,version:'jev-1.14.0',retentionConfirmed:true};
 assert.equal(review(evidence).status,'human-review');
 for(const k of Object.keys(evidence)){const x={...evidence};delete x[k];assert.equal(review(x).status,'shadow',k)}
 for(const x of [{criticalMisses:1},{coverage:1.1},{positive:0},{misses:1},{complete:false}])assert.equal(review({...evidence,...x}).status,'shadow');
});
test('retain discovery and prefer previously unseen capped signatures',()=>{
 const rows=[call,row('old','ping','hold'),row('x',null,'hold'),{...call,cycle_id:'b'},
 ...[row('x',null,'ping'),row('y',null,'hold'),row('old','hold','unscored'),row('new','ping','unscored')].map(r=>({...r,cycle_id:'b'}))];
 const r=audit(rows);assert.equal(r.slots,4);assert.equal(r.projectedUnique,3);assert.equal(r.projectedOverlap,2);
});
