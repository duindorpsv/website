import {commandWebhookSettings,readWebhookSettings} from '@/lib/server/webhook-settings';
import {bodyJson,errorResponse} from '@/lib/server/errors';
import {verifyOrigin} from '@/lib/server/permissions';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store'};
export async function GET(request:Request){try{return Response.json(await readWebhookSettings(request),{headers});}catch(error){return errorResponse(error);}}
export async function POST(request:Request){try{verifyOrigin(request);return Response.json(await commandWebhookSettings(request,await bodyJson(request,4000)),{headers});}catch(error){return errorResponse(error);}}
