import {listPagination} from '@/lib/server/pagination';
import {sqlClient} from '@/db';
import {principal,authorize,verifyOrigin} from '@/lib/server/permissions';
import {invite} from '@/lib/server/accounts';
import {bodyJson,errorResponse} from '@/lib/server/errors';
export async function GET(request:Request){try{
 const p=await principal(request.headers);authorize(p,'users','read');
 const {limit,offset}=listPagination(new URL(request.url));
 const rows=await sqlClient()`select u.id,u.name,u.email,u.two_factor_enabled,m.role_id,m.board_role,m.active,m.version,a.person_id,
 coalesce(r.module='people' and r.deleted_at is null and coalesce(dp.data->>'status','active')!='archived',false) as person_active,
 coalesce((select jsonb_agg(t.team_id) from cms_user_teams t where t.user_id=u.id),'[]') as team_ids,
 coalesce((select jsonb_agg(jsonb_build_object('id',d.department_id,'kind',d.kind)) from cms_user_departments d where d.user_id=u.id),'[]') as department_scopes
 from auth_user u join cms_memberships m on m.user_id=u.id left join cms_person_accounts a on a.user_id=u.id
 left join cms_records r on r.id=a.person_id left join cms_directory_profiles dp on dp.person_id=r.id
 order by u.name,u.id limit ${limit} offset ${offset}`;
 const [count]=await sqlClient()`select count(*)::int as total from auth_user u join cms_memberships m on m.user_id=u.id`;
 return Response.json({items:rows,total:count.total,limit,offset,capabilities:{managePersonalBoardRoles:p.roleId==='admin'&&!p.teamScoped}});
}catch(e){return errorResponse(e);}}
export async function POST(request:Request){try{verifyOrigin(request);return Response.json(await invite(await principal(request.headers),await bodyJson(request)));}catch(e){return errorResponse(e);}}
