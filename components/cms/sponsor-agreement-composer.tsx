'use client';
import {RecordAction} from './record-action';
import {createRefreshQueue,startCompletionPolling} from '@/lib/cms/refresh-queue';
import {SponsorMailAttachments} from './sponsor-mail-attachments';
import type {SponsorMailAttachment} from '@/lib/cms/sponsor-mail-attachments';

import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {Dialog} from 'radix-ui';
import {ArrowLeft,CheckCircle2,Download,FileSignature,FileText,History,Mail,Send,ShieldCheck,X} from 'lucide-react';
import {useCMS} from './sponsor-workspace-provider';
import {useDialogFocusReturn} from './dialog-focus';
import {MailDeliveryStatus} from './provider-delivery-status';
import {mailDeliveryLabel} from '@/lib/cms/mail-delivery-labels';
import type {SponsorAgreementDeliverySource,SponsorAgreementDelivery} from '@/lib/cms/sponsor-agreement-delivery';
import {prepareSponsorConceptIntent,confirmSponsorConceptIntent,refreshSponsorConceptIntent,type SponsorConceptIntent} from '@/lib/cms/sponsor-concept-intent';
import {calculateSponsorProposalTotals,money} from '@/lib/cms/sponsorship';
import './sponsor-concept-composer.css';

