import {publicVacancies} from '@/lib/server/vacancy-store';
import {errorResponse} from '@/lib/server/errors';
export const dynamic='force-dynamic';
export async function GET(){try{return Response.json(await publicVacancies(),{headers:{'Cache-Control':'no-store'}});}catch(error){return errorResponse(error);}}
