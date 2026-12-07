'use client';

import {useEffect,useRef,useState,type ReactNode} from 'react';
import {Popover} from 'radix-ui';
import {ChevronDown,X} from 'lucide-react';
import type {ResendDeliveryStatus,ResendDeliverySummary} from '@/lib/cms/resend-status';
import type {MollieReviewReason} from '@/lib/cms/mollie-types';
import {mailDeliveryLabels,mailDeliveryLabel,mailEngagementExplanation,type MailSendStatus} from '@/lib/cms/mail-delivery-labels';
import './provider-delivery-status.css';

export type MollieStatusData={status:string;mode:'test'|'live';providerId?:string|null;webhookReceivedAt?:string|null;verifiedAt?:string|null;providerStatus?:string|null;errorCode?:string|null;reviewReason?:MollieReviewReason|null};
export const mollieStatusLabels:Record<string,string>={prepared:'Betaallink voorbereiden',uncertain:'Betaalaanvraag nog niet bevestigd',open:'Wacht op betaling',pending:'Betaling wordt verwerkt',authorized:'Betaling goedgekeurd, ontvangst volgt',paid:'Betaald',failed:'Betaling mislukt',canceled:'Betaling geannuleerd',expired:'Betaalpoging verlopen',review:'Betaling vraagt controle'};
const dateLabel=(value:string)=>{const date=new Date(value);return Number.isFinite(date.getTime())?new Intl.DateTimeFormat('nl-NL',{timeZone:'Europe/Amsterdam',day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(date):'';};
const problemStatuses=new Set(['bounced','complained','failed','suppressed']);
const statusTone=(status:string)=>problemStatuses.has(status)||status==='review'?'problem':['delayed','expired','partial'].includes(status)?'warning':['delivered','opened','clicked','paid'].includes(status)?'success':'';
function EventTime({label,value}:{label:string;value?:string|null}){return value&&dateLabel(value)?<div><dt>{label}</dt><dd><time dateTime={value}>{dateLabel(value)}</time></dd></div>:null;}

/** Hover never moves focus. Click/tap and keyboard pin the details until dismissed. */
function StatusChip({label,heading,tone='',compact=false,children}:{label:string;heading:string;tone?:string;compact?:boolean;children:ReactNode}){
 const [open,setOpen]=useState(false),hovered=useRef(false),hoverOpening=useRef(false),pinned=useRef(false),openTimer=useRef<ReturnType<typeof setTimeout>|null>(null),closeTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
 function clearTimers(){if(openTimer.current)clearTimeout(openTimer.current);if(closeTimer.current)clearTimeout(closeTimer.current);openTimer.current=null;closeTimer.current=null;}
 useEffect(()=>()=>clearTimers(),[]);
 function change(next:boolean){clearTimers();if(!next){pinned.current=false;hovered.current=false;}setOpen(next);}
 function enter(pointerType:string){if(pointerType!=='mouse'||!window.matchMedia('(hover: hover) and (pointer: fine)').matches)return;hovered.current=true;if(closeTimer.current)clearTimeout(closeTimer.current);if(!open)openTimer.current=setTimeout(()=>{hoverOpening.current=true;setOpen(true);},150);}
 function leave(){hovered.current=false;if(openTimer.current)clearTimeout(openTimer.current);if(!pinned.current)closeTimer.current=setTimeout(()=>{if(!hovered.current&&!pinned.current)change(false);},200);}
 return <Popover.Root open={open} onOpenChange={change}><Popover.Trigger asChild><button type="button" className={`pds-chip ${tone}${compact?' compact':''}`} aria-label={`${heading}: ${label}`} onPointerEnter={event=>enter(event.pointerType)} onPointerLeave={leave} onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){clearTimers();hoverOpening.current=false;pinned.current=true;}}} onClick={event=>{clearTimers();if(open&&hoverOpening.current){event.preventDefault();hoverOpening.current=false;pinned.current=true;}else{hoverOpening.current=false;pinned.current=!open;}}}><span>{label}</span><ChevronDown size={11} aria-hidden="true"/></button></Popover.Trigger><Popover.Portal><Popover.Content className="pds-popover" aria-label={heading} sideOffset={7} align="start" collisionPadding={12} sticky="always" onPointerEnter={event=>{if(event.pointerType==='mouse'){hovered.current=true;if(closeTimer.current)clearTimeout(closeTimer.current);}}} onPointerLeave={leave} onOpenAutoFocus={event=>{if(hoverOpening.current)event.preventDefault();}} onCloseAutoFocus={event=>{if(hoverOpening.current)event.preventDefault();}}><header><strong>{heading}</strong><Popover.Close type="button" aria-label="Statusdetails sluiten"><X size={15}/></Popover.Close></header><div className={`pds-popover-status ${tone}`}>{label}</div>{children}<Popover.Arrow className="pds-arrow" width={12} height={6}/></Popover.Content></Popover.Portal></Popover.Root>;
}
function MailExplanation({status}:{status:MailSendStatus|ResendDeliveryStatus['status']}){
 const text:Record<MailSendStatus|ResendDeliveryStatus['status'],string>={queued:'Deze e-mail staat klaar en wordt nog verstuurd.',accepted:'De e-mail is verzonden. De aflevering is nog niet bevestigd.',sent:'De e-mail is verzonden. De aflevering is nog niet bevestigd.',delivered:'De e-mail is afgeleverd bij de mailserver van de ontvanger. Dit bevestigt niet dat de e-mail is gelezen.',opened:mailEngagementExplanation,clicked:mailEngagementExplanation,delayed:'De aflevering is vertraagd. Er kan nog een nieuwe status volgen.',bounced:'Deze e-mail kon niet worden afgeleverd. Controleer het e-mailadres voordat je opnieuw verstuurt.',complained:'Voor deze e-mail is een spamklacht ontvangen. Neem zo nodig via een andere weg contact op met de ontvanger.',failed:'De e-mail kon niet worden verzonden of afgeleverd. Controleer de verzending voordat je opnieuw probeert.',suppressed:'Deze verzending is geblokkeerd. Controleer het e-mailadres en de eerdere meldingen voordat je opnieuw verstuurt.',cancelled:'Deze verzending is geannuleerd.'};
 return <p>{text[status]}</p>;
}
function MailTimes({webhook}:{webhook?:ResendDeliveryStatus}){return webhook?<dl><EventTime label="Laatste status" value={webhook.lastEventAt}/><EventTime label="Afgeleverd" value={webhook.deliveredAt}/><EventTime label="Geopend" value={webhook.openedAt}/><EventTime label="Aangeklikt" value={webhook.clickedAt}/></dl>:null;}

