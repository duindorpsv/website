import {z} from 'zod';
import type {SponsorWeeklyPendingPayment,SponsorWeeklyPendingProposal} from './sponsor-action-overview';

export const sponsorWeeklyActionReminderTemplateSchema=z.object({
 subject:z.string().min(1).max(200).refine(value=>!!value.trim()&&!/[\r\n\u0000-\u001f\u007f]/.test(value),'Gebruik een onderwerp zonder regelafbrekingen.'),
 intro:z.string().max(4000),
 closing:z.string().max(4000)
}).strict();

export type SponsorWeeklyActionReminderTemplate=z.infer<typeof sponsorWeeklyActionReminderTemplateSchema>;
export type SponsorWeeklyReminderInput={recipientName:string;weekStart:string;actions:{sponsorName:string;title:string;dueDate:string}[];pendingProposals?:Pick<SponsorWeeklyPendingProposal,'sponsorName'|'title'|'dueDate'|'status'>[];pendingPayments?:Pick<SponsorWeeklyPendingPayment,'sponsorName'|'title'|'number'|'dueDate'|'status'|'amountCents'>[];baseUrl:string};

export const defaultSponsorWeeklyActionReminderTemplate:Readonly<SponsorWeeklyActionReminderTemplate>=Object.freeze({
 subject:'Jouw sponsoroverzicht – {{week}}',
 intro:'Hieronder vind je jouw sponsoroverzicht voor de week van {{week}}. Eerst de uit te voeren acties uit betaalde afspraken, daarna de voorstellen en betalingen die nog wachten.',
 closing:'Werk afgehandelde acties bij in de backoffice.\n\nBedankt voor je inzet!\nSponsorcommissie Duindorp SV'
});

export function normalizeSponsorWeeklyReminderTemplate(template?:SponsorWeeklyActionReminderTemplate):SponsorWeeklyActionReminderTemplate{
 const checked=sponsorWeeklyActionReminderTemplateSchema.parse(template??defaultSponsorWeeklyActionReminderTemplate);
 return {subject:checked.subject.trim(),intro:checked.intro.replace(/\r\n?/g,'\n').trim(),closing:checked.closing.replace(/\r\n?/g,'\n').trim()};
}

