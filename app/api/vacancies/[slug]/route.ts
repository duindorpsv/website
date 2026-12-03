import {publicVacancies} from '@/lib/server/vacancy-store';
import {errorResponse,CmsError} from '@/lib/server/errors';
export const dynamic='force-dynamic';
export async function GET(_request:Request,{params}:{params:Promise<{slug:string}>}){try{const {slug}=await params;const source=await publicVacancies();const vacancy=source.vacancies.find(v=>v.slug===slug);if(!vacancy)throw new CmsError('missing','Deze vacature is niet beschikbaar.',404);return Response.json({vacancy,privacy:source.privacy},{headers:{'Cache-Control':'no-store'}});}catch(error){return errorResponse(error);}}