export type SponsorAgreementComposerTarget={proposalId?:string;agreementId?:string;deliveryId?:string};
type Prepared={source:SponsorAgreementDeliverySource|null;html:string;error:string;deliveries:SponsorAgreementDelivery[];defaultAttachments?:SponsorMailAttachment[]};
const timestamp=(value:string)=>new Intl.DateTimeFormat('nl-NL',{timeZone:'Europe/Amsterdam',day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(value));
const deliveryStatus=(row:SponsorAgreementDelivery)=>mailDeliveryLabel(row.status,row.webhook);
function queryFor(target:SponsorAgreementComposerTarget){const query=new URLSearchParams();for(const [key,value] of Object.entries(target))if(value)query.set(key,value);return query.toString()}

export function SponsorAgreementComposer({target,onClose,onSent}:{target:SponsorAgreementComposerTarget;onClose:()=>void;onSent?:(agreementId:string)=>void}){
 const {state,can,notify,roleId,contextSignal,request,reload}=useCMS(),focusReturn=useDialogFocusReturn(),allowed=can('sponsors');
 const [prepared,setPrepared]=useState<Prepared|null>(null),[deliveryId,setDeliveryId]=useState(target.deliveryId||''),[agreementId,setAgreementId]=useState(target.agreementId||''),[recipient,setRecipient]=useState(''),[subject,setSubject]=useState(''),[message,setMessage]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[attachments,setAttachments]=useState<SponsorMailAttachment[]>([]),[attachmentBusy,setAttachmentBusy]=useState(false);
 const blocked=busy||attachmentBusy;
 const mounted=useRef(true),operation=useRef<SponsorConceptIntent|undefined>(undefined),sending=useRef(false),resend=useRef<Pick<SponsorAgreementDelivery,'agreementId'|'documentHash'|'recipient'|'subject'|'message'>|null>(null);
 const currentTarget={...(target.proposalId?{proposalId:target.proposalId}:{}),...(agreementId?{agreementId}:{}),...(deliveryId?{deliveryId}:{})};
 const currentQuery=queryFor(currentTarget),activeQuery=useRef('');activeQuery.current=currentQuery;
 const preparedValue=useRef<Prepared|null>(null),preparedQuery=useRef('');
 const load=useCallback(async(signal:AbortSignal)=>{
  const context=contextSignal(),statusOnly=!!deliveryId&&preparedQuery.current===currentQuery&&!!preparedValue.current;
  let response:Response,value:Prepared|Pick<Prepared,'deliveries'>;
  try{response=await fetch('/api/sponsorship/agreement-composer?'+currentQuery+(statusOnly?'&statusOnly=1':''),{cache:'no-store',signal:AbortSignal.any([signal,context])});value=await response.json();}
  catch(reason){if(signal.aborted||context.aborted)return;throw reason;}
  if(signal.aborted||context.aborted||!mounted.current||activeQuery.current!==currentQuery)return;
  if(!response.ok)throw new Error((value as {message?:string}).message||'De sponsorovereenkomst kon niet worden geladen.');
  // Recorded documents are immutable. Poll their delivery/webhook status without
  // rebuilding the HTML preview and reloading the same attachment information.
  const next=statusOnly?{...preparedValue.current!,deliveries:value.deliveries}:value as Prepared;
  preparedQuery.current=currentQuery;preparedValue.current=next;setPrepared(next);
  operation.current=refreshSponsorConceptIntent(operation.current,next.deliveries.map(row=>row.id));
 },[currentQuery,contextSignal,deliveryId]);
 const read=useRef(load);read.current=load;
 const refreshQueue=useRef<ReturnType<typeof createRefreshQueue>|null>(null);
 if(!refreshQueue.current)refreshQueue.current=createRefreshQueue(signal=>read.current(signal));
 const loader=useRef(()=>refreshQueue.current!.refresh(true));
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[]);
 useEffect(()=>{
  preparedValue.current=null;preparedQuery.current='';setPrepared(null);
  const stop=startCompletionPolling(()=>refreshQueue.current!.refresh(),5000,reason=>{if(mounted.current)setError(reason instanceof Error?reason.message:'De sponsorovereenkomst kon niet worden geladen.')});
  return()=>{stop();refreshQueue.current!.cancel();};
 },[currentQuery]);
 const source=prepared?.source,delivery=prepared?.deliveries.find(row=>row.id===deliveryId);
 const agreement=state.sponsorship?.agreements.find(row=>row.id===(agreementId||source?.agreementId));
 const awaitingSignature=agreement?.status==='awaiting-signature'&&agreement.signatures.length===0;
 const canResend=allowed&&!!delivery&&['accepted','failed'].includes(delivery.status)&&awaitingSignature&&source?.agreementId===delivery.agreementId&&source.documentHash===delivery.documentHash;
 const canRetry=allowed&&delivery?.status==='failed'&&awaitingSignature;
 const canSend=allowed&&!deliveryId&&!!source&&!prepared?.error&&(source.agreementId?awaitingSignature:!target.deliveryId)&&(!resend.current||resend.current.agreementId===source.agreementId&&resend.current.documentHash===source.documentHash);
 const resending=!deliveryId&&!!resend.current,revising=!!source&&source.version>1;
 useEffect(()=>{
  if(delivery){setRecipient(delivery.recipient);setSubject(delivery.subject);setMessage(delivery.message);setAttachments(delivery.attachments||[])}
  else if(source&&!deliveryId){
   if(resend.current){setAttachments(prepared?.defaultAttachments||[]);setRecipient(resend.current.recipient);setSubject(resend.current.subject);setMessage(resend.current.message)}
   else{setAttachments(prepared?.defaultAttachments||[]);setRecipient(source.snapshot.sponsorEmail);setSubject(`${revising?'Herziene sponsorovereenkomst':'Sponsorovereenkomst'} · ${source.snapshot.name} | Duindorp SV`.slice(0,180));setMessage(`Beste sponsor,\n\n${revising?'Hierbij ontvang je de herziene sponsorovereenkomst':'Hierbij ontvang je de sponsorovereenkomst'} voor ${source.snapshot.name}.${revising?' Deze versie vervangt de eerdere overeenkomst en tekenlink.':''} In de bijlage vind je onze afspraken en de looptijd van de samenwerking.\n\nOpen de persoonlijke tekenlink in deze e-mail en bevestig de ondertekening met de e-mailcode. Je hoeft niet in te loggen in het sponsorportaal. Na jouw handtekening ondertekenen wij namens Duindorp SV. Heb je nog vragen? Laat het ons gerust weten.\n\nMet sportieve groet,\nTeam Sponsoring · Duindorp SV`)}
  }
 },[deliveryId,delivery?.id,source?.documentHash]);
 function prepareResend(){
  if(!canResend||!delivery||blocked||sending.current)return;
  resend.current={agreementId:delivery.agreementId,documentHash:delivery.documentHash,recipient:delivery.recipient,subject:delivery.subject,message:delivery.message};
  operation.current=undefined;
  setError('');setRecipient(delivery.recipient);setSubject(delivery.subject);setMessage(delivery.message);
  activeQuery.current=queryFor({...(target.proposalId?{proposalId:target.proposalId}:{}),agreementId:delivery.agreementId});
  setAgreementId(delivery.agreementId);setDeliveryId('');setPrepared(null);
 }
 async function send(event?:FormEvent,retryId?:string){
  event?.preventDefault();if(!allowed||blocked||sending.current||!source||(retryId?(!canRetry||retryId!==delivery?.id):!canSend))return;
  sending.current=true;setError('');setBusy(true);
  const body=retryId?{action:'retry',deliveryId:retryId}:{action:'create',target:agreementId?{agreementId}:{proposalId:target.proposalId},expectedHash:source.documentHash,recipient,subject,message,attachmentIds:attachments.map(row=>row.id)};
  let confirmedId='';
  try{
   if(operation.current?.deliveryId)throw new Error('De overeenkomst staat al in de verzendwachtrij. Vernieuw eerst de verzendstatus.');
   operation.current=prepareSponsorConceptIntent(operation.current,body);
   const result=await request<{id:string;agreementId:string}>('/api/sponsorship/agreement-composer',{...body,operationId:operation.current.id});
   confirmedId=result.id;operation.current=confirmSponsorConceptIntent(operation.current,result.id);
   if(!mounted.current)return;
   resend.current=null;setAgreementId(result.agreementId);setDeliveryId(result.id);notify('Sponsorovereenkomst staat in de verzendwachtrij.');onSent?.(result.agreementId);
   // Changing the target starts one receipt read; the old preview/poll is
   // cancelled by that effect instead of racing another full request here.
   activeQuery.current=queryFor({...(target.proposalId?{proposalId:target.proposalId}:{}),agreementId:result.agreementId,deliveryId:result.id});
   setPrepared(null);await reload();
  }catch(reason){if(mounted.current)setError(confirmedId||operation.current?.deliveryId?'De sponsorovereenkomst staat in de verzendwachtrij. De verzendstatus kon nog niet worden vernieuwd.':reason instanceof Error?reason.message:'De sponsorovereenkomst kon niet worden verstuurd.')}
  finally{sending.current=false;if(mounted.current)setBusy(false)}
 }
 async function download(){
  if(!source||blocked)return;setBusy(true);setError('');
  try{const signal=contextSignal(),response=await fetch('/api/sponsorship/agreement-composer/pdf?'+currentQuery,{cache:'no-store',signal});if(!response.ok)throw new Error((await response.json()).message||'Downloaden is mislukt.');const blob=await response.blob();if(!mounted.current||signal.aborted)return;const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=`Duindorp-SV-Sponsorovereenkomst-v${source.version}.pdf`;link.click();setTimeout(()=>URL.revokeObjectURL(url),30000)}
  catch(reason){if(mounted.current)setError(reason instanceof Error?reason.message:'Downloaden is mislukt.')}
  finally{if(mounted.current)setBusy(false)}
 }
 return <Dialog.Root open onOpenChange={open=>!open&&!blocked&&onClose()}><Dialog.Portal><Dialog.Overlay className="sb-overlay"/><Dialog.Content {...focusReturn} className="sb-modal wide sc-modal sa-modal" aria-busy={blocked}><header><div><Dialog.Title>{delivery?'Vastgelegde sponsorovereenkomst':resending?'Sponsorovereenkomst opnieuw versturen':revising?'Herziening versturen':'Sponsorovereenkomst versturen'}</Dialog.Title><Dialog.Description>{delivery?'De overeenkomst, geadresseerde en je persoonlijke bericht zijn bij deze verzending vastgelegd.':resending?'Controleer de ontvanger, het bericht en de bijlagen. De huidige templatebijlagen staan opnieuw klaar bij deze nieuwe verzending.':'Stuur de overeenkomst direct ter ondertekening. Een conceptvoorstel vooraf is optioneel.'}</Dialog.Description></div><Dialog.Close aria-label="Sluiten" disabled={blocked}><X size={19}/></Dialog.Close></header><div className="sb-modal-body">
  <div className={`sc-notice ${delivery?.status==='accepted'?'recorded':''}`}><span className="sc-notice-icon">{delivery?.status==='accepted'?<CheckCircle2 size={23}/>:<FileSignature size={23}/>}</span><div><strong>{delivery?deliveryStatus(delivery):resending?'Dezelfde overeenkomst opnieuw versturen.':revising?'Herziene afspraken ter ondertekening.':'Direct naar een goede afspraak.'}</strong><p>{delivery?'Het document en je persoonlijke bericht blijven bij deze verzending bewaard. De sponsor tekent via de persoonlijke link en een e-mailcode, zonder portaalinlog.':resending?'Je maakt een nieuwe verzending; de eerdere mail en de overeenkomst blijven bewaard. De sponsor ontvangt een persoonlijke tekenlink en bevestigt met een e-mailcode.':'Controleer de volledige overeenkomst en schrijf je persoonlijke bericht. De sponsor ontvangt een persoonlijke tekenlink en tekent met een e-mailcode, zonder portaalinlog.'}</p></div><span className="sb-badge">{delivery?'Verzending vastgelegd':'Ter ondertekening'}</span></div>
  {error&&<p className="sb-error" role="alert">{error}</p>}{!prepared&&!error&&<p role="status">Sponsorovereenkomst laden…</p>}{prepared?.error&&<p className="sb-error" role="alert">{prepared.error}</p>}{deliveryId&&!delivery&&<div className="sc-notice"><div><strong>De vastgelegde verzendstatus wordt geladen.</strong><p>Vernieuw de status om deze overeenkomstverzending te bekijken.</p></div><button type="button" className="cms-button" disabled={blocked} onClick={()=>{setError('');void loader.current().catch(reason=>{if(mounted.current)setError(reason instanceof Error?reason.message:'De status kon niet worden geladen.')})}}>Verzendstatus vernieuwen</button></div>}{!allowed&&<p className="sb-error" role="alert">Je hebt sponsorbeheerrechten nodig.</p>}
  {source&&allowed&&<div className="sc-compose-grid"><form className="sc-compose-form" onSubmit={event=>void send(event)}><div className="sc-section-heading"><Mail size={17}/><h3>{delivery?'Vastgelegde verzending':'Bericht aan de sponsor'}</h3></div><label className="cms-field"><span>Aan · e-mailadres</span><input type="email" required maxLength={254} autoComplete="off" value={recipient} readOnly={!canSend} disabled={blocked} onChange={event=>setRecipient(event.target.value)}/><small>De ontvanger krijgt een persoonlijke tekenlink voor deze overeenkomst en bevestigt met een e-mailcode. Inloggen in het sponsorportaal is niet nodig.</small></label><label className="cms-field"><span>Onderwerp</span><input required maxLength={180} value={subject} readOnly={!canSend} disabled={blocked} onChange={event=>setSubject(event.target.value)}/></label><label className="cms-field"><span>Persoonlijk bericht</span><textarea maxLength={5000} rows={10} value={message} readOnly={!canSend} disabled={blocked} onChange={event=>setMessage(event.target.value)}/></label><div className="sc-attachment"><span className="sc-file-icon"><FileSignature size={23}/></span><div><strong>Sponsorovereenkomst · versie {source.version}</strong><small>{delivery?.agreementNumber||agreement?.number||'Documentnummer bij versturen'} · PDF in OnzeTrots-huisstijl</small><small>{source.snapshot.lines.length} tegenprestaties · {money(calculateSponsorProposalTotals(source.snapshot).totalCents)} incl. btw</small></div><button type="button" className="cms-button" disabled={blocked} onClick={()=>void download()}><Download size={13}/>PDF</button></div><SponsorMailAttachments attachments={attachments} scope={{sponsorId:source.sponsorId}} readOnly={!canSend} disabled={busy} onBusyChange={setAttachmentBusy} onChange={setAttachments} templateIds={delivery?[]:(prepared?.defaultAttachments||[]).map(row=>row.id)} description={delivery?"Deze extra bestanden zijn bij deze verzending vastgelegd.":resending?"De overeenkomst-PDF wordt opnieuw meegestuurd. Controleer de huidige templatebijlagen en voeg zo nodig bestanden toe voor deze nieuwe verzending.":"De overeenkomst-PDF hierboven wordt altijd meegestuurd. Voeg extra bestanden toe of laat een templatebijlage weg voor deze verzending."}/><div className="sc-send-note"><ShieldCheck size={16}/><span>{delivery?'De vastgezette overeenkomst en dit bericht blijven bewaard. Factureren volgt pas na de ondertekening door beide partijen.':resending?'Je verstuurt een nieuwe mail bij dezelfde vastgelegde overeenkomst. Het PDF-document en de eerdere verzending blijven behouden.':'Deze route slaat het conceptvoorstel over. De bijlage bevat de overeenkomstvoorwaarden; de sponsor tekent eerst en daarna de club. Teruggaan bewaart alleen het bewerkbare concept.'}</span></div>{delivery&&<dl className="sc-record-meta"><div><dt>Verzendstatus</dt><dd><MailDeliveryStatus status={delivery.status} webhook={delivery.webhook}/></dd></div><div><dt>Vastgelegd</dt><dd>{timestamp(delivery.createdAt)}</dd></div><div><dt>Document</dt><dd>{delivery.agreementNumber} · versie {source.version}</dd></div>{delivery.acceptedAt&&<div><dt>Verzonden</dt><dd>{timestamp(delivery.acceptedAt)}</dd></div>}{roleId==='admin'&&delivery.providerId&&<div><dt>Verzendreferentie</dt><dd>{delivery.providerId}</dd></div>}</dl>}{delivery?.error&&<p className="sb-error" role="status">{delivery.error}</p>}<div className="sc-form-actions">{delivery?<>{canResend&&<button type="button" className="cms-button primary" disabled={blocked} onClick={prepareResend}><Mail size={14}/>Opnieuw versturen</button>}{canRetry&&<button type="button" className="cms-button" disabled={blocked} onClick={()=>void send(undefined,delivery.id)}><Send size={14}/>Dezelfde verzending opnieuw proberen</button>}<button type="button" className="cms-button" disabled={blocked} onClick={onClose}>Gereed</button></>:<><button type="button" className="cms-button" disabled={blocked} onClick={onClose}><ArrowLeft size={14}/>Terug</button><button className="cms-button primary" disabled={blocked||!canSend}><Send size={14}/>{busy?'Voorbereiden…':resending?'Sponsorovereenkomst opnieuw versturen':revising?'Herziening versturen':'Sponsorovereenkomst versturen'}</button></>}</div></form><section className="sc-preview"><div className="sc-section-heading"><FileText size={17}/><h3>Bijlage · sponsorovereenkomst</h3><span className="sb-badge">Versie {source.version}</span></div><p>Volledige afspraken, tegenprestaties en voorwaarden. De PDF neemt deze vastgelegde inhoud over.</p><iframe sandbox="allow-same-origin" title={`Sponsorovereenkomst versie ${source.version} · ter ondertekening`} srcDoc={prepared.html}/></section></div>}
  {!!prepared?.deliveries.length&&<section className="sc-history"><div className="sc-section-heading"><History size={17}/><h3>Eerdere verzendingen</h3><span className="sb-badge">{prepared.deliveries.length}</span></div><p>Iedere verzending bewaart de geadresseerde en het persoonlijke bericht bij de documentversie.</p><div className="sc-history-rows">{prepared.deliveries.map(row=><div key={row.id} className={deliveryId===row.id?'selected':''}><FileSignature size={17}/><span><strong>Sponsorovereenkomst · versie {row.version}</strong><small>{row.recipient} · {timestamp(row.createdAt)}</small><small>PDF{row.attachments?.length?` · ${row.attachments.map(attachment=>attachment.name).join(', ')}`:' · Geen extra bijlagen'}</small><MailDeliveryStatus status={row.status} webhook={row.webhook} compact/></span><RecordAction action="view" label="Bekijken" disabled={blocked} onClick={()=>{resend.current=null;setError('');setAgreementId(row.agreementId);setDeliveryId(row.id)}}/></div>)}</div></section>}
 </div></Dialog.Content></Dialog.Portal></Dialog.Root>;
}
