import {readVacancies} from '@/lib/server/vacancy-workspace';
import {errorResponse} from '@/lib/server/errors';
export const dynamic='force-dynamic';
export async function GET(request:Request){try{const url=new URL(request.url);return Response.json(await readVacancies(request,{page:Number(url.searchParams.get('page'))||1,pageSize:Number(url.searchParams.get('pageSize'))||100,query:url.searchParams.get('query')||undefined,status:url.searchParams.get('status')||undefined,vacancyId:url.searchParams.get('vacancyId')||undefined,assigneeId:url.searchParams.get('assigneeId')||undefined,pool:url.searchParams.get('pool')==='true',applicationId:url.searchParams.get('applicationId')||undefined}),{headers:{'Cache-Control':'private, no-store'}});}catch(error){return errorResponse(error);}}