export function MailDeliveryStatus({status,webhook,compact=false,contextLabel}:{status:MailSendStatus;webhook?:ResendDeliveryStatus;compact?:boolean;contextLabel?:string}){
 const current=webhook?.status||status;
 return <span className="pds-status" data-mail-status={current}><StatusChip label={mailDeliveryLabel(status,webhook)} heading="E-mailstatus" tone={statusTone(current)} compact={compact}>{contextLabel&&<p className="pds-context">{contextLabel}</p>}<MailExplanation status={current}/><MailTimes webhook={webhook}/></StatusChip></span>;
}

/** Each recipient result remains visible; one delivery never represents the whole group. */
export function MailDeliverySummary({summary,compact=true,contextLabel}:{summary:ResendDeliverySummary;compact?:boolean;contextLabel?:string}){
 const entries=Object.entries(summary.counts).filter(([,count])=>count&&count>0) as [ResendDeliveryStatus['status'],number][];
 const priority=(status:string)=>problemStatuses.has(status)?0:status==='delayed'?1:2;entries.sort(([a],[b])=>priority(a)-priority(b));
 return <span className="pds-status pds-summary" data-mail-status="summary">{entries.map(([status,count])=><StatusChip key={status} label={`${count} × ${mailDeliveryLabels[status]}`} heading="E-mailstatus" tone={statusTone(status)} compact={compact}>{contextLabel&&<p className="pds-context">{contextLabel}</p>}<p>Deze status geldt voor {count} van de {summary.recipients} ontvanger(s).</p><MailExplanation status={status}/><dl><EventTime label="Laatste status in deze verzending" value={summary.lastEventAt}/></dl></StatusChip>)}{summary.received<summary.recipients&&<StatusChip label={`${summary.recipients-summary.received} × Aflevering nog niet bevestigd`} heading="E-mailstatus" compact={compact}>{contextLabel&&<p className="pds-context">{contextLabel}</p>}<p>Voor {summary.recipients-summary.received} ontvanger(s) is nog geen afleverstatus bekend. Zonder melding kunnen we niet vaststellen of de e-mail is afgeleverd of geopend.</p></StatusChip>}</span>;
}

