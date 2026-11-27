import {z} from 'zod';
import {bodyJson,CmsError,errorResponse} from '@/lib/server/errors';
import {verifyOrigin} from '@/lib/server/permissions';
import {env} from '@/lib/server/env';
import {requestSponsorLinkCode,signSponsorViaLink,sponsorSigningContext,sponsorSigningCookie,sponsorSigningCookiePath,sponsorSigningPdf,sponsorSigningToken} from '@/lib/server/sponsor-signing-links';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow'};
export async function GET(request:Request){
 try{const token=sponsorSigningToken(request);if(new URL(request.url).searchParams.get('pdf')==='1')return await sponsorSigningPdf(token);return Response.json(await sponsorSigningContext(token),{headers});}catch(error){return errorResponse(error);}
}
export async function POST(request:Request){
 try{
  verifyOrigin(request);const input=z.object({action:z.enum(['context','code','sign']),token:z.string().max(150).optional(),proof:z.unknown().optional()}).strict().parse(await bodyJson(request,3000));
  if(input.action==='context'){
   const token=input.token||'',context=await sponsorSigningContext(token);
   // This cookie only authorizes this document API. It never authenticates a portal account.
   const cookie=sponsorSigningCookie+'='+token+'; Path='+sponsorSigningCookiePath+'; Max-Age=1800; HttpOnly; SameSite=Strict'+(env().APP_ENV==='production'?'; Secure':'');
   return Response.json(context,{headers:{...headers,'Set-Cookie':cookie}});
  }
  const token=sponsorSigningToken(request);
  if(input.action==='code')return Response.json(await requestSponsorLinkCode(token),{headers});
  if(input.action==='sign')return Response.json(await signSponsorViaLink(request,token,input.proof),{headers});
  throw new CmsError('missing','Deze handeling is niet beschikbaar.',404);
 }catch(error){return errorResponse(error);}
}
