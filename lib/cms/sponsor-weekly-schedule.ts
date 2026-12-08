import {Temporal} from '@js-temporal/polyfill';
import {selectSponsorWeeklyOverview} from './sponsor-action-overview';
import type {SponsorWeeklyAction} from './sponsor-action-overview';
import type {CmsState} from './types';
export type {SponsorWeeklyAction} from './sponsor-action-overview';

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
/** Explicit task ownership, a fully signed agreement and paid invoices are required. */
export function selectSponsorWeeklyActions(state:CmsState,userId:string):SponsorWeeklyAction[]{
 return selectSponsorWeeklyOverview(state,userId).actions;
}
