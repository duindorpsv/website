import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {Webhook} from 'svix';
import {projectResendStatus,summarizeResendStatuses,resendEventTypes,type ResendStatusEvent} from '../../lib/cms/resend-status';
import {verifyResendWebhook} from '../../lib/server/resend-webhook';
import {resendOperation} from '../../lib/server/resend-status';
const at=(minute:number)=>new Date(Date.UTC(2026,10,30,12,minute)).toISOString();
const event=(kind:ResendStatusEvent['kind'],minute:number):ResendStatusEvent=>({kind,occurredAt:at(minute)});

test('provider delivery projection is independent of arrival order and keeps actual milestone times',()=>{
 const events=[event('email.clicked',4),event('email.sent',0),event('email.opened',3),event('email.delivered',2),event('email.opened',5),event('email.delivery_delayed',1)];
 const value=projectResendStatus(events)!;
 assert.deepEqual(value,{status:'clicked',lastEventAt:at(5),deliveredAt:at(2),openedAt:at(3),clickedAt:at(4),problemAt:''});
 for(let offset=0;offset<events.length;offset++)assert.deepEqual(projectResendStatus([...events.slice(offset),...events.slice(0,offset)].reverse()),value);
 assert.equal(projectResendStatus([event('email.opened',2)])?.deliveredAt,'','An open never invents an unreceived delivery event');
});
test('a temporary delay or late sent event never erases confirmed delivery',()=>{
 for(const kind of ['email.delivered','email.opened','email.clicked'] as const){
  const value=projectResendStatus([event(kind,1),event('email.delivery_delayed',3),event('email.sent',4)])!;
  assert.equal(value.status,kind.slice(6));assert.equal(value.lastEventAt,at(4));
 }
 assert.equal(projectResendStatus([event('email.sent',0),event('email.delivery_delayed',1)])?.status,'delayed');
});
test('permanent delivery problems stay visible through later engagement and delivered retries',()=>{
 for(const kind of ['email.failed','email.bounced','email.suppressed','email.complained'] as const){
  const value=projectResendStatus([event(kind,1),event('email.delivered',2),event('email.clicked',3)])!;
  assert.equal(value.status,kind.slice(6));assert.equal(value.problemAt,at(1));assert.equal(value.deliveredAt,at(2));
 }
 assert.equal(projectResendStatus([event('email.complained',1),event('email.bounced',2)])?.status,'complained');
});
test('aggregate mail status counts each recipient, including recipients without a webhook',()=>{
 const clicked=projectResendStatus([event('email.clicked',1)])!,bounced=projectResendStatus([event('email.bounced',2)])!;
 assert.deepEqual(summarizeResendStatuses([clicked,bounced,undefined]),{recipients:3,received:2,counts:{clicked:1,bounced:1},lastEventAt:at(2)});
 assert.equal(summarizeResendStatuses([undefined]),undefined);assert.equal(projectResendStatus([]),undefined);
});
test('mail correlations are scoped to the environment and unchanged from the existing provider tag',()=>{
 assert.equal(resendOperation('invoice-mail-example','test'),'11df651aab2b557aaf9a79bed8385aa04e0831a15ed74aa447594897b611dd2f');
 assert.notEqual(resendOperation('invoice-mail-example','test'),resendOperation('invoice-mail-example','production'));
});
test('Svix authenticates the exact raw body and rejects stale/tampered/wrong-secret requests',()=>{
 const secret='whsec_'+randomBytes(32).toString('base64'),webhook=new Webhook(secret),now=new Date(),id='msg_'+randomUUID();
 const raw=JSON.stringify({type:'email.delivered',created_at:now.toISOString(),data:{email_id:randomUUID(),tags:{cms_operation:'a'.repeat(64)},subject:'Private subject',to:['private@example.invalid']}});
 const sign=(body=raw,date=now)=>new Headers({'svix-id':id,'svix-timestamp':String(Math.floor(date.getTime()/1000)),'svix-signature':webhook.sign(id,date,body)});
 const verified=verifyResendWebhook(raw,sign(),secret);
 assert.equal(verified.id,id);assert.equal(verified.event?.type,'email.delivered');assert.ok(!JSON.stringify(verified).includes('private@example.invalid'));assert.ok(!JSON.stringify(verified).includes('Private subject'));
 for(const attempt of [()=>verifyResendWebhook(raw+' ',sign(),secret),()=>verifyResendWebhook(raw,new Headers(),secret),()=>verifyResendWebhook(raw,sign(),secret+'wrong'),()=>verifyResendWebhook(raw,sign(raw,new Date(Date.now()-600_000)),secret)])assert.throws(attempt,(error:any)=>error.code==='webhook-signature');
});
test('all supported email event schemas accept official object tags and discard sensitive extras',()=>{
 const secret='whsec_'+randomBytes(32).toString('base64'),webhook=new Webhook(secret),date=new Date();
 for(const type of resendEventTypes){
  const id='msg_'+randomUUID(),raw=JSON.stringify({type,created_at:date.toISOString(),data:{email_id:randomUUID(),tags:{cms_operation:'a'.repeat(64)},click:{link:'https://example.invalid/sensitive-token',ipAddress:'192.0.2.1'}}});
  const result=verifyResendWebhook(raw,new Headers({'svix-id':id,'svix-timestamp':String(Math.floor(date.getTime()/1000)),'svix-signature':webhook.sign(id,date,raw)}),secret);
  assert.equal(result.event?.type,type);assert.ok(!JSON.stringify(result).includes('sensitive-token'));assert.ok(!JSON.stringify(result).includes('192.0.2.1'));
 }
});
test('signed unrelated provider events are safely ignored while malformed delivery events fail',()=>{
 const secret='whsec_'+randomBytes(32).toString('base64'),webhook=new Webhook(secret),date=new Date();
 const verify=(value:unknown)=>{const id='msg_'+randomUUID(),raw=JSON.stringify(value);return verifyResendWebhook(raw,new Headers({'svix-id':id,'svix-timestamp':String(Math.floor(date.getTime()/1000)),'svix-signature':webhook.sign(id,date,raw)}),secret);};
 assert.equal(verify({type:'domain.created',data:{id:'not-an-email'}}).event,null);
 assert.throws(()=>verify({type:'email.delivered',created_at:date.toISOString(),data:{email_id:'not-a-provider-id'}}));
 assert.throws(()=>verify({type:'email.delivered',created_at:'invalid',data:{email_id:randomUUID()}}));
});
