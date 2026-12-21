import assert from 'node:assert/strict';
import test from 'node:test';
import {appendVerifiedSponsorEmailLinkSignature, appendVerifiedSponsorSignature, createSponsorAgreementFromDraft, createSponsorProposal, getSponsorAgreementHtml, requestSponsorSigningCode} from '../../lib/cms/sponsorship';
import {renderSponsorAgreementDeliveryHtml} from '../../lib/cms/sponsor-agreement-delivery';
import {sponsorshipEntitySchemas} from '../../lib/cms/sponsorship-schema';
import {sponsorPdfFixture} from '../helpers/sponsor-pdf-fixture';
import {committee, sponsorV72Fixture} from '../helpers/sponsor-v72-fixture';

const input = {name: ' Externe Ondertekenaar ', function: ' Directeur ', consent: true};
function fixture() {
  const state = sponsorV72Fixture(), proposal = createSponsorProposal(state, committee, 'sponsor-dg', 'package-clubvriend', 'agreement');
  const agreement = createSponsorAgreementFromDraft(state, committee, proposal.id);
  const at = new Date().toISOString();
  return {state, agreement, proof: {id: crypto.randomUUID(), linkId: crypto.randomUUID(), challengeId: crypto.randomUUID(), email: 'extern@example.invalid', documentHash: agreement.documentHash, verifiedAt: at, ipAddress: '', at}};
}

test('an email-link proof records an external identity without creating an account or changing the captured document', () => {
  const {state, agreement, proof} = fixture(), members = JSON.stringify(state.members), memberships = JSON.stringify(state.sponsorship!.memberships), before = agreement.snapshotBytes;
  const signature = appendVerifiedSponsorEmailLinkSignature(agreement, input, proof);
  assert.equal(signature.userId, 'sponsor-email-link:' + proof.linkId);
  assert.equal(signature.name, 'Externe Ondertekenaar');
  assert.equal(signature.function, 'Directeur');
  assert.equal(signature.email, proof.email);
  assert.equal(signature.party, 'sponsor');
  assert.equal(signature.verification, 'email-otp');
  assert.equal(signature.demo, false);
  assert.equal(signature.challengeId, proof.challengeId);
  assert.equal(signature.at, proof.at);
  assert.equal(agreement.status, 'awaiting-club-signature');
  assert.deepEqual(agreement.signatures, [signature]);
  assert.equal(agreement.snapshotBytes, before);
  assert.equal(JSON.stringify(state.members), members);
  assert.equal(JSON.stringify(state.sponsorship!.memberships), memberships);
  assert.equal(state.sponsorship!.invoices.length, 0);
  assert.doesNotThrow(() => sponsorshipEntitySchemas.agreements.parse([agreement]));
});

test('missing consent, identity, document binding, or verification metadata never changes an agreement', () => {
  for (const changes of [{consent: false}, {name: ' '}, {function: ' '}, {name: 'n'.repeat(201)}, {function: 'f'.repeat(201)}]) {
    const {agreement, proof} = fixture(), before = JSON.stringify(agreement);
    assert.throws(() => appendVerifiedSponsorEmailLinkSignature(agreement, {...input, ...changes}, proof));
    assert.equal(JSON.stringify(agreement), before);
  }
  for (const changes of [{documentHash: '0'.repeat(64)}, {id: ''}, {challengeId: ''}, {linkId: 'other-document'}, {email: 'invalid'}, {email: 'Extern@example.invalid'}, {verifiedAt: 'invalid'}, {at: 'invalid'}, {verifiedAt: '2100-01-01T00:00:00.000Z'}]) {
    const {agreement, proof} = fixture(), before = JSON.stringify(agreement);
    assert.throws(() => appendVerifiedSponsorEmailLinkSignature(agreement, input, {...proof, ...changes}));
    assert.equal(JSON.stringify(agreement), before);
  }
  const {agreement, proof} = fixture();
  agreement.snapshot.sponsorName = 'Changed after capture';
  const before = JSON.stringify(agreement);
  assert.throws(() => appendVerifiedSponsorEmailLinkSignature(agreement, input, proof));
  assert.equal(JSON.stringify(agreement), before);
});

test('a cancelled or previously signed agreement cannot accept another sponsor proof', () => {
  const cancelled = fixture();
  cancelled.agreement.status = 'cancelled';
  assert.throws(() => appendVerifiedSponsorEmailLinkSignature(cancelled.agreement, input, cancelled.proof));
  const {agreement, proof} = fixture();
  appendVerifiedSponsorEmailLinkSignature(agreement, input, proof);
  const before = JSON.stringify(agreement);
  assert.throws(() => appendVerifiedSponsorEmailLinkSignature(agreement, input, {...proof, id: crypto.randomUUID()}));
  assert.equal(JSON.stringify(agreement), before);
});

test('club signing rejects the external signer email and a distinct club identity completes the existing workflow', () => {
  const {state, agreement, proof} = fixture();
  appendVerifiedSponsorEmailLinkSignature(agreement, input, proof);
  const staff = state.members.find(member => member.id === committee)!;
  staff.email = proof.email.toUpperCase();
  assert.throws(() => requestSponsorSigningCode(state, committee, agreement.id, 'club'), /afzonderlijke e-mailadressen/);
  assert.throws(() => appendVerifiedSponsorSignature(state, committee, agreement.id, 'club', input, {challengeId: 'club', email: proof.email, verifiedAt: proof.at, ipAddress: ''}), /afzonderlijke e-mailadressen/);
  assert.equal(agreement.signatures.length, 1);
  staff.email = 'club@example.invalid';
  const challenge = requestSponsorSigningCode(state, committee, agreement.id, 'club');
  appendVerifiedSponsorSignature(state, committee, agreement.id, 'club', input, {challengeId: challenge.id, email: challenge.email, verifiedAt: proof.at, ipAddress: ''});
  assert.equal(agreement.status, 'signed');
  assert.equal(agreement.signatures.length, 2);
  assert.equal(agreement.signatures[1].userId, committee);
  assert.ok(state.sponsorship!.tasks.length > 0);
});

test('document HTML identifies external signing references and describes separate email verification', () => {
  const {state, agreement, proof} = fixture();
  appendVerifiedSponsorEmailLinkSignature(agreement, input, proof);
  const html = getSponsorAgreementHtml(state, committee, agreement.id);
  assert.match(html, /Externe ondertekenreferentie: sponsor-email-link:/);
  assert.doesNotMatch(html, /Gebruikersreferentie: sponsor-email-link:/);
  const sample = sponsorPdfFixture().sponsorship!.agreements[0];
  const preview = renderSponsorAgreementDeliveryHtml({proposalId: sample.proposalId, sponsorId: sample.sponsorId, agreementNumber: sample.number, version: sample.version, snapshot: sample.snapshot, snapshotBytes: sample.snapshotBytes, documentHash: sample.documentHash});
  assert.match(preview, /afzonderlijke e-mailverificaties/);
  assert.doesNotMatch(preview, /afzonderlijke accounts/);
});
