import {setTimeout as delay} from 'node:timers/promises';
import {readVacancySignal} from '@/lib/server/vacancy-workspace';
import {CmsError,errorResponse} from '@/lib/server/errors';
export const runtime='nodejs';
export const dynamic='force-dynamic';
/** Events invalidate a scoped projection. They carry no dossiers or shared counters. */
export async function GET(request:Request){
 try{
  const initial=await readVacancySignal(request),closed=new AbortController(),signal=AbortSignal.any([request.signal,closed.signal]);
  const stream=new ReadableStream<Uint8Array>({
   async start(controller){
    const encoder=new TextEncoder(),until=Date.now()+55000;let last='',scope=initial.scopeHash,next=initial;
    const send=(value:unknown,event?:string)=>controller.enqueue(encoder.encode(`${event?'event: '+event+'\n':''}data: ${JSON.stringify(value)}\n\n`));
    try{while(!signal.aborted&&Date.now()<until){
     if(next.scopeHash!==scope){send({reason:'reauthorize'},'access-changed');scope=next.scopeHash;}
     if(next.revision!==last){send({revision:next.revision});last=next.revision;}
     else controller.enqueue(encoder.encode(': keepalive\n\n'));
     await delay(5000,undefined,{signal});
     if(!signal.aborted)next=await readVacancySignal(request);
    }}catch(error){if(!signal.aborted&&error instanceof CmsError&&[401,403].includes(error.status)){try{send({reason:'reauthorize'},'access-changed');}catch{}}}
    finally{try{controller.close();}catch{}closed.abort();}
   },cancel(){closed.abort();},
  });
  return new Response(stream,{headers:{'Content-Type':'text/event-stream','Cache-Control':'private, no-store, no-transform','X-Accel-Buffering':'no','Connection':'keep-alive'}});
 }catch(error){return errorResponse(error);}
}
