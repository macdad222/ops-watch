// Standalone public checkout has no fleet JEV client. No external API in offline tests.
import {registerHooks} from 'node:module';
registerHooks({resolve(spec,ctx,next){
 if(spec.endsWith('/jev/jev-gate.mjs'))return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(`export const gateConfig=()=>null,logDecision=()=>{},jev=async()=>{throw Error('offline')}`)};
 return next(spec,ctx);
}});
globalThis.fetch=async()=>{throw Error('network disabled in offline tests')};
