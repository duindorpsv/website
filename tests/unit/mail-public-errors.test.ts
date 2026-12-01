import assert from 'node:assert/strict';
import {beforeEach,afterEach,test} from 'node:test';
import {sendMail,MailProviderError} from '../../lib/server/mail';
import {errorResponse} from '../../lib/server/errors';

const settings={TEST_MAIL_API_URL:'',APP_ENV:'test',APP_BASE_URL:'http://localhost:3000',DATABASE_URL:'postgres://synthetic@localhost/unused',DATABASE_CA_CERT_B64:'synthetic-ca',SUPABASE_URL:'https://abcdefghijklmnopqrst.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_synthetic',SUPABASE_SECRET_KEY:'sb_secret_synthetic',MEDIA_DRIVER:'filesystem',RESEND_API_KEY:'synthetic-private-mail-key',MAIL_FROM:'club@example.org',TEST_MAIL_TO:'mail-test@example.org'};
const message={to:['reader@example.org'],subject:'Lokale statuscontrole',text:'Fictieve controle.',messageId:'public-mail-error-test'};
const originalFetch=globalThis.fetch;let previous:Record<string,string|undefined>;
beforeEach(()=>{previous=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]));Object.assign(process.env,settings);});
afterEach(()=>{globalThis.fetch=originalFetch;for(const [key,value] of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}});
async function publicFailure(expectedCode:string){
 let failure:unknown;try{await sendMail(message);}catch(error){failure=error;}
 assert.ok(failure);const response=errorResponse(failure),body=await response.json();assert.equal(response.status,503);assert.equal(body.code,expectedCode);
 assert.doesNotMatch(JSON.stringify(body),/resend|synthetic-private-mail-key|private-provider-response/i);
 return failure;
}
test('a missing mail configuration produces a provider-neutral public error without any network request',async()=>{
 process.env.RESEND_API_KEY='';let requests=0;globalThis.fetch=async()=>{requests++;throw Error('Network access forbidden');};await publicFailure('mail-unconfigured');assert.equal(requests,0);
});
test('a rejected provider response keeps its retry policy without exposing its provider or body',async()=>{
 globalThis.fetch=async()=>new Response('Resend private-provider-response',{status:400});const failure=await publicFailure('mail-rejected');assert.ok(failure instanceof MailProviderError);assert.equal(failure.retryable,false);assert.equal(failure.uncertain,false);
});
test('network failures remain retryable and uncertain while public messages contain no provider details',async()=>{
 globalThis.fetch=async()=>{throw Error('Resend private-provider-response '+settings.RESEND_API_KEY);};const failure=await publicFailure('mail-unavailable');assert.ok(failure instanceof MailProviderError);assert.equal(failure.retryable,true);assert.equal(failure.uncertain,true);
});
