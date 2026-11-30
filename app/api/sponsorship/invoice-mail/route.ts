import {readInvoiceMail,requestInvoiceMail} from '@/lib/server/invoice-mail';
import {bodyJson,errorResponse} from '@/lib/server/errors';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET(request:Request){try{return Response.json(await readInvoiceMail(request),{headers:{'Cache-Control':'private, no-store'}});}catch(error){return errorResponse(error);}}
export async function POST(request:Request){try{return Response.json(await requestInvoiceMail(request,await bodyJson(request,4096)),{headers:{'Cache-Control':'private, no-store'}});}catch(error){return errorResponse(error);}}
