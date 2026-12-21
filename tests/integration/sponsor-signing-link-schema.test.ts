import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {after, test} from 'node:test';
import {readFile} from 'node:fs/promises';
import postgres from 'postgres';
import {databaseOptions} from '../../lib/server/database-config';
import {sqlClient, closeDb} from '../../db';
import {assertLocalSupabaseTests} from '../helpers/supabase-auth';

assertLocalSupabaseTests();
const sql = sqlClient();
after(closeDb);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
async function rollbackFixture(work: (tx: any) => Promise<void>, connection = sql) {
  const rollback = new Error('Rollback isolated signing-link fixture');
  await assert.rejects(connection.begin(async tx => {await work(tx); throw rollback;}), error => error === rollback);
}
async function fixture(tx: any, options: {ageDays?: number; documentVersion?: number} = {}) {
  const actorId = crypto.randomUUID(), sponsorId = crypto.randomUUID(), agreementId = crypto.randomUUID(), deliveryId = crypto.randomUUID(), linkId = crypto.randomUUID(), challengeId = crypto.randomUUID(), signatureId = crypto.randomUUID();
  const recipient = 'external-' + crypto.randomUUID() + '@example.invalid', bytes = JSON.stringify({sponsorEmail: recipient}), documentHash = hash(bytes);
  await tx`insert into auth_user(id,name,email) values (${actorId},'Fictieve clubondertekenaar',${actorId + '@example.invalid'})`;
  await tx`insert into cms_memberships(user_id,role_id) values (${actorId},'admin')`;
  await tx`insert into cms_sponsor_companies(id,data) values (${sponsorId},${tx.json({name: 'Fictieve schemacontrole', email: recipient})})`;
  await tx`insert into cms_sponsor_records(id,kind,sponsor_id,data,snapshot_bytes) values (${agreementId},'agreements',${sponsorId},${tx.json({id: agreementId, sponsorId, status: 'awaiting-signature', signatures: [], snapshot: JSON.parse(bytes), documentHash, version: 1})},${bytes})`;
  await tx`insert into cms_sponsor_documents(agreement_id,sponsor_id,snapshot_bytes,document_hash,document_version) values (${agreementId},${sponsorId},${bytes},${documentHash},1)`;
  await tx`insert into cms_sponsor_deliveries(id,sponsor_id,user_id,reference_id,kind,status) values (${deliveryId},${sponsorId},null,${agreementId},'document-agreement','accepted')`;
  await tx`insert into cms_sponsor_signing_links(id,agreement_id,sponsor_id,document_hash,document_version,recipient,user_id,source_kind,delivery_id,created_by,created_at,expires_at,token_hash) values (${linkId},${agreementId},${sponsorId},${documentHash},${options.documentVersion || 1},${recipient},null,'document-agreement',${deliveryId},${actorId},now()-${options.ageDays ?? 0}*interval '24 hours',now()+${7 - (options.ageDays ?? 0)}*interval '24 hours',${hash(linkId)})`;
  await tx`insert into cms_sponsor_signing_challenges(id,agreement_id,sponsor_id,user_id,signing_link_id,party,email,document_hash,code_hash,status,issued_at,consumed_at,mail_status,expires_at) values (${challengeId},${agreementId},${sponsorId},null,${linkId},'sponsor',${recipient},${documentHash},${hash(challengeId)},'consumed',now(),now(),'accepted',now()+interval '10 minutes')`;
  const proof = {id: signatureId, userId: 'sponsor-email-link:' + linkId, party: 'sponsor', email: recipient, documentHash, challengeId, verification: 'email-otp', consent: true, demo: false, name: 'Fictieve externe ondertekenaar', function: 'Directeur', at: new Date().toISOString(), verifiedAt: new Date().toISOString(), ipAddress: ''};
  const insert = (query: any = tx, changes: Record<string, unknown> = {}) => query`insert into cms_sponsor_signatures(id,agreement_id,user_id,signing_link_id,party,document_hash,challenge_id,proof) values (${signatureId},${agreementId},null,${linkId},'sponsor',${documentHash},${challengeId},${query.json({...proof, ...changes})})`;
  return {actorId, sponsorId, agreementId, deliveryId, linkId, challengeId, signatureId, recipient, documentHash, proof, insert};
}

