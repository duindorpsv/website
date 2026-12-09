/** Coalesce background refreshes, while a mutation can demand one later read. */
export function createRefreshQueue(read:(signal:AbortSignal)=>Promise<void>){
 type Cycle={controller:AbortController;again:boolean;promise:Promise<void>};
 let active:Cycle|undefined;
 return {
  refresh(fresh=false):Promise<void>{
   if(active){if(fresh)active.again=true;return active.promise;}
   const cycle:Cycle={controller:new AbortController(),again:false,promise:Promise.resolve()};
   active=cycle;
   cycle.promise=Promise.resolve().then(async()=>{
    do{
     cycle.again=false;
     try{await read(cycle.controller.signal);}catch(error){if(!cycle.again&&!cycle.controller.signal.aborted)throw error;}
    }while(cycle.again&&!cycle.controller.signal.aborted);
   }).finally(()=>{if(active===cycle)active=undefined;});
   return cycle.promise;
  },
  cancel(){const cycle=active;active=undefined;cycle?.controller.abort();}
 };
}

/** Wait after completion, so a slow request never creates overlapping polls. */
export function startCompletionPolling(read:()=>Promise<void>,delayMs:number,onError:(error:unknown)=>void){
 let stopped=false,timer:ReturnType<typeof setTimeout>|undefined;
 async function poll(){
  try{await read();}catch(error){if(!stopped)onError(error);}
  if(!stopped)timer=setTimeout(()=>void poll(),delayMs);
 }
 void poll();
 return ()=>{stopped=true;if(timer!==undefined)clearTimeout(timer);};
}
