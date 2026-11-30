import {sql} from 'drizzle-orm';
import {pgTable,text,uuid,timestamp,index,check} from 'drizzle-orm/pg-core';

// Store only the signed event identity and correlation metadata, never its body.
export const resendEvents=pgTable('cms_resend_events',{
 id:text('id').primaryKey(),providerId:uuid('provider_id').notNull(),operationHash:text('operation_hash'),kind:text('kind').notNull(),
 occurredAt:timestamp('occurred_at',{withTimezone:true}).notNull(),receivedAt:timestamp('received_at',{withTimezone:true}).notNull().defaultNow(),
},t=>[
 index('resend_event_provider_time_idx').on(t.providerId,t.occurredAt),
 index('resend_event_operation_time_idx').on(t.operationHash,t.occurredAt),
 index('resend_event_received_idx').on(t.receivedAt),
 check('resend_event_id_check',sql`length(${t.id}) between 1 and 200`),
 check('resend_event_operation_check',sql`${t.operationHash} is null or ${t.operationHash} ~ '^[a-f0-9]{64}$'`),
 check('resend_event_kind_check',sql`${t.kind} in ('email.sent','email.delivered','email.opened','email.clicked','email.delivery_delayed','email.bounced','email.complained','email.failed','email.suppressed')`),
]).enableRLS();