export function MailSendSummary({status,recipients,accepted,failed,contextLabel}:{status:MailSendStatus|'partial';recipients:number;accepted:number;failed:number;contextLabel?:string}){
 const label=status==='partial'?`E-mail deels verzonden (${accepted}/${recipients})`:status==='accepted'?`E-mail verzonden (${accepted}/${recipients})`:mailDeliveryLabel(status);
 return <span className="pds-status"><StatusChip label={label} heading="E-mailstatus" tone={statusTone(status)} compact>{contextLabel&&<p className="pds-context">{contextLabel}</p>}<p>{recipients} ontvanger(s): {accepted} verzonden, {failed} mislukt. De aflevering is nog niet bevestigd.</p>{status==='partial'&&<p>Niet alle verzendingen hebben dezelfde status. Controleer mislukte of nog niet afgeronde verzendingen.</p>}</StatusChip></span>;
}

export type MailStatusItem={label:string;status:MailSendStatus;webhook?:ResendDeliveryStatus;summary?:ResendDeliverySummary;sendSummary?:{recipients:number;accepted:number;failed:number;partial:boolean;queued?:number;cancelled?:number}};

/** A relationship stays one line; every source and recipient outcome is retained in its details. */
export function MailDeliveryGroup({items}:{items:MailStatusItem[]}){
 if(!items.length)return null;
 const priority=(item:MailStatusItem)=>item.sendSummary?.failed||problemStatuses.has(item.webhook?.status||item.status)||Object.entries(item.summary?.counts||{}).some(([status,count])=>count&&problemStatuses.has(status))?0:item.sendSummary?.partial||item.webhook?.status==='delayed'||item.summary?.counts.delayed?1:2;
 const ordered=[...items].sort((a,b)=>priority(a)-priority(b));
 const statuses=items.flatMap(item=>item.summary?Object.keys(item.summary.counts):[item.webhook?.status||item.status]);
 const tone=statuses.some(status=>problemStatuses.has(status))||items.some(item=>item.sendSummary?.failed)?'problem':statuses.includes('delayed')||items.some(item=>item.sendSummary?.partial)?'warning':statuses.some(status=>['delivered','opened','clicked'].includes(status))?'success':'';
 return <span className="pds-status"><StatusChip label={`E-mailmeldingen (${items.length})`} heading="E-mailstatus" tone={tone} compact><ul className="pds-group">{ordered.map((item,index)=><li key={index}><strong>{item.label}</strong>{item.sendSummary&&<p>{item.sendSummary.recipients} ontvanger(s): {item.sendSummary.accepted} verzonden, {item.sendSummary.failed} mislukt{item.sendSummary.queued!==undefined?`, ${item.sendSummary.queued} in wachtrij`:""}{item.sendSummary.cancelled!==undefined?`, ${item.sendSummary.cancelled} geannuleerd`:""}.{item.sendSummary.partial?' Niet alle verzendingen zijn afgerond.':''}</p>}{item.summary?<><p>{item.summary.recipients} ontvanger(s)</p>{Object.entries(item.summary.counts).map(([status,count])=>count?<p className={statusTone(status)} key={status}>{count} × {mailDeliveryLabels[status as ResendDeliveryStatus['status']]}</p>:null)}{item.summary.received<item.summary.recipients&&<p>{item.summary.recipients-item.summary.received} × Aflevering nog niet bevestigd</p>}<dl><EventTime label="Laatste status" value={item.summary.lastEventAt}/></dl></>:<><p className={statusTone(item.webhook?.status||item.status)}>{item.sendSummary?.partial?`E-mail deels verzonden (${item.sendSummary.accepted}/${item.sendSummary.recipients})`:mailDeliveryLabel(item.status,item.webhook)}</p>{item.sendSummary?.partial?<p>Een deel van deze verzending is nog niet afgerond of is mislukt. De aflevering is nog niet bevestigd.</p>:<MailExplanation status={item.webhook?.status||item.status}/>} <MailTimes webhook={item.webhook}/></>}</li>)}</ul><p>{mailEngagementExplanation}</p></StatusChip></span>;
}

