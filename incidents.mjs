// Observe only. A missing signal is not positive evidence of recovery.
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {appendJsonlCapped} from './jsonl-rotate.mjs';
import {isQuietHoursCT} from './lib.mjs';
const HOUR=3600000;
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0,24);
const priority={P0:3,P1:2,P2:1,P3:0};
export function observe(store, {key, sig, level, at, sampleId}, {gap=6*HOUR,remind=12*HOUR}={}) {
  if(!key||!sig||!Object.hasOwn(priority,level)||!Number.isFinite(at))throw Error('Invalid observation');
  const fingerprint=hash([key,sig]);
  let r=store[fingerprint];
  if(r && (at<r.updated || (sampleId && r.sampleId===sampleId)))return {id:r.id,action:'ignored'};
  let action='repeat';
  if(!r||r.status==='resolved'||at-r.last>gap){
    action='open';
    r=store[fingerprint]={id:hash([fingerprint,at]),status:'open',start:at,review:at,count:0,level};
  }else if(priority[level]>priority[r.level]||r.status==='recovering'){
    action='escalate';r.status='open';r.level=level;
  }else if(at-r.review>=remind){action='review'}
  if(level==='P0')action='urgent';
  if(action!=='repeat')r.review=at;
  r.updated=r.last=at;r.count++;r.sampleId=sampleId;
  return {id:r.id,action,status:r.status,count:r.count,level,ageMs:at-r.start};
}
export function transition(store,id,event,at){
  const r=Object.values(store).find(x=>x.id===id);
  if(!r||!Number.isFinite(at)||at<=r.updated||r.status==='resolved')return false;
  if(event==='ack'&&r.status==='open')r.status='acknowledged';
  else if(event==='healthy' && r.status!=='recovering')r.status='recovering';
  else if(event==='healthy' && r.status==='recovering' && at-r.updated>=60000)r.status='resolved';
  else return false;
  r.updated=at;return true;
}
export function shadow(dir,items,at,cycle){
  const file=join(dir,'incidents-shadow.json');
  const state=existsSync(file)?JSON.parse(readFileSync(file,'utf8')):{version:1,records:{}};
  if(state.version!==1||!state.records)throw Error('Unsupported shadow state');
  const rows=[];
  for(const {cluster:c,verdict:v} of items){
    if(!c.host||!c.program||!c.sig)continue;
    const item=observe(state.records,{key:[c.source,c.host,c.program],sig:c.sig,level:v.level,at,sampleId:cycle});
    if(item.action!=='ignored')rows.push({ts:new Date(at).toISOString(),...item});
  }
  for(const [key,r] of Object.entries(state.records))if(at-r.updated>7*24*HOUR)delete state.records[key];
  const entries=Object.entries(state.records);
  if(entries.length>10000){
    entries.sort((a,b)=>a[1].updated-b[1].updated);
    for(const [key] of entries.slice(0,entries.length-10000))delete state.records[key];
  }
  const tmp=file+'.'+randomUUID();
  writeFileSync(tmp,JSON.stringify(state),{mode:0o600,flag:'wx'});renameSync(tmp,file);
  appendJsonlCapped(join(dir,'incident-transitions.jsonl'),rows,{maxBytes:16*1024*1024});
  return {tracked:rows.length,unkeyed:items.length-rows.length,active:Object.keys(state.records).length};
}
export function replay(cards){
  const state={},counts={cards:0,urgent:0,quiet:0,repeatOnly:0,newOrChanged:0,incomplete:0};
  for(const card of cards){
    const at=Date.parse(card.ts);counts.cards++;
    if(!Number.isFinite(at)||!card.key||!card.items?.length||card.items.some(i=>!i.sig||!Object.hasOwn(priority,i.level))){counts.incomplete++;continue}
    const rows=card.items.map(i=>observe(state,{...i,key:card.key,at}));
    if(rows.some(r=>r.action==='urgent'))counts.urgent++;
    if(isQuietHoursCT({},new Date(at)))counts.quiet++;
    if(rows.every(r=>r.action==='repeat'))counts.repeatOnly++;else counts.newOrChanged++;
  }
  return counts;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.argv[2]!=='--replay'||!process.argv[3])throw Error('Use --replay <sanitized-cards.jsonl>');
  console.log(JSON.stringify(replay(readFileSync(process.argv[3],'utf8').split('\n').filter(Boolean).map(JSON.parse))));
}
