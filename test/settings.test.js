import test from 'node:test';
import assert from 'node:assert/strict';
import {scryptSync} from 'node:crypto';
import {GET,POST} from '../api/settings.js';
import {login} from '../history/admin-session.js';

const url='https://example.test/api/settings';
const password='example-only';
const salt='0123456789abcdef0123456789abcdef';
const initial=[{id:'fixed_config',data:{pPeak:5000},updated_at:'2026-12-21T00:00:00Z'},{id:'client_translations',data:{vi:'Tiếng Việt'}},{id:'client_theme',data:{legacy:true}},{id:'client_theme_dark_industrial_v1',data:{color:'#555'}}];
function setup(t){
  const env={HISTORY_ENABLED:'false',HISTORY_SUPABASE_URL:'https://test.supabase.co',HISTORY_SUPABASE_SECRET_KEY:'sb_secret_test',ADMIN_PASSWORD_HASH:'scrypt:'+salt+':'+scryptSync(password,Buffer.from(salt,'hex'),32).toString('hex'),ADMIN_SESSION_SECRET:'ab'.repeat(32)};
  const prev=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);
  t.after(()=>{for(const [k,v] of Object.entries(prev))v===undefined?delete process.env[k]:process.env[k]=v;});
  const calls=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    const u=new URL(url);assert.equal(u.host,'test.supabase.co');assert.equal(options.headers.apikey,'sb_secret_test');assert.equal(options.headers.Authorization,undefined);
    if(u.pathname.endsWith('/rpc/estimator_history_reserve'))return Response.json(true);
    assert.equal(u.pathname,'/rest/v1/voxcool_settings');calls.push({u,options});
    return options.method==='POST'?new Response(null,{status:204}):Response.json(initial);
  });
  return calls;
}
const request=(body,token,site='same-origin')=>new Request(url,{method:'POST',body:JSON.stringify(body),headers:{'content-type':'application/json','sec-fetch-site':site,...(token?{Authorization:'Bearer '+token}:{})}});
test('published settings can be read even with history disabled; archived theme stays private',async t=>{
  const calls=setup(t);
  const res=await GET(new Request(url));assert.equal(res.status,200);assert.equal(res.headers.get('cache-control'),'no-store');
  assert.deepEqual((await res.json()).map(r=>r.id),['fixed_config','client_translations','client_theme_dark_industrial_v1']);
  assert.equal(calls[0].u.searchParams.get('select'),'id,data,updated_at');
  assert.equal(calls[0].u.searchParams.get('id'),'in.(fixed_config,client_translations,client_theme_dark_industrial_v1)');
  const theme=await GET(new Request(url+'?id=client_theme_dark_industrial_v1'));
  assert.deepEqual(await theme.json(),[initial[3]]);
  for(const q of ['?id=client_theme','?id=fixed_config&select=*','?id=fixed_config&id=client_translations'])assert.equal((await GET(new Request(url+q))).status,400);
  assert.equal(calls.length,2);
});
test('settings reject anonymous, invalid token, cross-origin and legacy writes before touching data',async t=>{
  const calls=setup(t);const row=initial[0];
  assert.equal((await POST(request(row))).status,401);
  assert.equal((await POST(request(row,'invalid'))).status,401);
  const {accessToken}=await login(request({}),password);
  assert.equal((await POST(request(row,accessToken,'cross-site'))).status,403);
  assert.equal((await POST(request(initial[2],accessToken))).status,400);
  assert.equal((await POST(request({...row,data:[]},accessToken))).status,400);
  assert.equal(calls.length,0);
});
test('authenticated settings write uses only server key and server timestamp; no history feature dependency',async t=>{
  const calls=setup(t);const {accessToken}=await login(request({}),password);
  const row=initial[0],res=await POST(request(row,accessToken));assert.equal(res.status,200);
  assert.equal(calls.length,1);const {u,options}=calls[0];assert.equal(u.searchParams.get('on_conflict'),'id');
  assert.equal(options.headers.Prefer,'resolution=merge-duplicates,return=minimal');
  const saved=JSON.parse(options.body);assert.deepEqual(saved.data,row.data);assert.equal(saved.id,row.id);
  assert.notEqual(saved.updated_at,row.updated_at);assert.equal(saved.updated_at,(await res.json()).updatedAt);
});
