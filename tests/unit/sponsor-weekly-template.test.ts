import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defaultSponsorWeeklyActionReminderTemplate,normalizeSponsorWeeklyReminderTemplate,renderSponsorWeeklyReminder,sponsorWeeklyActionReminderTemplateSchema,type SponsorWeeklyReminderInput} from '../../lib/cms/sponsor-weekly-template';
import {sponsorshipEntitySchemas} from '../../lib/cms/sponsorship-schema';

const input:SponsorWeeklyReminderInput={recipientName:'Danny',weekStart:'2026-12-07',baseUrl:'https://duindorpsv.nl',actions:[{sponsorName:'Bakkerij de Duinen',title:'Bevestigd sponsorbord ophangen',dueDate:'2026-12-10'},{sponsorName:'Sportzaak Strand',title:'Afgesproken websitevermelding plaatsen',dueDate:''}]};

test('default weekly mail lists each confirmed action in HTML and plain text with its sponsor and due date',()=>{
 const mail=renderSponsorWeeklyReminder(input);
 assert.match(mail.subject,/7 december 2026/);assert.match(mail.text,/Beste Danny,/);assert.match(mail.text,/Er staan 2 bevestigde sponsorafspraken/);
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
