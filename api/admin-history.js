import { adminFile, historyEnabled, json, failure, sb, readJson, HistoryError, DOCX } from '../history/store.js';
import { login, authorize } from '../history/admin-session.js';
export async function POST(request) {
  try {
    const body=await readJson(request,4096);
    if(body?.action!=='login'||typeof body.password!=='string'||!body.password.length||body.password.length>256)return json(400,'invalid');
    return json(200,'authenticated',await login(request,body.password));
  }catch(error){return failure(error);}
}
export async function GET(request) {
  try{
    authorize(request);
    if(!historyEnabled())return json(503,'history_disabled');
    const url=new URL(request.url), id=url.searchParams.get('file');
    if(id) {
      const bytes=await adminFile(id);
      return new Response(bytes,{headers:{'Content-Type':DOCX,'Content-Disposition':'attachment; filename="VOX_Cool_'+id+'.docx"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
    }
    const page=Number(url.searchParams.get('page')||0);
    if(!Number.isInteger(page)||page<0||page>10000)return json(400,'invalid');
    const params=new URLSearchParams({select:'id,created_at,version,snapshot,estimator_reports(id,created_at,contact,file_path,estimator_report_events(kind,status,created_at))',order:'created_at.desc,id.desc',limit:'26',offset:String(page*25)});
    const search=(url.searchParams.get('search')||'').trim();
    const date=k=>{const value=url.searchParams.get(k);if(!value)return null;
      if(!/^\d{4}-\d{2}-\d{2}$/.test(value))throw new HistoryError(400,'invalid');
      const d=new Date(value+'T00:00:00+07:00');if(!Number.isFinite(d.getTime()))throw new HistoryError(400,'invalid');
      if(k==='to')d.setTime(d.getTime()+86400000);return d.toISOString();};
    if(search.length>100)return json(400,'invalid');
    const rows=await sb('/rest/v1/rpc/estimator_history_search?'+params,{method:'POST',body:{p_search:search,p_from:date('from'),p_to:date('to')}});
    return json(200,'ok',{rows:rows.slice(0,25),hasMore:rows.length>25});
  }catch(error){return failure(error);}
}
