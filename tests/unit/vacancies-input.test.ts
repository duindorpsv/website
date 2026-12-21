import {test} from 'node:test';
import assert from 'node:assert/strict';
import {vacancyCommandInput,publicVacancyApplicationInput,vacancyContentInput,vacancySettingsInput} from '../../lib/server/vacancy-command-input';
import {defaultVacancySettings} from '../../lib/cms/vacancies';
import {vacancyContentFixture,vacancyApplicationFixture} from '../helpers/vacancies-fixtures';
const envelope=(command:string,input:unknown)=>({operationId:crypto.randomUUID(),id:'fixture-record',expectedVersion:1,command,input});

test('vacancy input: public fields normalize contact, keep pool opt-in separate and reject privileged workspace fields',()=>{
 const raw=vacancyApplicationFixture({vacancyId:'fixture-vacancy',name:'  Robin Voorbeeld  ',email:'  ROBIN@EXAMPLE.INVALID  '}),parsed=publicVacancyApplicationInput.parse(raw);assert.equal(parsed.name,'Robin Voorbeeld');assert.equal(parsed.email,'robin@example.invalid');assert.equal(parsed.poolConsent,false);
 for(const field of ['actorId','assigneeId','status','personId','vacancySnapshot','retainedUntil','poolUntil','workspace','role'])assert.equal(publicVacancyApplicationInput.safeParse({...raw,[field]:'injected'}).success,false,field);
});
test('vacancy input: public retry key, privacy checkbox and bounded contact data are mandatory',()=>{
 const raw=vacancyApplicationFixture({vacancyId:'fixture-vacancy'});
 for(const patch of [{operationId:'not-a-uuid'},{operationId:''},{privacyAccepted:false},{name:'x'},{email:'invalid'},{phone:'x'.repeat(41)},{motivation:'x'.repeat(5001)},{availability:'x'.repeat(1501)},{website:'bot'},{vacancyVersion:0}])assert.equal(publicVacancyApplicationInput.safeParse({...raw,...patch}).success,false,JSON.stringify(patch).slice(0,100));
 assert.equal(publicVacancyApplicationInput.safeParse({...raw,phone:undefined}).success,true);assert.equal(publicVacancyApplicationInput.safeParse({...raw,kind:'interest',vacancyId:undefined}).success,true);
});
test('vacancy input: questions need a real question, applications need a chosen vacancy and neither requires a CV',()=>{
 const raw=vacancyApplicationFixture({vacancyId:'fixture-vacancy'});assert.equal(publicVacancyApplicationInput.safeParse({...raw,kind:'question',motivation:'  '}).success,false);assert.equal(publicVacancyApplicationInput.safeParse({...raw,vacancyId:undefined}).success,false);
 assert.equal(publicVacancyApplicationInput.safeParse({...raw,kind:'question',motivation:'Kan ik een keer komen kijken?'}).success,true);assert.equal(publicVacancyApplicationInput.safeParse({...raw,cv:'anything'}).success,false);
});
test('vacancy input: publication content bounds impossible dates, capacity and external image schemes',()=>{
 const raw=vacancyContentFixture();assert.equal(vacancyContentInput.safeParse(raw).success,true);
 for(const patch of [{closesAt:'2026-02-31'},{positions:0},{positions:101},{positions:1.5},{hoursMax:81},{slug:'../beheer'},{title:'x'.repeat(201)},{tasks:['x'.repeat(2001)]},{image:'javascript:alert(1)'},{image:'//example.invalid/image.jpg'}])assert.equal(vacancyContentInput.safeParse({...raw,...patch}).success,false,JSON.stringify(patch).slice(0,100));
});
test('vacancy input: ordinary patches cannot place a volunteer, invent pool permission or rewrite immutable source data',()=>{
 for(const patch of [{status:'started'},{poolConsent:true},{poolUntil:'2099-12-31'},{vacancySnapshot:{}},{sourceVacancySnapshot:{}},{personId:'fixture-person'},{appointmentConfirmed:true},{version:100},{nextActionAt:'2026-02-31'}])assert.equal(vacancyCommandInput.safeParse(envelope('update-application',{patch})).success,false,JSON.stringify(patch));
 assert.equal(vacancyCommandInput.safeParse(envelope('update-application',{patch:{poolConsent:false,status:'agreed',nextActionAt:'2026-12-08'}})).success,true);
});
test('vacancy input: every modifying command has a bounded optimistic version and an unforgeable actor context',()=>{
 const raw=envelope('add-note',{text:'Een fictieve interne notitie.'});assert.equal(vacancyCommandInput.safeParse(raw).success,true);
 for(const patch of [{expectedVersion:-1},{expectedVersion:1.5},{expectedVersion:undefined},{operationId:'old'},{actorId:'other-user'},{roleId:'admin'},{input:{text:'Notitie',actorId:'spoofed'}}])assert.equal(vacancyCommandInput.safeParse({...raw,...patch}).success,false,JSON.stringify(patch));
});
test('vacancy input: retention and pool periods remain explicitly unconfigured until a valid policy is saved',()=>{
 const settings=defaultVacancySettings();assert.equal(vacancySettingsInput.safeParse(settings).success,true);assert.equal(vacancySettingsInput.safeParse({...settings,replyDays:null}).success,true);assert.equal(vacancySettingsInput.safeParse({...settings,replyDays:3,retentionDays:90,poolDays:365}).success,true);
 for(const patch of [{replyDays:0},{retentionDays:0},{retentionDays:3651},{poolDays:-1},{poolDays:1.5},{notificationEmail:'invalid'},{unknown:'field'}])assert.equal(vacancySettingsInput.safeParse({...settings,...patch}).success,false,JSON.stringify(patch));
});