const paymentReviewExplanations:Record<MollieReviewReason,string>={
 reversal:'Mollie meldt een terugbetaling of terugboeking. Controleer of deze wijziging juist in de factuuradministratie is verwerkt.',
 'invoice-mismatch':'Het bedrag, de valuta of de factuurgegevens komen niet overeen met de gegevens van de betaling. Controleer de factuur en de bijbehorende betaalreferentie.',
 'attempt-conflict':'Er zijn meerdere of tegenstrijdige betaalpogingen bij deze factuur. Controleer welke betaling bij de factuur hoort voordat je een nieuw betaalverzoek maakt.',
 'creation-uncertain':'De aanmaak van deze betaalpoging is nog niet bevestigd. Een nieuw betaalverzoek kan tot een dubbele betaalpoging leiden.',
};
function PaymentExplanation({attempt}:{attempt:MollieStatusData}){
 const awaitingVerification=!!attempt.webhookReceivedAt&&(!attempt.verifiedAt||attempt.webhookReceivedAt>attempt.verifiedAt);
 return <><p>{attempt.mode==='test'?'Dit is een testbetaling. Een testbetaling boekt de factuur niet af.':'Dit is een livebetaling.'}</p>{awaitingVerification&&<p>Er is een nieuwe betaalmelding ontvangen. De controle van de betaalstatus volgt.</p>}{attempt.status==='expired'&&<p>Deze tijdelijke betaalpoging is verlopen. De vaste factuurlink blijft bij een open factuur bruikbaar; de ontvanger kan daar zelf een nieuwe betaalpoging starten. Oudere mails met een rechtstreekse betaallink moet je bewust opnieuw versturen.</p>}{attempt.status==='paid'&&attempt.mode==='live'&&<p>De factuur is bijgewerkt op basis van de bevestigde betaling.</p>}{attempt.status==='open'&&<p>Er is nog geen betaling bevestigd.</p>}{attempt.status==='review'&&<>{attempt.verifiedAt&&<p>De betaalstatus is rechtstreeks bij Mollie gecontroleerd.</p>}{attempt.providerStatus==='paid'&&<p>Mollie meldt de betaalstatus betaald; er is aanvullende controle nodig.</p>}<p>{attempt.reviewReason?paymentReviewExplanations[attempt.reviewReason]:'De financiële controle is nog niet afgerond. Via Betaalstatus controleren bij de factuur kunnen de gegevens opnieuw bij Mollie worden opgehaald.'}</p></>}<dl><EventTime label="Betaalmelding ontvangen" value={attempt.webhookReceivedAt}/><EventTime label="Betaalstatus gecontroleerd" value={attempt.verifiedAt}/>{attempt.providerId&&<div><dt>Betaalreferentie</dt><dd>{attempt.providerId}</dd></div>}</dl></>;
}
const paymentLabel=(attempt:MollieStatusData)=>attempt.status==='paid'&&attempt.mode==='test'?'Testbetaling voltooid':mollieStatusLabels[attempt.status]||'Betaalstatus wordt gecontroleerd';
export function MolliePaymentStatus({attempt,compact=false,contextLabel}:{attempt?:MollieStatusData|null;compact?:boolean;contextLabel?:string}){
 if(!attempt)return null;
 return <span className="pds-status" data-payment-status={attempt.status}><StatusChip label={paymentLabel(attempt)} heading="Betaalstatus" tone={statusTone(attempt.status)} compact={compact}>{contextLabel&&<p className="pds-context">{contextLabel}</p>}<PaymentExplanation attempt={attempt}/></StatusChip></span>;
}
export function PaymentStatusGroup({items}:{items:{label:string;invoiceStatus:'open'|'paid'|'cancelled';attempt:MollieStatusData}[]}){
 if(!items.length)return null;
 const priority=(item:typeof items[number])=>item.attempt.status==='review'?0:item.invoiceStatus==='open'?['failed','expired','canceled','uncertain'].includes(item.attempt.status)?1:2:3;
 const ordered=[...items].sort((a,b)=>priority(a)-priority(b));
 const relevant=items.filter(item=>item.invoiceStatus==='open'||item.attempt.status==='review');
 const tone=relevant.some(item=>['review','failed'].includes(item.attempt.status))?'problem':relevant.some(item=>['expired','uncertain','canceled'].includes(item.attempt.status))?'warning':items.every(item=>item.invoiceStatus==='paid')?'success':'';
 return <span className="pds-status"><StatusChip label={`Betaalmeldingen (${items.length})`} heading="Betaalstatus" tone={tone} compact><ul className="pds-group">{ordered.map(item=><li key={item.label}><strong>{item.label}</strong><p>Factuur: {item.invoiceStatus==='paid'?'betaald':item.invoiceStatus==='cancelled'?'geannuleerd':'openstaand'}</p><p className={statusTone(item.attempt.status)}>{paymentLabel(item.attempt)}</p><PaymentExplanation attempt={item.attempt}/></li>)}</ul></StatusChip></span>;
}
