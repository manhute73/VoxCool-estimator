import { generateReport } from '../report/generate.js';
import { validateReport } from '../report/calculations.js';
import { historyEnabled, reportFile, claimEvent, finishEvent, reserve, failure, UUID } from '../history/store.js';

const limits = new Map();
const windowMs = 15 * 60_000;
function json(status,code) { return Response.json({code},{status,headers:{'Cache-Control':'no-store'}}); }
export async function POST(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||'')) return json(415,'invalid');
  const site=request.headers.get('sec-fetch-site');
  if (site && site!=='same-origin') return json(403,'invalid');
  const now=Date.now();
  for (const [key,entry] of limits) if(entry.until<=now) limits.delete(key);
  const ip=(request.headers.get('x-vercel-forwarded-for')||'unknown').slice(0,64);
  const entry=limits.get(ip)||{count:0,until:now+windowMs};
  if(entry.count>=10 || (limits.size>=1000&&!limits.has(ip))) return json(429,'rate_limited');
  entry.count++; limits.set(ip,entry);
  let payload;
  try {
    if (!request.body) return json(400,'invalid');
    const reader=request.body.getReader(), chunks=[];
    let bytes=0;
    while(true){
      const {value,done}=await reader.read(); if(done) break;
      bytes+=value.byteLength;
      if(bytes>32768){await reader.cancel();return json(413,'invalid');}
      chunks.push(value);
    }
    payload=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    validateReport(payload);
  } catch { return json(400,'invalid'); }
  try {
    let docx;
    if(historyEnabled()){
      if(!UUID.test(payload.requestId||''))return json(400,'invalid');
      await reserve(request,'download',20);
      const archived=await reportFile(payload,generateReport);
      docx=archived.bytes;
      const event=await claimEvent(archived.id,payload.requestId,'download');
      if(event.fresh||event.row.status==='pending')await finishEvent(event.row.id,'ready');
    }else docx=generateReport(payload);
    return new Response(docx,{headers:{
      'Content-Type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'Content-Disposition':'attachment; filename="VOX_Cool_Thuyet_minh_Du_toan_VI.docx"',
      'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'
    }});
  } catch(error) {
    if(historyEnabled())return failure(error);
    console.error('Word report generation failed', {name:error.name});
    return json(500,'report_failed');
  }
}