test('email links enforce immutable binding, one link per delivery, and exclusive portal or external identities', async () => rollbackFixture(async tx => {
  const f = await fixture(tx);
  for (const change of [{recipient: 'other@example.invalid'}, {document_hash: '0'.repeat(64)}, {expires_at: new Date(Date.now() + 86400000).toISOString()}, {token_hash: '1'.repeat(64)}]) {
    await assert.rejects(tx.savepoint((query: any) => query`update cms_sponsor_signing_links set ${query(change)} where id=${f.linkId}`), /onveranderlijk/);
  }
  await assert.rejects(tx.savepoint((query: any) => query`delete from cms_sponsor_signing_links where id=${f.linkId}`), /bewaard/);
  await assert.rejects(tx.savepoint((query: any) => query`insert into cms_sponsor_signing_links select ${crypto.randomUUID()},agreement_id,sponsor_id,document_hash,document_version,recipient,user_id,source_kind,delivery_id,created_by,created_at,expires_at,revoked_at,consumed_at,${hash(crypto.randomUUID())} from cms_sponsor_signing_links where id=${f.linkId}`), (error: any) => error.code === '23505');
  for (const identity of [{user_id: f.actorId, signing_link_id: f.linkId}, {user_id: null, signing_link_id: null}, {user_id: null, signing_link_id: f.linkId, party: 'club'}]) {
    await assert.rejects(tx.savepoint((query: any) => query`update cms_sponsor_signing_challenges set ${query(identity)} where id=${f.challengeId}`), (error: any) => error.code === '23514');
  }
  await tx`update cms_sponsor_signing_challenges set status='revoked' where id=${f.challengeId}`;
  const createPending = (query: any) => query`insert into cms_sponsor_signing_challenges(id,agreement_id,sponsor_id,signing_link_id,party,email,document_hash,code_hash,expires_at) values (${crypto.randomUUID()},${f.agreementId},${f.sponsorId},${f.linkId},'sponsor',${f.recipient},${f.documentHash},${hash('pending')},now()+interval '10 minutes')`;
  await createPending(tx);
  await assert.rejects(tx.savepoint(createPending), (error: any) => error.code === '23505');
}));

test('external signature insertion rechecks recipient, delivery, expiry and consumed proof before accepting immutable evidence', async () => rollbackFixture(async tx => {
  const f = await fixture(tx);
  for (const change of [{email: 'other@example.invalid'}, {challengeId: crypto.randomUUID()}, {userId: f.actorId}, {consent: false}, {documentHash: '0'.repeat(64)}]) {
    await assert.rejects(tx.savepoint((query: any) => f.insert(query, change)));
  }
  const invalidations: ((query: any) => PromiseLike<unknown>)[] = [
    query => query`update cms_sponsor_signing_links set revoked_at=now() where id=${f.linkId}`,
    query => query`update cms_sponsor_signing_links set consumed_at=now() where id=${f.linkId}`,
    query => query`update cms_sponsor_deliveries set status='cancelled' where id=${f.deliveryId}`,
    query => query`update cms_sponsor_signing_challenges set email='other@example.invalid' where id=${f.challengeId}`,
    query => query`update cms_sponsor_signing_challenges set mail_status='failed' where id=${f.challengeId}`,
    query => query`update cms_sponsor_signing_challenges set expires_at=now()-interval '1 second' where id=${f.challengeId}`,
    query => query`update cms_sponsor_records set data=jsonb_set(data,'{status}',to_jsonb(${'cancelled'}::text)) where id=${f.agreementId}`,
    query => query`update cms_sponsor_companies set data=data||${query.json({deletedAt: '2026-11-27'})}::jsonb where id=${f.sponsorId}`,
  ];
  for (const invalidate of invalidations) {
    await assert.rejects(tx.savepoint(async (query: any) => {await invalidate(query); await f.insert(query);}));
  }
  for (const options of [{ageDays: 8}, {documentVersion: 2}]) {
    const invalid = await fixture(tx, options);
    await assert.rejects(tx.savepoint((query: any) => invalid.insert(query)), /niet meer geldig/);
  }
  await f.insert();
  const [saved] = await tx`select user_id,signing_link_id,proof from cms_sponsor_signatures where id=${f.signatureId}`;
  assert.equal(saved.user_id, null);
  assert.equal(saved.signing_link_id, f.linkId);
  assert.equal(saved.proof.userId, 'sponsor-email-link:' + f.linkId);
  await tx`update cms_sponsor_signing_links set consumed_at=now() where id=${f.linkId}`;
  await assert.rejects(tx.savepoint((query: any) => query`update cms_sponsor_signatures set proof='{}'::jsonb where id=${f.signatureId}`), /onveranderlijk/);
  await assert.rejects(tx.savepoint((query: any) => query`delete from cms_sponsor_signatures where id=${f.signatureId}`), /onveranderlijk/);
}));

