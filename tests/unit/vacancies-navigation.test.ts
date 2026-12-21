import {test} from 'node:test';
import assert from 'node:assert/strict';
import {defaultClubNavigation,migrateClubNavigation,migrateVacanciesNavigation} from '../../lib/clubmuur-navigation';
import {clubPathFromSegments,isClubContentPath,clubPageGroup} from '../../lib/clubmuur-page-routes';
import {createCmsSeed} from '../../lib/cms/seed';

test('vacancies routing resolves the list and slug detail while keeping the dynamic module out of seeded CMS content',()=>{
 for(const path of ['club/vacatures','club/vacatures/fictieve-secretaris']){assert.equal(clubPathFromSegments(path.split('/')),path);assert.equal(isClubContentPath(path),true);assert.equal(clubPageGroup(path),'club');}
 assert.equal(isClubContentPath('club/vacatures/functie/extra'),false);assert.equal(clubPathFromSegments(['club','vacatures','%2e%2e']),null);assert.equal(createCmsSeed().pages.some(page=>page.slug==='club/vacatures'),false);
 assert.equal(defaultClubNavigation.flatMap(group=>group.children||[]).filter(link=>link.href==='/clubmuur/club/vacatures').length,1);
});
test('vacancies menu upgrade replaces only the former default volunteer destination and keeps custom text or targets',()=>{
 const old=[{id:'club',label:'Onze club',href:'/clubmuur/club',children:[{id:'club-vrijwilligers',label:'Vrijwilligers',href:'/clubmuur/club/vrijwilligers'}]}],before=structuredClone(old),migrated=migrateClubNavigation(old) as typeof old;
 assert.equal(migrated[0].children[0].href,'/clubmuur/club/vacatures');assert.equal(migrated[0].children[0].label,'Vacatures & vrijwilligers');assert.deepEqual(old,before);assert.deepEqual(migrateClubNavigation(migrated),migrated);
 for(const custom of [{id:'club-vrijwilligers',label:'Onze vrijwillige helden',href:'/clubmuur/club/vrijwilligers'},{id:'club-vrijwilligers',label:'Vrijwilligers',href:'/clubmuur/club/contact'},{id:'eigen-keuze',label:'Vrijwilligers',href:'/clubmuur/club/vrijwilligers'}]){const value=[{...old[0],children:[custom]}];assert.deepEqual(migrateClubNavigation(value),value);}
});
test('vacancies migration preserves an explicitly added existing vacancy link and never duplicates default navigation',()=>{
 assert.deepEqual(migrateClubNavigation(defaultClubNavigation),defaultClubNavigation);
 const saved=[{id:'club',label:'Onze club',href:'/clubmuur/club',children:[{id:'club-vrijwilligers',label:'Vrijwilligers',href:'/clubmuur/club/vrijwilligers'},{id:'eigen-vacatures',label:'Help onze club',href:'/clubmuur/club/vacatures'}]}];assert.deepEqual(migrateClubNavigation(saved),saved);
});

test('vacancies runtime menu migration respects explicit removal, disabled links and custom destinations',()=>{
 const base={id:'club',label:'Onze club',href:'/clubmuur/club'},legacy={id:'club-vrijwilligers',label:'Vrijwilligers',href:'/clubmuur/club/vrijwilligers'};
 const migrated=migrateVacanciesNavigation([{...base,children:[legacy]}]) as {children:{id:string;label:string;href:string}[]}[];assert.equal(migrated[0].children[0].id,legacy.id);assert.equal(migrated[0].children[0].href,'/clubmuur/club/vacatures');
 for(const value of [[{...base,children:[]}],[{...base,children:[{...legacy,label:'Onze eigen vrijwilligers'}]}],[{...base,children:[legacy,{id:'disabled-vacancies',label:'Bewust verborgen',href:'/clubmuur/club/vacatures',enabled:false}]}]])assert.deepEqual(migrateVacanciesNavigation(value),value);
 assert.deepEqual(migrateVacanciesNavigation(migrated),migrated);assert.deepEqual(migrateVacanciesNavigation(defaultClubNavigation),defaultClubNavigation);
});
