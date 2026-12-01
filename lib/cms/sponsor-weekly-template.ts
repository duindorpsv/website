import {z} from 'zod';

export const sponsorWeeklyActionReminderTemplateSchema=z.object({
 subject:z.string().min(1).max(200).refine(value=>!!value.trim()&&!/[\r\n\u0000-\u001f\u007f]/.test(value),'Gebruik een onderwerp zonder regelafbrekingen.'),
 intro:z.string().max(4000),
 closing:z.string().max(4000)
}).strict();

export type SponsorWeeklyActionReminderTemplate=z.infer<typeof sponsorWeeklyActionReminderTemplateSchema>;
export type SponsorWeeklyReminderInput={recipientName:string;weekStart:string;actions:{sponsorName:string;title:string;dueDate:string}[];baseUrl:string};

export const defaultSponsorWeeklyActionReminderTemplate:Readonly<SponsorWeeklyActionReminderTemplate>=Object.freeze({
 subject:'Jouw openstaande sponsoracties – {{week}}',
 intro:'Er staan {{aantal}} bevestigde sponsorafspraken voor je open. Hieronder vind je jouw acties voor de week van {{week}}.',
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

/** Fixed bullets and the backoffice link cannot be removed by editing the prose. */
export function renderSponsorWeeklyReminder(input:SponsorWeeklyReminderInput,template?:SponsorWeeklyActionReminderTemplate):{subject:string;text:string;html:string}{
 if(!input.actions.length)throw new Error('Een wekelijkse actieherinnering vereist minimaal één openstaande actie.');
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
 const text=[greeting,intro,bullets.map(bullet=>`• ${bullet}`).join('\n'),`Bekijk en werk je acties bij: ${backofficeUrl}`,closing].filter(Boolean).join('\n\n');
 const html=`<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;padding:24px;background:#f4f7fb;color:#173b60;font:16px/1.6 Arial,sans-serif"><main style="max-width:640px;margin:auto;padding:28px;background:#fff;border:1px solid #dce5ef;border-radius:10px"><p style="margin:0 0 16px">${escapeHtml(greeting)}</p>${paragraphs(intro)}<ul style="margin:0 0 20px;padding-left:24px">${bullets.map(bullet=>`<li style="margin:0 0 10px">${escapeHtml(bullet)}</li>`).join('')}</ul><p style="margin:0 0 20px"><a href="${escapeHtml(backofficeUrl)}" style="color:#125d9f">Bekijk en werk je acties bij</a></p>${paragraphs(closing)}</main></body></html>`;
 return {subject,text,html};
}
