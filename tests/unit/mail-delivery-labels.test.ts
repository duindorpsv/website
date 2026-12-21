import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mailDeliveryLabels,mailSendStatusLabels,mailDeliveryLabel,mailEngagementExplanation} from '../../lib/cms/mail-delivery-labels';
import {projectResendStatus,summarizeResendStatuses} from '../../lib/cms/resend-status';
import {isProviderAdmin,requireProviderAdmin} from '../../lib/server/provider-admin';
const at='2026-12-01T10:00:00.000Z';

test('ordinary mail status vocabulary is provider-neutral in every sending and webhook state',()=>{
 for(const label of [...Object.values(mailSendStatusLabels),...Object.values(mailDeliveryLabels),mailEngagementExplanation]){
  assert.ok(label.trim());assert.doesNotMatch(label,/resend|https?:|webhook|\bAPI\b/i);
 }
 for(const status of ['queued','accepted','failed','cancelled'] as const)assert.equal(mailDeliveryLabel(status),mailSendStatusLabels[status]);
 for(const status of Object.keys(mailDeliveryLabels) as (keyof typeof mailDeliveryLabels)[])assert.equal(mailDeliveryLabel('accepted',{status}),mailDeliveryLabels[status]);
});
test('a sending receipt never claims delivery, opening, or an unread email',()=>{
 const accepted=mailDeliveryLabel('accepted');assert.notEqual(accepted,mailDeliveryLabels.delivered);assert.notEqual(accepted,mailDeliveryLabels.opened);assert.notEqual(accepted,mailDeliveryLabels.clicked);
 assert.doesNotMatch(accepted,/afgeleverd|geopend|gelezen|ongelezen/i);
 assert.equal(mailDeliveryLabel('accepted',projectResendStatus([{kind:'email.delivered',occurredAt:at}])),mailDeliveryLabels.delivered);
 assert.match(mailEngagementExplanation,/privacy|automatisch/i);assert.match(mailEngagementExplanation,/niet.*gelezen|geen.*gelezen/i);
});
test('engagement does not invent a delivery timestamp or erase a delivery problem',()=>{
 const opened=projectResendStatus([{kind:'email.opened',occurredAt:at}])!;assert.equal(opened.deliveredAt,'');assert.equal(opened.openedAt,at);assert.equal(mailDeliveryLabel('accepted',opened),mailDeliveryLabels.opened);
 const problem=projectResendStatus([{kind:'email.bounced',occurredAt:at},{kind:'email.clicked',occurredAt:at}])!;assert.equal(problem.status,'bounced');assert.equal(problem.clickedAt,at);assert.equal(mailDeliveryLabel('accepted',problem),mailDeliveryLabels.bounced);
 const sent=projectResendStatus([{kind:'email.sent',occurredAt:at}])!,summary=summarizeResendStatuses([sent,problem,undefined])!;
 assert.equal(summary.recipients,3);assert.equal(summary.received,2);assert.equal(summary.counts.delivered,undefined,'Receiving two callbacks does not prove delivery to two recipients');
});
test('technical provider administration requires the actual unscoped administrator role',()=>{
 assert.equal(isProviderAdmin({roleId:'admin',teamScoped:false}),true);assert.doesNotThrow(()=>requireProviderAdmin({roleId:'admin',teamScoped:false}));
 for(const principal of [{roleId:'settings-manager',teamScoped:false},{roleId:'sponsorcommissie',teamScoped:false},{roleId:'owner',teamScoped:false},{roleId:'admin',teamScoped:true}]){
  assert.equal(isProviderAdmin(principal),false);assert.throws(()=>requireProviderAdmin(principal),(error:any)=>error.status===403&&!/resend/i.test(error.message));
 }
});
