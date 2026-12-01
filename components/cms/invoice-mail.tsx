'use client';

import {useEffect,useRef,useState} from 'react';
import {Dialog} from 'radix-ui';
import {CheckCircle2,FileText,Mail,RefreshCw,X} from 'lucide-react';
import {money} from '@/lib/cms/sponsorship';
import {useDialogFocusReturn} from './dialog-focus';
import {useCMS} from './sponsor-workspace-provider';
import {MailDeliveryStatus,MolliePaymentStatus,type MollieStatusData} from './provider-delivery-status';
import type {ResendDeliveryStatus} from '@/lib/cms/resend-status';
import {RecordAction} from './record-action';
import {mailSendStatusLabels} from '@/lib/cms/mail-delivery-labels';
import './invoice-payment.css';
import './invoice-mail.css';

type Delivery={paymentLink?:'durable'|'checkout';retrySafe?:boolean;webhook?:ResendDeliveryStatus;id:string;status:'queued'|'accepted'|'failed'|'cancelled';recipient:string;createdAt:string;acceptedAt:string|null;error:string|null};
type MailDetails={invoice:{number:string;status:'open'|'paid'|'cancelled';totalCents:number;recipient:string};payment:{enabled:boolean;mode:'test'|'live';reason:string;attempt:MollieStatusData|null};deliveries:Delivery[]};
type Intent={operationId:string;action:'send'|'retry';deliveryId?:string};

