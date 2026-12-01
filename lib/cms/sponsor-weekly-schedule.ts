import {Temporal} from '@js-temporal/polyfill';
import type {SponsorTask} from './sponsorship-types';
import type {CmsState} from './types';

export const sponsorReminderTimeZone='Europe/Amsterdam';
/** A missed scan catches up only in this calendar week, after Monday noon. */
export function sponsorWeeklyWindow(now:Date=new Date()){
 const local=Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(sponsorReminderTimeZone);
 const monday=local.toPlainDate().subtract({days:local.dayOfWeek-1});
 const scheduled=monday.toZonedDateTime({timeZone:sponsorReminderTimeZone,plainTime:'12:00'});
 if(local.epochMilliseconds<scheduled.epochMilliseconds)return null;
 return {weekStart:monday.toString(),scheduledAt:scheduled.toInstant().toString(),endsAt:monday.add({days:7}).toZonedDateTime({timeZone:sponsorReminderTimeZone,plainTime:'00:00'}).toInstant().toString()};
}
/** Installation never backfills a Monday slot that preceded activation. */
export function sponsorWeeklySlotActive(window:ReturnType<typeof sponsorWeeklyWindow>,activatedAt:Date|string){
 return !!window&&Date.parse(window.scheduledAt)>=new Date(activatedAt).getTime();
}
export type SponsorWeeklyAction={taskId:string;sponsorId:string;agreementId:string;sponsorName:string;title:string;dueDate:string;status:'open'|'in-progress';agreementHash:string};
/** Explicit task ownership is required; company ownership and committee mail never substitute. */
export function selectSponsorWeeklyActions(state:CmsState,userId:string):SponsorWeeklyAction[]{
 const data=state.sponsorship;if(!data||!userId)return [];
 const companies=new Map(data.sponsors.filter(s=>!(s as typeof s&{deletedAt?:string}).deletedAt).map(s=>[s.id,s]));
 const agreements=new Map(data.agreements.filter(a=>a.status==='signed').map(a=>[a.id,a]));
 return data.tasks.filter((task):task is SponsorTask&{status:'open'|'in-progress'}=>task.ownerId===userId&&['open','in-progress'].includes(task.status))
  .flatMap(task=>{const company=companies.get(task.sponsorId),agreement=agreements.get(task.agreementId);return company&&agreement?.sponsorId===company.id?[{taskId:task.id,sponsorId:company.id,agreementId:agreement.id,sponsorName:company.name,title:task.title,dueDate:task.dueDate,status:task.status,agreementHash:agreement.documentHash}]:[];})
  .sort((a,b)=>(a.dueDate||'9999-12-31').localeCompare(b.dueDate||'9999-12-31')||a.sponsorName.localeCompare(b.sponsorName,'nl')||a.title.localeCompare(b.title,'nl')||a.taskId.localeCompare(b.taskId));
}
