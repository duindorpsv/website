import type {ResendDeliveryStatus,ResendDeliverySummary} from '@/lib/cms/resend-status';
import './provider-delivery-status.css';

type SendStatus='queued'|'accepted'|'failed'|'cancelled';
export type MollieStatusData={status:string;mode:'test'|'live';providerId?:string|null;webhookReceivedAt?:string|null;verifiedAt?:string|null;providerStatus?:string|null;errorCode?:string|null};
export const resendStatusLabels:Record<ResendDeliveryStatus['status'],string>={sent:'Door Resend verzonden · aflevering niet bevestigd',delivered:'Bij de mailserver afgeleverd',opened:'Openmelding ontvangen',clicked:'Klikmelding ontvangen',delayed:'Aflevering vertraagd',bounced:'Niet afgeleverd (bounce)',complained:'Spamklacht ontvangen',failed:'Aflevering mislukt',suppressed:'Verzending door Resend geblokkeerd'};
const sendLabels:Record<SendStatus,string>={queued:'In de verzendwachtrij',accepted:'Door Resend geaccepteerd · aflevering niet bevestigd',failed:'Verzending niet bevestigd',cancelled:'Verzending geannuleerd'};
export const mollieStatusLabels:Record<string,string>={prepared:'Betaallink voorbereiden',uncertain:'Aanvraag nog niet door Mollie bevestigd',open:'Wacht op betaling',pending:'Betaling wordt verwerkt',authorized:'Betaling goedgekeurd, ontvangst volgt',paid:'Betaald',failed:'Betaling mislukt',canceled:'Betaling geannuleerd',expired:'Betaallink verlopen',review:'Controleer deze betaling in Mollie'};
const dateLabel=(value:string)=>{const date=new Date(value);return Number.isFinite(date.getTime())?new Intl.DateTimeFormat('nl-NL',{timeZone:'Europe/Amsterdam',day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(date):'';};
const problemStatuses=new Set(['bounced','complained','failed','suppressed']);
function EventTime({label,value}:{label:string;value?:string|null}){return value&&dateLabel(value)?<small>{label}: <time dateTime={value}>{dateLabel(value)}</time></small>:null;}

/** API acceptance and a verified delivery event are deliberately separate. */
export function MailDeliveryStatus({status,webhook,compact=false}:{status:SendStatus;webhook?:ResendDeliveryStatus;compact?:boolean}){
 const current=webhook?.status||status,tone=problemStatuses.has(current)?'problem':current==='delayed'?'warning':['delivered','opened','clicked'].includes(current)?'success':'';
 return <span className={`pds-status ${tone}${compact?' compact':''}`} data-mail-status={current}>
  <span className="pds-provider">Resend</span><strong>{webhook?resendStatusLabels[webhook.status]:sendLabels[status]}</strong>
  {webhook?<><EventTime label="Laatste melding" value={webhook.lastEventAt}/>{!compact&&<><EventTime label="Afgeleverd" value={webhook.deliveredAt}/><EventTime label="Openmelding" value={webhook.openedAt}/><EventTime label="Klikmelding" value={webhook.clickedAt}/>{['opened','clicked'].includes(webhook.status)&&<small>Open- en klikmeldingen zijn providerregistraties; ze bevestigen geen persoonlijke lezing.</small>}</>}</>:status==='accepted'&&!compact?<small>Er is nog geen bevestigde bezorgmelding ontvangen.</small>:null}
 </span>;
}

/** Multi-recipient documents show every result instead of selecting one event. */
export function MailDeliverySummary({summary}:{summary:ResendDeliverySummary}){
 const entries=Object.entries(summary.counts).filter(([,count])=>count&&count>0) as [ResendDeliveryStatus['status'],number][];
 return <span className="pds-status compact" data-mail-status="summary"><span className="pds-provider">Resend · {summary.received}/{summary.recipients} ontvangers met bezorgmelding</span>{entries.map(([status,count])=><small key={status} className={problemStatuses.has(status)?'pds-problem':''}>{count} × {resendStatusLabels[status]}</small>)}{summary.received<summary.recipients&&<small>{summary.recipients-summary.received} ontvanger(s): aflevering niet bevestigd</small>}<EventTime label="Laatste melding" value={summary.lastEventAt}/></span>;
}

export function MolliePaymentStatus({attempt,compact=false}:{attempt?:MollieStatusData|null;compact?:boolean}){
 if(!attempt)return <span className="pds-status compact"><span className="pds-provider">Mollie</span><small>Nog geen betaalverzoek</small></span>;
 const awaitingVerification=!!attempt.webhookReceivedAt&&(!attempt.verifiedAt||attempt.webhookReceivedAt>attempt.verifiedAt);
 return <span className={`pds-status${attempt.status==='paid'?' success':['failed','review'].includes(attempt.status)?' problem':''}${compact?' compact':''}`} data-payment-status={attempt.status}>
  <span className="pds-provider">Mollie · {attempt.mode==='test'?'Test':'Live'}</span><strong>{attempt.status==='paid'&&attempt.mode==='test'?'Testbetaling voltooid':mollieStatusLabels[attempt.status]||'Betaalstatus wordt gecontroleerd'}</strong>
  {awaitingVerification&&<small>Nieuwe melding ontvangen; controle bij Mollie volgt.</small>}
  <EventTime label="Webhook ontvangen" value={attempt.webhookReceivedAt}/><EventTime label="Bij Mollie gecontroleerd" value={attempt.verifiedAt}/>
  {!compact&&attempt.providerId&&<small>Betaalreferentie: {attempt.providerId}</small>}{attempt.status==='paid'&&attempt.mode==='live'&&!compact&&<small>De factuur is bijgewerkt op basis van de bevestigde betaling.</small>}{attempt.mode==='test'&&!compact&&<small>Een testbetaling boekt de factuur niet af.</small>}
 </span>;
}