const dateLabel=(value:string)=>new Intl.DateTimeFormat('nl-NL',{timeZone:'Europe/Amsterdam',day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(value));

export function InvoiceMail({sourceKind,sourceId,invoiceNumber,totalCents,previouslySent=false,onClose,onUpdated}:{sourceKind:'sponsors'|'donors';sourceId:string;invoiceNumber:string;totalCents:number;previouslySent?:boolean;onClose:()=>void;onUpdated:()=>Promise<void>}){
 const focusReturn=useDialogFocusReturn(),{notify,can}=useCMS();
 const [details,setDetails]=useState<MailDetails|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[refreshing,setRefreshing]=useState(false),[pending,setPending]=useState<Intent|null>(null),[confirmationId,setConfirmationId]=useState(''),[confirmationVersion,setConfirmationVersion]=useState(0);
 const controller=useRef<AbortController|null>(null),locked=useRef(false),pendingIntent=useRef<Intent|null>(null),loadVersion=useRef(0),updated=useRef(onUpdated),completed=useRef(false);
 updated.current=onUpdated;
 const params=new URLSearchParams({sourceKind,sourceId}).toString();
 async function load(signal?:AbortSignal){
  const version=++loadVersion.current;
  const requestSignal=AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(8000)]);
  let response:Response,body:MailDetails&{message?:string};
  try{response=await fetch('/api/sponsorship/invoice-mail?'+params,{cache:'no-store',signal:requestSignal});body=await response.json();}
  catch(reason){if(signal?.aborted)throw reason;throw Error('De factuurmailstatus kon niet worden gecontroleerd. Gebruik ‘Status verversen’.');}
  if(!response.ok)throw Error(body.message||'De factuurmail kon niet worden geladen.');
  if(!signal?.aborted&&version===loadVersion.current){
   setDetails(body);
   if(!body.deliveries.some((delivery:Delivery)=>delivery.status==='queued'))setNotice(previous=>previous==='De factuurmail staat in de verzendwachtrij.'?'':previous);
  }
  return body as MailDetails;
 }
 useEffect(()=>{
  const current=new AbortController();controller.current=current;pendingIntent.current=null;completed.current=false;setConfirmationId('');setPending(null);setDetails(null);setError('');setNotice('');setBusy(false);
  const refresh=()=>{if(locked.current)return;void load(current.signal).catch(reason=>{if(!current.signal.aborted)setError(reason instanceof Error?reason.message:'Laden mislukt.');});};
  refresh();window.addEventListener('focus',refresh);const interval=window.setInterval(refresh,5000);
  return()=>{current.abort();window.removeEventListener('focus',refresh);window.clearInterval(interval);};
 },[sourceKind,sourceId]);
 const queued=!!details?.deliveries.some(delivery=>delivery.status==='queued');
 useEffect(()=>{
  if(!queued)return;
  const interval=window.setInterval(()=>void load(controller.current?.signal).catch(()=>{}),2000);
  return()=>window.clearInterval(interval);
 },[queued,sourceKind,sourceId]);
 // The final send is confirmed only by its own accepted receipt, never by a queued job.
 async function finish(signal?:AbortSignal){
  if(completed.current||signal?.aborted)return;
  completed.current=true;locked.current=true;setBusy(true);
  notify(`Factuur ${invoiceNumber} is verstuurd.`);onClose();
  void Promise.resolve().then(()=>updated.current()).catch(()=>{});
 }
 useEffect(()=>{
  if(!confirmationId)return;
  const signal=controller.current?.signal;
  let stopped=false;
  const delay=()=>new Promise<void>(resolve=>{const done=()=>{clearTimeout(timer);signal?.removeEventListener('abort',done);resolve();},timer=setTimeout(done,2000);signal?.addEventListener('abort',done,{once:true});});
  void (async()=>{
   const deadline=Date.now()+75000;locked.current=true;setBusy(true);
   try{
    while(!stopped&&!signal?.aborted){
     const receipt=details?.deliveries.find(row=>row.id===confirmationId);
     if(receipt?.status==='accepted'){await finish(signal);return;}
     if(receipt&&['failed','cancelled'].includes(receipt.status))break;
     if(Date.now()>=deadline){setNotice('De verzending is nog bezig. Je kunt de status verversen; er is geen nieuwe verzending aangemaakt.');return;}
     await delay();if(stopped||signal?.aborted)return;
     const current=await load(signal),delivery=current.deliveries.find(row=>row.id===confirmationId);
     if(delivery?.status==='accepted'){await finish(signal);return;}
     if(delivery&&['failed','cancelled'].includes(delivery.status))break;
    }
    if(!stopped&&!signal?.aborted){setConfirmationId('');setError('De factuurmail is niet verstuurd. Controleer de verzendgeschiedenis voordat je opnieuw probeert.');setNotice('');}
   }catch{if(!stopped&&!signal?.aborted)setError('De verzendaanvraag is bevestigd, maar de status kon niet worden gecontroleerd. Gebruik ‘Status verversen’.');}
   finally{if(!stopped&&!signal?.aborted&&!completed.current){locked.current=false;setBusy(false);}}
  })();
  return()=>{stopped=true;};
 },[confirmationId,confirmationVersion,sourceKind,sourceId]);
 useEffect(()=>{
  const receipt=details?.deliveries.find(row=>row.id===confirmationId);if(!receipt)return;
  if(receipt.status==='accepted')void finish(controller.current?.signal);
  else if(['failed','cancelled'].includes(receipt.status)){locked.current=false;setBusy(false);setConfirmationId('');setNotice('');setError('De factuurmail is niet verstuurd. Controleer de verzendgeschiedenis voordat je opnieuw probeert.');}
 },[details,confirmationId]);
 const canSend=!!details&&details.invoice.status==='open'&&!!details.invoice.recipient&&details.payment.enabled&&details.payment.mode==='live';
 async function act(action:'send'|'retry',deliveryId?:string){
  if(locked.current||!canSend||queued)return;
  const existing=pendingIntent.current;
  if(existing&&(existing.action!==action||existing.deliveryId!==deliveryId))return;
  const intent=existing||{operationId:crypto.randomUUID(),action,...(deliveryId?{deliveryId}:{})};
  pendingIntent.current=intent;setPending(intent);locked.current=true;setBusy(true);setError('');setNotice('');
  const signal=controller.current?.signal;
  let acknowledged=false,waiting=false;
  try{
   const response=await fetch('/api/sponsorship/invoice-mail',{method:'POST',headers:{'Content-Type':'application/json'},signal,body:JSON.stringify({sourceKind,sourceId,...intent})}),body=await response.json();
   if(!response.ok){
    // A rejected command can be corrected; an uncertain response keeps its identity.
    if(response.status>=400&&response.status<500&&![408,429].includes(response.status)){pendingIntent.current=null;setPending(null);}
    throw Error(body.message||'De factuurmail kon niet worden aangevraagd.');
   }
   if(signal?.aborted)return;
   acknowledged=true;
   pendingIntent.current=null;setPending(null);++loadVersion.current;
   const delivery=body.delivery as Delivery;
   setDetails(previous=>previous?{...previous,deliveries:[delivery,...previous.deliveries.filter(row=>row.id!==delivery.id)]}:previous);
   setNotice(delivery.status==='accepted'?'De factuurmail is verzonden.':delivery.status==='queued'?'De factuurmail staat in de verzendwachtrij.':mailSendStatusLabels[delivery.status]);
   if(delivery.status==='accepted'||delivery.status==='queued'){waiting=true;setConfirmationId(delivery.id);setConfirmationVersion(previous=>previous+1);}
   else{await load(signal);await updated.current();}
  }catch(reason){
   if(!signal?.aborted){setError(acknowledged?'De verzendaanvraag is bevestigd, maar de actuele status kon niet worden geladen. Gebruik ‘Status verversen’.':reason instanceof TypeError?'De verbinding is onderbroken. Herstel dezelfde aanvraag om een dubbele verzending te voorkomen.':reason instanceof Error?reason.message:'De factuurmail kon niet worden aangevraagd.');await load(signal).catch(()=>{});}
  }finally{if(!waiting&&!signal?.aborted){locked.current=false;setBusy(false);}}
 }
 async function refresh(){
  if(refreshing)return;setRefreshing(true);setError('');const signal=controller.current?.signal;
  try{await load(signal);}catch(reason){if(!signal?.aborted)setError(reason instanceof Error?reason.message:'Laden mislukt.');}finally{if(!signal?.aborted)setRefreshing(false);}
 }
 function close(){if(!locked.current)onClose();}
 const hasHistory=previouslySent||!!details?.deliveries.length;
 return <Dialog.Root open onOpenChange={open=>!open&&close()}><Dialog.Portal><Dialog.Overlay className="mip-overlay"/><Dialog.Content {...focusReturn} className="mip-dialog iml-dialog" aria-busy={busy}><header><div><Dialog.Title>Factuur versturen</Dialog.Title><Dialog.Description>Verstuur de factuur als PDF, met een directe Mollie-betaallink.</Dialog.Description></div><Dialog.Close aria-label="Sluiten" disabled={busy}><X size={19}/></Dialog.Close></header><div className="mip-body">
  <div className="mip-invoice"><FileText size={24}/><div><strong>{details?.invoice.number||invoiceNumber}</strong><span>{money(details?.invoice.totalCents??totalCents)} inclusief btw</span></div></div>
  {!details&&!error&&<p role="status">Factuurmail laden…</p>}
  {details&&<><div className="iml-recipient"><span>Aan</span><strong>{details.invoice.recipient||'Geen factuuradres vastgelegd'}</strong></div><p className="mip-note">De ontvanger krijgt de factuur als PDF en kan direct via Mollie betalen. Nieuwe factuurmails bevatten een vaste betaalingang waarmee de ontvanger ook na het verlopen van een betaalpoging verder kan. Inloggen is niet nodig. Bij opnieuw versturen blijven de factuur en het factuurnummer gelijk.</p>
   {details.invoice.status!=='open'&&<p className="mip-note">Deze factuur is {details.invoice.status==='paid'?'betaald':'geannuleerd'}. Een betaalverzoek versturen is niet meer mogelijk.</p>}
   {details.invoice.status==='open'&&(!details.payment.enabled||details.payment.mode!=='live')&&<div className="mip-note" role="status">{details.payment.mode==='test'&&<p>Factuurmails met een betaallink vereisen livebetalingen. Er staat nu een testomgeving ingesteld.</p>}{!details.payment.enabled&&<p>{details.payment.reason||'De betaalroute is tijdelijk niet beschikbaar. Ververs de status of laat een beheerder de betaalinstellingen controleren.'}</p>}{can('settings')?<a href="/beheer?koppeling=mollie#instellingen" className="cms-button">Mollie-instellingen bekijken</a>:<small>Een beheerder kan de betaalinstellingen controleren.</small>}</div>}
   {!details.invoice.recipient&&<p className="mip-error">Deze factuur heeft geen vastgelegd e-mailadres.</p>}
   {details.payment.attempt&&<section className="iml-payment" aria-label="Mollie-betaalstatus"><MolliePaymentStatus attempt={details.payment.attempt}/></section>}<section className="iml-history" aria-label="Verzendgeschiedenis"><h3>Verzendgeschiedenis</h3>{!details.deliveries.length?<p>{previouslySent?'Deze factuur is eerder verstuurd. Nieuwe verzendingen verschijnen hier.':'Deze factuur is nog niet via deze verzendwijze verstuurd.'}</p>:<ul>{details.deliveries.slice().sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).map(delivery=><li key={delivery.id} data-mail-status={delivery.status}><div><MailDeliveryStatus status={delivery.status} webhook={delivery.webhook}/><small>{delivery.recipient} · {dateLabel(delivery.createdAt)}</small>{delivery.error&&<p>{delivery.error}</p>}{delivery.status==='failed'&&delivery.retrySafe===false&&<p>Deze eerdere verzending kan niet veilig worden herhaald.{delivery.paymentLink==='checkout'?' De oude betaallink kan verlopen zijn.':''} Gebruik ‘Opnieuw versturen’ om bewust een nieuwe factuurmail aan te maken.</p>}</div>{delivery.status==='failed'&&delivery.retrySafe!==false&&<RecordAction action="renew" label="Dezelfde verzending proberen" disabled={busy||queued||!canSend||!!pending} onClick={()=>void act('retry',delivery.id)}/>}</li>)}</ul>}</section>
  </>}
  {notice&&<p className="iml-success" role="status"><CheckCircle2 size={16}/>{notice}</p>}
  {queued&&<p className="mip-note" role="status">De verzending wordt verwerkt. De status wordt automatisch bijgewerkt.</p>}
  {error&&<p className="mip-error" role="alert">{error}</p>}
  {pending&&!busy&&<p className="mip-help">De aanvraag is nog niet bevestigd. Gebruik ‘Dezelfde aanvraag herstellen’ om de status van deze verzending te herstellen.</p>}
  <div className="mip-actions"><button className="cms-button" type="button" disabled={busy} onClick={close}>Sluiten</button><button className="cms-button" type="button" disabled={busy||refreshing} onClick={()=>void refresh()}><RefreshCw size={14}/>{refreshing?'Status laden…':'Status verversen'}</button><button className="cms-button primary" type="button" disabled={busy||queued||!canSend} onClick={()=>void act(pending?.action||'send',pending?.deliveryId)}><Mail size={14}/>{busy?(confirmationId?'Verzending wordt verwerkt':'Verzending aanvragen…'):queued?'Verzending wordt verwerkt':pending?'Dezelfde aanvraag herstellen':hasHistory?'Opnieuw versturen':'Factuur versturen'}</button></div>
 </div></Dialog.Content></Dialog.Portal></Dialog.Root>;
}
