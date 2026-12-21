import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defaultSponsorWeeklyActionReminderTemplate,normalizeSponsorWeeklyReminderTemplate,renderSponsorWeeklyReminder,sponsorWeeklyActionReminderTemplateSchema,type SponsorWeeklyReminderInput} from '../../lib/cms/sponsor-weekly-template';
import {sponsorshipEntitySchemas} from '../../lib/cms/sponsorship-schema';

const input:SponsorWeeklyReminderInput={recipientName:'Danny',weekStart:'2026-12-07',baseUrl:'https://duindorpsv.nl',actions:[{sponsorName:'Bakkerij de Duinen',title:'Bevestigd sponsorbord ophangen',dueDate:'2026-12-10'},{sponsorName:'Sportzaak Strand',title:'Afgesproken websitevermelding plaatsen',dueDate:''}]};

test('default weekly mail lists each paid action in HTML and plain text with its sponsor and due date',()=>{
 const mail=renderSponsorWeeklyReminder(input);
 assert.match(mail.subject,/7 december 2026/);assert.match(mail.text,/Beste Danny,/);assert.match(mail.text,/Te doen · betaald \(2\)/);
 assert.deepEqual(mail.text.split('\n').filter(line=>line.startsWith('• ')),['• Bakkerij de Duinen: Bevestigd sponsorbord ophangen (actiedatum: 10 december 2026)','• Sportzaak Strand: Afgesproken websitevermelding plaatsen']);
 assert.equal((mail.html.match(/<li\b/g)||[]).length,2);assert.equal((mail.html.match(/<ul\b/g)||[]).length,1);
 assert.match(mail.html,/<a href="https:\/\/duindorpsv\.nl\/beheer#sponsoring"/);assert.match(mail.text,/https:\/\/duindorpsv\.nl\/beheer#sponsoring/);
 assert.doesNotMatch(mail.subject+mail.text+mail.html,/\{\{(?:naam|aantal|week)\}\}/);
});

test('template edits keep the fixed action list and backoffice link even when all editable prose is empty',()=>{
 const mail=renderSponsorWeeklyReminder(input,{subject:'Acties voor {{naam}} ({{aantal}}) – {{week}}',intro:'',closing:''});
 assert.equal(mail.subject,'Acties voor Danny (2) – 7 december 2026');
 assert.equal((mail.html.match(/<li\b/g)||[]).length,2);assert.match(mail.text,/Beste Danny,/);assert.match(mail.text,/Bekijk en werk je acties bij:/);
});

test('recipient, sponsor, action and edited prose remain escaped text without injecting markup or extra bullets',()=>{
 const mail=renderSponsorWeeklyReminder({...input,recipientName:'<img src=x onerror=alert(1)>\r\nBcc: other@example.test',actions:[{sponsorName:'A & B <script>alert(1)</script>',title:'Doe "dit"\n• Vervalste actie',dueDate:'2026-02-30'}]}, {subject:'Voor {{naam}}',intro:'Hoi {{naam}}\n\n<strong>{{aantal}}</strong> acties voor {{week}}.',closing:'Groeten\n<a href="javascript:alert(1)">Test</a>'});
 assert.doesNotMatch(mail.subject,/[\r\n]/);assert.doesNotMatch(mail.html,/<(?:img|script|strong)\b|href="javascript:/i);
 assert.match(mail.html,/&lt;img src=x onerror=alert\(1\)&gt;/);assert.match(mail.html,/A &amp; B &lt;script&gt;/);assert.match(mail.html,/&lt;strong&gt;1&lt;\/strong&gt;/);
 assert.match(mail.html,/Groeten<br>&lt;a/);assert.equal((mail.html.match(/<li\b/g)||[]).length,1);assert.equal(mail.text.split('\n').filter(line=>line.startsWith('• ')).length,1);assert.doesNotMatch(mail.text,/Invalid Date|actiedatum:/);
});

test('placeholder replacement is single-pass and subjects stay within the final header limit',()=>{
 const mail=renderSponsorWeeklyReminder({...input,recipientName:'{{week}} '+ 'x'.repeat(250)},{subject:'{{ naam }} {{aantal}} {{week}}',intro:'Naam: {{naam}}',closing:'Week: {{week}}'});
 assert.equal(mail.subject.length,200);assert.ok(mail.subject.startsWith('{{week}} '));assert.match(mail.text,/Naam: \{\{week\}\}/);assert.match(mail.text,/Week: 7 december 2026/);
});

test('template validation rejects header injection and oversized prose while legacy settings retain the default template',()=>{
 for(const subject of ['', ' ', '\nActies', 'Acties\r\nBcc: attacker@example.test', 'Acties\n', 'x'.repeat(201)])assert.equal(sponsorWeeklyActionReminderTemplateSchema.safeParse({...defaultSponsorWeeklyActionReminderTemplate,subject}).success,false);
 for(const key of ['intro','closing'] as const)assert.equal(sponsorWeeklyActionReminderTemplateSchema.safeParse({...defaultSponsorWeeklyActionReminderTemplate,[key]:'x'.repeat(4001)}).success,false);
 assert.deepEqual(normalizeSponsorWeeklyReminderTemplate(),defaultSponsorWeeklyActionReminderTemplate);
 assert.deepEqual(normalizeSponsorWeeklyReminderTemplate({subject:' Acties ',intro:' Eerste regel\r\nTweede regel ',closing:' Dankjewel '}),{subject:'Acties',intro:'Eerste regel\nTweede regel',closing:'Dankjewel'});
 const legacy={committeeEmail:'sponsoring@duindorpsv.nl',defaultTerms:'',defaultPaymentTerms:'',vatNote:'',mollieEnabled:false,reminderDays:[14,7,1]};
 assert.deepEqual(sponsorshipEntitySchemas.settings.parse(legacy),legacy);
 assert.equal(sponsorshipEntitySchemas.settings.safeParse({...legacy,weeklyActionReminderTemplate:{subject:'Acties',intro:'x'.repeat(4001),closing:''}}).success,false);
});

test('mail uses only the fixed backoffice destination and rejects unsafe URL schemes or credentials',()=>{
 const mail=renderSponsorWeeklyReminder({...input,baseUrl:'https://duindorpsv.nl/ondertekenen?token=secret#code=private'});
 assert.doesNotMatch(mail.text+mail.html,/token=|code=|secret|private|ondertekenen/);
 for(const baseUrl of ['javascript:alert(1)','data:text/html,test','https://user:password@duindorpsv.nl'])assert.throws(()=>renderSponsorWeeklyReminder({...input,baseUrl}));
 assert.throws(()=>renderSponsorWeeklyReminder({...input,actions:[]}),/minimaal één/);assert.throws(()=>renderSponsorWeeklyReminder({...input,weekStart:'2026-02-30'}),/begindatum/);
});

const pendingProposals:NonNullable<SponsorWeeklyReminderInput['pendingProposals']>=[{sponsorName:'Sportzaak Horizon',title:'Sponsorvoorstel 2027',dueDate:'2027-01-01',status:'sent'},{sponsorName:'Bouwbedrijf West',title:'Overeenkomst 2027',dueDate:'2027-01-02',status:'awaiting-club-signature'}];
const pendingPayments:NonNullable<SponsorWeeklyReminderInput['pendingPayments']>=[{sponsorName:'Garage Noord',number:'DSV-S-2026-003',title:'Sponsorbord 2027',dueDate:'2026-12-21',status:'open',amountCents:137500},{sponsorName:'Slagerij Zuid',number:'',title:'Nog te factureren',dueDate:'2027-01-01',status:'unbilled'}];

test('overview keeps paid actions first, then proposal and payment tables with equivalent plain text details',()=>{
 const mail=renderSponsorWeeklyReminder({...input,pendingProposals,pendingPayments});
 for(const body of [mail.html,mail.text]){
  assert.ok(body.indexOf('Te doen · betaald')<body.indexOf('Afwachtende conceptvoorstellen'));
  assert.ok(body.indexOf('Afwachtende conceptvoorstellen')<body.indexOf('Afwachtende betalingen'));
  for(const detail of ['Sportzaak Horizon','Sponsorvoorstel 2027','Reactie sponsor afwachten','Bouwbedrijf West','Ondertekening club afwachten','Garage Noord','DSV-S-2026-003','Sponsorbord 2027','21 december 2026','1.375,00','Slagerij Zuid','Nog te factureren'])assert.ok(body.includes(detail),detail);
  assert.doesNotMatch(body,/undefined|NaN|Invalid Date/);
 }
 assert.equal((mail.html.match(/<h2\b/g)||[]).length,3);assert.equal((mail.html.match(/<table\b/g)||[]).length,2);
 assert.match(mail.html,/<table aria-label="Afwachtende conceptvoorstellen"/);assert.match(mail.html,/<table aria-label="Afwachtende betalingen"/);
 assert.match(mail.html,/Startdatum: 1 januari 2027/);assert.match(mail.html,/Vervaldatum: 21 december 2026/);
 assert.match(mail.text,/startdatum: 1 januari 2027/);assert.match(mail.text,/vervaldatum: 21 december 2026/);
 assert.equal((mail.html.match(/<li\b/g)||[]).length,input.actions.length);
});

test('pending-only weekly overviews remain deliverable, while completely empty overviews are rejected',()=>{
 for(const pending of [{pendingProposals},{pendingPayments}]){
  const mail=renderSponsorWeeklyReminder({...input,actions:[],...pending});
  assert.match(mail.html,/Geen openstaande acties uit betaalde sponsorafspraken/);assert.equal((mail.html.match(/<li\b/g)||[]).length,0);
  assert.match(mail.text,/Te doen · betaald \(0\)/);assert.match(mail.text,/Bekijk en werk je acties bij:/);
  assert.ok(!mail.text.includes('Er staan 0 bevestigde sponsorafspraken'));
 }
 assert.throws(()=>renderSponsorWeeklyReminder({...input,actions:[],pendingProposals:[],pendingPayments:[]}),/minimaal één/);
});

test('pending table data is escaped and multiline values cannot inject rows or markup',()=>{
 const mail=renderSponsorWeeklyReminder({...input,pendingProposals:[{sponsorName:'<img src=x onerror=alert(1)>',title:'<script>alert(1)</script>\nInjected row',dueDate:'not-a-date',status:'accepted'}],pendingPayments:[{sponsorName:'A & B',title:'<a href="javascript:alert(1)">Factuur</a>\nInjected row',number:'" onmouseover="alert(1)',dueDate:'2026-02-30',status:'open',amountCents:0}]});
 assert.doesNotMatch(mail.html,/<(?:img|script)\b|href="javascript:/i);assert.match(mail.html,/&lt;img src=x onerror=alert\(1\)&gt;/);
 assert.match(mail.html,/A &amp; B/);assert.match(mail.html,/&quot; onmouseover=&quot;alert\(1\)/);assert.match(mail.html,/&lt;script&gt;alert\(1\)&lt;\/script&gt; Injected row/);
 assert.match(mail.text,/<script>alert\(1\)<\/script> Injected row/);assert.doesNotMatch(mail.text+mail.html,/Invalid Date/);
 assert.equal((mail.html.match(/<tbody><tr>/g)||[]).length,2);assert.equal((mail.html.match(/<tr>/g)||[]).length,4);
});

test('legacy action-only input and editable template placeholders keep working with the fixed overview sections',()=>{
 const template={subject:'Mijn acties {{aantal}} voor {{naam}}',intro:'Persoonlijke inleiding voor {{week}}.',closing:'Eigen afsluiting.'};
 const mail=renderSponsorWeeklyReminder(input,template);
 assert.equal(mail.subject,'Mijn acties 2 voor Danny');assert.match(mail.text,/Persoonlijke inleiding voor 7 december 2026/);assert.match(mail.text,/Eigen afsluiting/);
 assert.match(mail.text,/Geen afwachtende conceptvoorstellen/);assert.match(mail.text,/Geen afwachtende betalingen/);
 assert.equal((mail.html.match(/<h2\b/g)||[]).length,3);
});