test('database guard rejects the external signer email as club signer and preserves distinct portal-account signing', async () => rollbackFixture(async tx => {
  const f = await fixture(tx);
  await f.insert();
  await tx`update cms_sponsor_signing_links set consumed_at=now() where id=${f.linkId}`;
  const clubChallenge = crypto.randomUUID();
  await tx`insert into cms_sponsor_signing_challenges(id,agreement_id,sponsor_id,user_id,party,email,document_hash,code_hash,status,mail_status,expires_at) values (${clubChallenge},${f.agreementId},${f.sponsorId},${f.actorId},'club',${f.recipient},${f.documentHash},${hash(clubChallenge)},'consumed','accepted',now()+interval '10 minutes')`;
  const insertClub = (query: any) => query`insert into cms_sponsor_signatures(id,agreement_id,user_id,party,document_hash,challenge_id,proof) values (${crypto.randomUUID()},${f.agreementId},${f.actorId},'club',${f.documentHash},${clubChallenge},${query.json({userId: f.actorId, party: 'club', documentHash: f.documentHash, consent: true, verification: 'email-otp'})})`;
  await assert.rejects(tx.savepoint(insertClub), /verschillende identiteiten/);
  await tx`update cms_sponsor_signing_challenges set email=${f.actorId + '@example.invalid'} where id=${clubChallenge}`;
  await insertClub(tx);
  assert.equal((await tx`select party from cms_sponsor_signatures where agreement_id=${f.agreementId}`).length, 2);

  const portal = await fixture(tx), portalSponsorChallenge = crypto.randomUUID(), portalClubChallenge = crypto.randomUUID();
  await tx`insert into cms_sponsor_signing_challenges(id,agreement_id,sponsor_id,user_id,party,email,document_hash,code_hash,status,mail_status,expires_at) values (${portalSponsorChallenge},${portal.agreementId},${portal.sponsorId},${portal.actorId},'sponsor',${portal.recipient},${portal.documentHash},${hash(portalSponsorChallenge)},'consumed','accepted',now()+interval '10 minutes')`;
  await tx`insert into cms_sponsor_signatures(id,agreement_id,user_id,party,document_hash,challenge_id,proof) values (${crypto.randomUUID()},${portal.agreementId},${portal.actorId},'sponsor',${portal.documentHash},${portalSponsorChallenge},${tx.json({userId: portal.actorId, party: 'sponsor', documentHash: portal.documentHash, consent: true, verification: 'email-otp'})})`;
  await tx`insert into cms_sponsor_signing_challenges(id,agreement_id,sponsor_id,user_id,party,email,document_hash,code_hash,status,mail_status,expires_at) values (${portalClubChallenge},${portal.agreementId},${portal.sponsorId},${portal.actorId},'club',${portal.recipient},${portal.documentHash},${hash(portalClubChallenge)},'consumed','accepted',now()+interval '10 minutes')`;
  const insertPortalClub = (query: any, actorId = portal.actorId) => query`insert into cms_sponsor_signatures(id,agreement_id,user_id,party,document_hash,challenge_id,proof) values (${crypto.randomUUID()},${portal.agreementId},${actorId},'club',${portal.documentHash},${portalClubChallenge},${query.json({userId: actorId, party: 'club', documentHash: portal.documentHash, consent: true, verification: 'email-otp'})})`;
  await assert.rejects(tx.savepoint((query: any) => insertPortalClub(query)), /verschillende identiteiten/);
  await tx`update cms_sponsor_signing_challenges set user_id=${f.actorId} where id=${portalClubChallenge}`;
  await insertPortalClub(tx, f.actorId);
}));

test('migration extends only outstanding invitations to day 90 and keeps the original token and immutability guard', async () => {
  const url = new URL(process.env.MIGRATION_DATABASE_URL!);
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && ['/postgres', '/duindorp_test'].includes(url.pathname));
  const migration = await readFile(new URL('../../db/migrations/0038_sponsor_signing_90_days.sql', import.meta.url), 'utf8');
  const admin = postgres(url.href, databaseOptions(1));
  try {
    await rollbackFixture(async tx => {
      const expired = await fixture(tx, {ageDays: 12}), active = await fixture(tx, {ageDays: 2});
      const tooOld = await fixture(tx, {ageDays: 90}), wrongVersion = await fixture(tx, {documentVersion: 2});
      const revoked = await fixture(tx), used = await fixture(tx), signed = await fixture(tx);
      const cancelled = await fixture(tx), unsent = await fixture(tx), deleted = await fixture(tx);
      await tx`update cms_sponsor_signing_links set revoked_at=now() where id=${revoked.linkId}`;
      await tx`update cms_sponsor_signing_links set consumed_at=now() where id=${used.linkId}`;
      await signed.insert();
      await tx`update cms_sponsor_records set data=data||'{"status":"cancelled"}'::jsonb where id=${cancelled.agreementId}`;
      await tx`update cms_sponsor_deliveries set status='cancelled' where id=${unsent.deliveryId}`;
      await tx`update cms_sponsor_companies set data=data||'{"deletedAt":"2026-12-01"}'::jsonb where id=${deleted.sponsorId}`;
      await tx.unsafe(migration);
      await tx.unsafe(migration);
      const remaining = async (id: string) => {
        const [row] = await tx`select token_hash, extract(epoch from (expires_at-now()))::int as seconds from cms_sponsor_signing_links where id=${id}`;
        assert.equal(row.token_hash, hash(id));
        return row.seconds / 86400;
      };
      assert.equal(await remaining(expired.linkId), 78);
      assert.equal(await remaining(active.linkId), 88);
      assert.equal(await remaining(tooOld.linkId), -83);
      for (const skipped of [revoked, used, signed, cancelled, unsent, deleted, wrongVersion]) {
        assert.equal(await remaining(skipped.linkId), 7);
      }
      await assert.rejects(tx.savepoint((q: any) => q`update cms_sponsor_signing_links set expires_at=now() where id=${expired.linkId}`), /onveranderlijk/);
      await expired.insert();
      await assert.rejects(tx.savepoint((q: any) => tooOld.insert(q)), /niet meer geldig/);
    }, admin);
  } finally {await admin.end();}
});
