/** Provider receipt and delivery are separate facts. Opens/clicks can include automated scanners. */
export const resendEventTypes=['email.sent','email.delivered','email.opened','email.clicked','email.delivery_delayed','email.bounced','email.complained','email.failed','email.suppressed'] as const;
export type ResendEventType=typeof resendEventTypes[number];
export type ResendDeliveryState='sent'|'delivered'|'opened'|'clicked'|'delayed'|'bounced'|'complained'|'failed'|'suppressed';
export type ResendDeliveryStatus={status:ResendDeliveryState;lastEventAt:string;deliveredAt:string;openedAt:string;clickedAt:string;problemAt:string};
export type ResendDeliverySummary={recipients:number;received:number;counts:Partial<Record<ResendDeliveryState,number>>;lastEventAt:string};
export type ResendStatusEvent={kind:ResendEventType;occurredAt:string};
const state:Record<ResendEventType,ResendDeliveryState>={'email.sent':'sent','email.delivered':'delivered','email.opened':'opened','email.clicked':'clicked','email.delivery_delayed':'delayed','email.bounced':'bounced','email.complained':'complained','email.failed':'failed','email.suppressed':'suppressed'};
// Permanent failures remain visible even if a delayed success event arrives later.
// A transient delay cannot replace confirmed delivery or engagement.
const rank:Record<ResendDeliveryState,number>={sent:0,delayed:1,delivered:2,opened:3,clicked:4,failed:5,bounced:6,suppressed:7,complained:8};
export function projectResendStatus(events:readonly ResendStatusEvent[]):ResendDeliveryStatus|undefined{
 if(!events.length)return undefined;
 const valid=events.filter(event=>Number.isFinite(Date.parse(event.occurredAt))&&Object.hasOwn(state,event.kind));
 if(!valid.length)return undefined;
 const first=(kind:ResendEventType)=>valid.filter(event=>event.kind===kind).map(event=>new Date(event.occurredAt).toISOString()).sort()[0]||'';
 const ordered=valid.map(event=>({...event,occurredAt:new Date(event.occurredAt).toISOString()})).sort((a,b)=>a.occurredAt.localeCompare(b.occurredAt)||rank[state[a.kind]]-rank[state[b.kind]]);
 const strongest=ordered.reduce((current,event)=>rank[state[event.kind]]>rank[state[current.kind]]?event:current);
 const problems=ordered.filter(event=>rank[state[event.kind]]>=5);
 return {status:state[strongest.kind],lastEventAt:ordered.at(-1)!.occurredAt,deliveredAt:first('email.delivered'),openedAt:first('email.opened'),clickedAt:first('email.clicked'),problemAt:problems.at(-1)?.occurredAt||''};
}
export function summarizeResendStatuses(statuses:readonly (ResendDeliveryStatus|undefined)[]):ResendDeliverySummary|undefined{
 const received=statuses.filter((status):status is ResendDeliveryStatus=>!!status);
 if(!received.length)return undefined;
 const counts:ResendDeliverySummary['counts']={};for(const item of received)counts[item.status]=(counts[item.status]||0)+1;
 return {recipients:statuses.length,received:received.length,counts,lastEventAt:received.map(item=>item.lastEventAt).sort().at(-1)!};
}
