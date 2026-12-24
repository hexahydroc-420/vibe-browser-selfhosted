export const IDLE_MS=2*60*60*1000, MAX_SESSIONS=256;
export function createLease(now=Date.now()){return {lastSeen:now,active:0,closing:false};}
export function trackLease(lease,res,now=Date.now){
 if(!lease||lease.closing)return ()=>{};
 lease.active++;lease.lastSeen=now();let responseDone=false,handlerDone=false,released=false;
 const release=()=>{if(!released&&responseDone&&handlerDone){released=true;lease.active--;lease.lastSeen=now();res.off?.('finish',finish);res.off?.('close',finish);}};
 const finish=()=>{responseDone=true;release()};
 res.once('finish',finish);res.once('close',finish);if(res.writableFinished||res.destroyed)finish();
 return ()=>{handlerDone=true;release()};
}
export function expired(lease,now=Date.now(),ttl=IDLE_MS){return !!lease&&!lease.closing&&lease.active===0&&now-lease.lastSeen>=ttl;}
