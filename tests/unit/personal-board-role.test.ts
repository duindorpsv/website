import {test} from 'node:test';
import assert from 'node:assert/strict';
import {explicitPersonalBoardRoles,grantsWithPersonalBoardRole,isPersonalBoardRole,personalBoardRoles} from '../../lib/server/personal-board-role';
import {boardReadRight,explicitBoardRole} from '../../lib/server/board-access';
import {cmsPermissions,type Principal} from '../../lib/server/permissions';

const principal=(grants:Principal['grants'],teamScoped=false):Principal=>({id:'synthetic-personal-board-account',name:'Fictieve persoon',email:'personal-board@example.invalid',roleId:'admin',teamScoped,teams:[],departments:[],grants,mfa:false});

test('a personal board role supplements administrator authority with one explicit workflow identity',()=>{
 const shared=[{module:'*',action:'*'}];
 assert.equal(explicitBoardRole(principal(shared)),null,'Wildcard administration is configuration authority, not a workflow identity');
 for(const role of personalBoardRoles){
  const grants=grantsWithPersonalBoardRole(shared,role,false),p=principal(grants);
  assert.equal(isPersonalBoardRole(role),true);assert.equal(p.roleId,'admin');assert.equal(explicitBoardRole(p),role);assert.equal(boardReadRight(p),true);assert.ok(cmsPermissions(p).includes('board'));
  assert.deepEqual(grants,[{module:'*',action:'*'},{module:'board',action:'read'},{module:'board',action:role}]);
 }
 assert.deepEqual(shared,[{module:'*',action:'*'}],'Account authority never mutates the shared role grants');
});

test('only stored exact role values on clubwide accounts can add personal board grants',()=>{
 const original=[{module:'news',action:'read'}];
 for(const value of [undefined,null,'','admin','Chair','chair ','*',true,1,{role:'chair'},['chair']]){
  assert.equal(isPersonalBoardRole(value),false);assert.deepEqual(grantsWithPersonalBoardRole(original,value,false),original);
 }
 for(const role of personalBoardRoles){
  const scoped=grantsWithPersonalBoardRole(original,role,true);
  assert.deepEqual(scoped,original);assert.equal(boardReadRight(principal(scoped,true)),false);assert.ok(!cmsPermissions(principal(scoped,true)).includes('board'));
 }
 const result=grantsWithPersonalBoardRole(original,'member',false);result[0].action='update';
 assert.deepEqual(original,[{module:'news',action:'read'}],'Derived grants do not share mutable objects with role grants');
});

test('matching legacy grants compose once and conflicting explicit roles remain visible to the fail-closed resolver',()=>{
 const legacy=[{module:'news',action:'read'},{module:'board',action:'read'},{module:'board',action:'chair'}];
 assert.deepEqual(grantsWithPersonalBoardRole(legacy,'chair',false),legacy);
 assert.deepEqual(explicitPersonalBoardRoles([...legacy,{module:'board',action:'chair'},{module:'news',action:'secretary'}]),['chair']);
 const conflicting=grantsWithPersonalBoardRole(legacy,'secretary',false);
 assert.deepEqual(explicitPersonalBoardRoles(conflicting),['chair','secretary']);assert.equal(explicitBoardRole(principal(conflicting)),null);
 assert.deepEqual(explicitPersonalBoardRoles([{module:'*',action:'*'},{module:'board',action:'read'},{module:'news',action:'chair'}]),[]);
 assert.equal(explicitBoardRole(principal(grantsWithPersonalBoardRole(legacy,null,false))),'chair','Removing a personal assignment preserves explicit legacy role authority');
});
