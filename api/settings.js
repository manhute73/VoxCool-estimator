import { authorize } from '../history/admin-session.js';
import { sb, readJson, json, failure } from '../history/store.js';

// Only settings already published to customer clients are exposed.
// The legacy client_theme row remains archived; never apply it to the new layout.
const ids=['fixed_config','client_translations','client_theme_dark_industrial_v1'];
export async function GET(request) {
  try {
    const params=new URL(request.url).searchParams, id=params.get('id');
    if([...params.keys()].some(k=>k!=='id')||params.getAll('id').length>1||(id!==null&&!ids.includes(id)))return json(400,'invalid');
    const q=new URLSearchParams({select:'id,data,updated_at',id:id?'eq.'+id:'in.('+ids.join(',')+')',order:'id.asc'});
    const rows=await sb('/rest/v1/voxcool_settings?'+q,{allowDisabled:true});
    if(!Array.isArray(rows))return json(503,'settings_unavailable');
    return Response.json(rows.filter(row=>ids.includes(row.id)&&(!id||row.id===id)),{headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
  }catch(error){return failure(error);}
}
export async function POST(request) {
  try {
    authorize(request);
    const body=await readJson(request,1024*1024);
    if(!body||!ids.includes(body.id)||!body.data||typeof body.data!=='object'||Array.isArray(body.data))return json(400,'invalid');
    const row={id:body.id,data:body.data,updated_at:new Date().toISOString()};
    await sb('/rest/v1/voxcool_settings?on_conflict=id',{method:'POST',body:row,headers:{Prefer:'resolution=merge-duplicates,return=minimal'},allowDisabled:true});
    return json(200,'saved',{updatedAt:row.updated_at});
  }catch(error){return failure(error);}
}