const oneLine=(value:string)=>value.replace(/[\u0000-\u001f\u007f\s]+/g,' ').trim();
const escapeHtml=(value:string)=>value.replace(/[&<>"']/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]!));
function calendarDate(value:string):Date|null{
 const day=value.slice(0,10);
 if(!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(day))return null;
 const date=new Date(day+'T12:00:00Z');
 return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===day?date:null;
}
const formatDate=(date:Date)=>new Intl.DateTimeFormat('nl-NL',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}).format(date);
const paragraphs=(value:string)=>value?value.split(/\n\s*\n/).map(paragraph=>`<p style="margin:0 0 16px">${escapeHtml(paragraph).replace(/\n/g,'<br>')}</p>`).join(''):'';
const proposalStatus:Record<SponsorWeeklyPendingProposal['status'],string>={draft:'Concept',sent:'Reactie sponsor afwachten',accepted:'Bevestigd; ondertekening afwachten','awaiting-signature':'Ondertekening sponsor afwachten','awaiting-club-signature':'Ondertekening club afwachten'};
const currency=(cents:number)=>new Intl.NumberFormat('nl-NL',{style:'currency',currency:'EUR'}).format(cents/100);
const tableCell='padding:12px 10px;border-bottom:1px solid #e2eaf2;vertical-align:top;overflow-wrap:anywhere;word-break:break-word';
const secondary=(text:string)=>`<span style="display:block;margin-top:3px;color:#60758a;font-size:12px;line-height:1.5">${escapeHtml(text)}</span>`;
const heading=(text:string,count:number)=>`<h2 style="margin:26px 0 12px;color:#173b60;font-size:18px;line-height:1.4">${text} <span style="color:#60758a;font-size:14px;font-weight:normal">(${count})</span></h2>`;
function overviewTable(label:string,headers:string[],rows:string[][]):string{
 return `<table aria-label="${escapeHtml(label)}" style="width:100%;table-layout:fixed;border-collapse:collapse;font-size:14px;line-height:1.5"><thead><tr>${headers.map(header=>`<th scope="col" style="${tableCell};background:#f0f5fa;color:#345772;text-align:left;font-size:12px">${escapeHtml(header)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(cell=>`<td style="${tableCell}">${cell}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

/** Fixed overview sections and the backoffice link cannot be removed by editing the prose. */
export function renderSponsorWeeklyReminder(input:SponsorWeeklyReminderInput,template?:SponsorWeeklyActionReminderTemplate):{subject:string;text:string;html:string}{
 const pendingProposals=input.pendingProposals??[],pendingPayments=input.pendingPayments??[];
 if(!input.actions.length&&!pendingProposals.length&&!pendingPayments.length)throw new Error('Een wekelijks sponsoroverzicht vereist minimaal één actie, afwachtend voorstel of afwachtende betaling.');
 const weekStart=calendarDate(input.weekStart);if(!weekStart)throw new Error('Ongeldige begindatum voor de week.');
 const base=new URL(input.baseUrl);
 if(!['https:','http:'].includes(base.protocol)||base.username||base.password)throw new Error('Ongeldige backoffice-URL.');
 const backofficeUrl=new URL('/beheer#sponsoring',base.origin).href;
 const configured=normalizeSponsorWeeklyReminderTemplate(template),name=oneLine(input.recipientName)||'commissielid';
 const values={naam:name,aantal:String(input.actions.length),week:formatDate(weekStart)};
 // Single-pass substitution keeps user-supplied names and titles as plain text.
 const replace=(value:string)=>value.replace(/\{\{\s*(naam|aantal|week)\s*\}\}/g,(_,key:keyof typeof values)=>values[key]);
 const subject=oneLine(replace(configured.subject)).slice(0,200).replace(/[\uD800-\uDBFF]$/,'');
 const greeting=`Beste ${name},`,intro=replace(configured.intro),closing=replace(configured.closing);
 const bullets=input.actions.map(action=>{
  const sponsor=oneLine(action.sponsorName)||'Sponsor',title=oneLine(action.title)||'Openstaande actie',due=calendarDate(action.dueDate);
  return `${sponsor}: ${title}${due?` (actiedatum: ${formatDate(due)})`:''}`;
 });
 const proposals=pendingProposals.map(proposal=>({sponsor:oneLine(proposal.sponsorName)||'Sponsor',title:oneLine(proposal.title)||'Sponsorvoorstel',status:proposalStatus[proposal.status],date:calendarDate(proposal.dueDate)}));
 const payments=pendingPayments.map(payment=>({sponsor:oneLine(payment.sponsorName)||'Sponsor',title:oneLine(payment.title)||'Sponsorafspraak',number:oneLine(payment.number),status:payment.status==='unbilled'?'Nog te factureren':'Betaling afwachten',amount:payment.amountCents===undefined?'':currency(payment.amountCents),date:calendarDate(payment.dueDate),dateLabel:payment.status==='unbilled'?'Startdatum':'Vervaldatum'}));
 const actionsTitle='Te doen · betaald',proposalsTitle='Afwachtende conceptvoorstellen',paymentsTitle='Afwachtende betalingen';
 const emptyActions='Geen openstaande acties uit betaalde sponsorafspraken.',emptyProposals='Geen afwachtende conceptvoorstellen.',emptyPayments='Geen afwachtende betalingen.';
 const text=[greeting,intro,`${actionsTitle} (${bullets.length})\n${bullets.length?bullets.map(bullet=>`• ${bullet}`).join('\n'):emptyActions}`,
  `${proposalsTitle} (${proposals.length})\n${proposals.length?['Sponsor | Voorstel | Status',...proposals.map(proposal=>`${proposal.sponsor} | ${proposal.title}${proposal.date?` (startdatum: ${formatDate(proposal.date)})`:''} | ${proposal.status}`)].join('\n'):emptyProposals}`,
  `${paymentsTitle} (${payments.length})\n${payments.length?['Sponsor | Factuur / afspraak | Betaling',...payments.map(payment=>`${payment.sponsor} | ${[payment.number,payment.title].filter((value,index,all)=>value&&all.indexOf(value)===index).join(' – ')}${payment.date?` (${payment.dateLabel.toLowerCase()}: ${formatDate(payment.date)})`:''} | ${[payment.amount,payment.status].filter(Boolean).join(' – ')}`)].join('\n'):emptyPayments}`,
  `Bekijk en werk je acties bij: ${backofficeUrl}`,closing].filter(Boolean).join('\n\n');
 const actionsHtml=bullets.length?`<ul style="margin:0;padding-left:22px">${bullets.map(bullet=>`<li style="margin:0 0 10px">${escapeHtml(bullet)}</li>`).join('')}</ul>`:`<p style="margin:0;color:#60758a">${emptyActions}</p>`;
 const proposalsHtml=proposals.length?overviewTable(proposalsTitle,['Sponsor','Voorstel','Status'],proposals.map(proposal=>[escapeHtml(proposal.sponsor),escapeHtml(proposal.title)+(proposal.date?secondary(`Startdatum: ${formatDate(proposal.date)}`):''),escapeHtml(proposal.status)])):`<p style="margin:0;color:#60758a">${emptyProposals}</p>`;
 const paymentsHtml=payments.length?overviewTable(paymentsTitle,['Sponsor','Factuur / afspraak','Betaling'],payments.map(payment=>[escapeHtml(payment.sponsor),escapeHtml(payment.number||payment.title)+(payment.number&&payment.title!==payment.number?secondary(payment.title):'')+(payment.date?secondary(`${payment.dateLabel}: ${formatDate(payment.date)}`):''),(payment.amount?escapeHtml(payment.amount)+secondary(payment.status):escapeHtml(payment.status))])):`<p style="margin:0;color:#60758a">${emptyPayments}</p>`;
 const html=`<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>@media(max-width:520px){.weekly-body{padding:12px!important}.weekly-card{padding:18px!important}}</style></head><body class="weekly-body" style="margin:0;padding:24px;background:#f4f7fb;color:#173b60;font:15px/1.65 Arial,sans-serif"><main class="weekly-card" style="max-width:640px;margin:auto;padding:28px;background:#fff;border:1px solid #dce5ef;border-radius:10px"><p style="margin:0 0 5px;color:#125d9f;font-size:12px;font-weight:bold;letter-spacing:1px;text-transform:uppercase">Sponsorcommissie · Duindorp SV</p><h1 style="margin:0 0 4px;color:#173b60;font-size:25px;line-height:1.3">Jouw sponsoroverzicht</h1><p style="margin:0 0 26px;color:#60758a">Week van ${escapeHtml(formatDate(weekStart))}</p><p style="margin:0 0 16px">${escapeHtml(greeting)}</p>${paragraphs(intro)}${heading(actionsTitle,bullets.length)}<div style="padding:16px;background:#f2f8f5;border:1px solid #d4e7db;border-radius:6px">${actionsHtml}</div>${heading(proposalsTitle,proposals.length)}${proposalsHtml}${heading(paymentsTitle,payments.length)}${paymentsHtml}<p style="margin:28px 0 24px"><a href="${escapeHtml(backofficeUrl)}" style="display:inline-block;padding:11px 18px;background:#125d9f;border-radius:5px;color:#fff;text-decoration:none;font-weight:bold">Bekijk en werk je acties bij</a></p><div style="border-top:1px solid #e2eaf2;padding-top:20px">${paragraphs(closing)}</div></main></body></html>`;
 return {subject,text,html};
}
