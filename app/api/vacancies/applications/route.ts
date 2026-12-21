import {submitPublicVacancyApplication} from '@/lib/server/vacancy-public';
import {bodyJson,errorResponse} from '@/lib/server/errors';
export const dynamic='force-dynamic';
export async function POST(request:Request){try{return Response.json(await submitPublicVacancyApplication(request,await bodyJson(request,15000)),{status:201,headers:{'Cache-Control':'no-store'}});}catch(error){return errorResponse(error);}}
