import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,scryptSync} from 'node:crypto';
import {authorize,SESSION_SECONDS} from '../history/admin-session.js';
import {readFileSync} from 'node:fs';
import {snapshot,fingerprint,saveCalculation,reportFile,claimEvent,finishEvent,historyEnabled,adminFile} from '../history/store.js';
import {POST as calculatePOST} from '../api/calculation-history.js';
import {GET as adminGET, POST as adminPOST} from '../api/admin-history.js';

const estimate={length:5,width:4,height:3,temperature:-21,capacity:20000,shiftHours:5,pcm:'VOX STORA',count:80,savings:10000000,savingsRatio:0.15,co2:4.7};
const report={count:80,mass:208,unitKg:2.6,price:166000,iot:22000000,shipping:624000,penjico:24545733,heat:150,day:93.75,month:2812.5,baseline:240000000,pPeak:5000,pOff:2000,opex:0,inflation:0,discount:0};
const pcm={id:'n21',name:'VOX STORA',temp:-21,density:0.087,weight:2.6,price:166000};
const resultKeys='volume areaWallsRoof areaFloor ruleLights ruleHumans doorAlpha doorVol qComm1 qComm2 qWallsRoof qFloor qLight qDoor qHuman qSum qTotal eDay eMonth costBaseMonth costBaseYear savingsYear pctSavings shiftKwhYear shiftCO2Year batKwhReq batWeight batCountRaw batCount c1_capexBat c2_iotCost c3_shipBat t1_totalVox c4_frameCost c5_frameShip c6_penjicoFee t2_totalPenjico t3_preMarkup c7_markupFee finalQuote paybackYears'.split(' ');
const fixture={schema:1,estimate,report,inputs:{tempFrom:-21,tempTo:-18,airlock:false,doorFrequency:'low',productType:'meat',equipment:'independent',tariff:'business'},config:{pcmCatalog:[pcm],pPeak:5000,pStd:3000,pOff:2000,roundUpBat:true},results:{...Object.fromEntries(resultKeys.map(k=>[k,1])),selectedPcm:pcm}};
const request=(body,headers={})=>new Request('https://example.test/api/calculation-history',{method:'POST',body:JSON.stringify(body),headers:{'content-type':'application/json','sec-fetch-site':'same-origin',...headers}});
const testPassword='example-test-password';
const salt='0123456789abcdef0123456789abcdef';
const passwordHash='scrypt:'+salt+':'+scryptSync(testPassword,Buffer.from(salt,'hex'),32).toString('hex');
function withEnv(t, modern=false){
  const v={HISTORY_SUPABASE_SECRET_KEY:modern?'sb_secret_test':'',HISTORY_SUPABASE_PUBLISHABLE_KEY:modern?'sb_publishable_test':'',HISTORY_ENABLED:'true',HISTORY_SUPABASE_URL:'https://test.supabase.co',HISTORY_SUPABASE_SERVICE_ROLE_KEY:'service-key-test',HISTORY_SUPABASE_ANON_KEY:'anon-key-test',ADMIN_PASSWORD_HASH:passwordHash,ADMIN_SESSION_SECRET:'ab'.repeat(32),VERCEL_ENV:'production',VERCEL_GIT_COMMIT_SHA:'test-sha'};
  const prev=Object.fromEntries(Object.keys(v).map(k=>[k,process.env[k]]));Object.assign(process.env,v);
  t.after(()=>{for(const [k,val] of Object.entries(prev))val===undefined?delete process.env[k]:process.env[k]=val;});
}
function fakeDb(t,modern=false){
  const tables={estimator_calculations:[],estimator_reports:[],estimator_report_events:[]}, files=new Map();
  let denied=false;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    const u=new URL(url), method=options.method, body=options.body&&typeof options.body==='string'?JSON.parse(options.body):options.body;
    assert.equal(options.headers.apikey,modern?'sb_secret_test':'service-key-test');
    assert.equal(options.headers.Authorization,modern?undefined:'Bearer service-key-test');
    if(u.pathname.includes('/rpc/estimator_history_reserve'))return Response.json(!denied);
    if(u.pathname.includes('/rpc/estimator_history_search'))return Response.json([]);
    if(u.pathname.startsWith('/storage/v1/object/')){
      const path=u.pathname.replace('/storage/v1/object/','').replace('authenticated/','');
      if(method==='POST'){if(files.has(path))return new Response(null,{status:409});files.set(path,Buffer.from(body));return Response.json({});}
      return files.has(path)?new Response(files.get(path)):new Response(null,{status:404});
    }
    const table=tables[u.pathname.split('/').at(-1)];assert.ok(table,u.pathname);
    if(method==='POST'){
      const keys=u.searchParams.get('on_conflict').split(',');
      if(table.some(row=>keys.every(k=>row[k]===body[k])))return Response.json([]);
      const row={id:randomUUID(),created_at:'2026-12-21T00:00:00Z',...structuredClone(body)};table.push(row);return Response.json([row]);
    }
    const matching=table.filter(row=>[...u.searchParams].filter(([,v])=>v.startsWith('eq.')).every(([k,v])=>row[k]===v.slice(3)));
    if(method==='PATCH'){matching.forEach(r=>Object.assign(r,body));return new Response(null,{status:204});}
    return Response.json(matching);
  });
  return {tables,files,deny(){denied=true;}};
}
test('anonymous snapshot allowlists fields and canonical fingerprint ignores key order',()=>{
  const s=snapshot({...fixture,email:'secret@example.com',config:{...fixture.config,contact:'secret@example.com'}});
  assert.equal(s.email,undefined);assert.equal(s.config.contact,undefined);
  assert.equal(fingerprint(s),fingerprint(Object.fromEntries(Object.entries(s).reverse())));
  assert.notEqual(fingerprint(s),fingerprint({...s,config:{...s.config,pPeak:6000}}));
  assert.throws(()=>snapshot({...fixture,estimate:{...estimate,length:0}}));
  assert.throws(()=>snapshot({...fixture,results:{...fixture.results,finalQuote:Infinity}}));
});
test('calculation saves once per session and changed results or different sessions stay separate',async t=>{
  withEnv(t);const db=fakeDb(t),sessionId=randomUUID();
  const data={sessionId,snapshot:fixture};
  const first=await calculatePOST(request(data)), second=await calculatePOST(request(data));
  assert.equal(first.status,200);assert.deepEqual(await first.json(),await second.json());
  await saveCalculation({sessionId:randomUUID(),snapshot:fixture});
  await saveCalculation({sessionId,snapshot:{...fixture,inputs:{...fixture.inputs,tempTo:-19}}});
  assert.equal(db.tables.estimator_calculations.length,3);assert.equal(db.tables.estimator_reports.length,0);assert.equal(db.files.size,0);
  assert.equal((await calculatePOST(request(data,{'sec-fetch-site':'cross-site'}))).status,403);
});
test('download and email reuse exact archived bytes; mismatched snapshots rejected, reports private',async t=>{
  withEnv(t);const db=fakeDb(t);const history={sessionId:randomUUID(),snapshot:fixture};
  const payload={history,estimate,report,company:'Company',location:'Da Nang',name:'Test',contact:'test@example.com'};
  let generations=0;
  const make=()=>Buffer.from('document '+ ++generations);
  const a=await reportFile(payload,make), b=await reportFile(payload,make);
  assert.equal(a.id,b.id);assert.deepEqual(a.bytes,b.bytes);assert.equal(generations,1);
  assert.equal(db.tables.estimator_calculations.length,1);assert.equal(db.tables.estimator_reports.length,1);
  assert.equal(db.files.size,1);
  assert.deepEqual(await adminFile(a.id),a.bytes);
  await assert.rejects(reportFile({...payload,contact:'not-email'},make),{status:400});
  await assert.rejects(reportFile({...payload,estimate:{...estimate,savings:1}},make),{status:400});
  const id=randomUUID();
  const event=await claimEvent(a.id,id,'email');assert.equal(event.fresh,true);
  assert.equal((await claimEvent(a.id,id,'email')).fresh,false);
  await finishEvent(event.row.id,'accepted');
  assert.equal((await claimEvent(a.id,id,'email')).row.status,'accepted');
  const second=await reportFile({...payload,contact:'other@example.com'},make);
  await assert.rejects(claimEvent(second.id,id,'email'),{status:409});
});
test('shared Admin password login denies wrong credentials and protects history with signed session',async t=>{
  withEnv(t);const db=fakeDb(t);
  const req=token=>new Request('https://example.test/api/admin-history',{headers:token?{Authorization:'Bearer '+token}:{}});
  assert.equal((await adminGET(req())).status,401);
  assert.equal((await adminPOST(request({action:'login',password:'wrong'}))).status,401);
  assert.equal((await adminPOST(request({action:'login',password:testPassword},{'sec-fetch-site':'cross-site'}))).status,403);
  const response=await adminPOST(request({action:'login',password:testPassword}));
  assert.equal(response.status,200);const {accessToken,expiresAt}=await response.json();
  assert.ok(expiresAt>Date.now());assert.equal(authorize(req(accessToken)).v,1);
  assert.equal((await adminGET(req(accessToken))).status,200);
  assert.equal((await adminGET(req(accessToken.slice(0,-1)+(accessToken.endsWith('a')?'b':'a')))).status,401);
  db.deny();assert.equal((await adminPOST(request({action:'login',password:testPassword}))).status,429);
  process.env.VERCEL_ENV='preview';delete process.env.HISTORY_ALLOW_PREVIEW;
  assert.equal(historyEnabled(),false);assert.equal((await adminGET(req(accessToken))).status,503);
  assert.equal((await (await calculatePOST(request({}))).json()).code,'history_disabled');
  t.mock.method(Date,'now',()=>expiresAt+1000);
  assert.equal((await adminGET(req(accessToken))).status,401);
});
test('rotating shared password invalidates existing signed session and missing config fails closed',async t=>{
  withEnv(t);fakeDb(t);
  const res=await adminPOST(request({action:'login',password:testPassword}));
  const {accessToken}=await res.json();
  const req=new Request('https://example.test/api/admin-history',{headers:{Authorization:'Bearer '+accessToken}});
  assert.equal((await adminGET(req)).status,200);
  process.env.ADMIN_PASSWORD_HASH='scrypt:'+salt+':'+scryptSync('different-password',Buffer.from(salt,'hex'),32).toString('hex');
  assert.equal((await adminGET(req)).status,401);
  delete process.env.ADMIN_PASSWORD_HASH;
  assert.equal((await adminPOST(request({action:'login',password:testPassword}))).status,503);
});
test('SQL denies anon/authenticated access to all tables and private bucket',()=>{
  const sql=readFileSync(new URL('../supabase/report-history.sql',import.meta.url),'utf8');
  for(const table of ['estimator_calculations','estimator_reports','estimator_report_events','estimator_history_limits'])assert.match(sql,new RegExp('alter table public\\.'+table+' enable row level security'));
  assert.match(sql,/as restrictive for all to anon,authenticated/);
  assert.match(sql,/unique\(session_id, fingerprint\)/);
  assert.match(sql,/unique\(request_id, kind\)/);
});
test('enabled Word and SMTP routes archive the same exact document and record delivery',async t=>{
  withEnv(t);const db=fakeDb(t);
  const vars={SMTP_HOST:'smtp.example.test',SMTP_USER:'sender@example.test',SMTP_PASS:'test-only',MAIL_TO:'sales@example.test'};
  const old=Object.fromEntries(Object.keys(vars).map(k=>[k,process.env[k]]));
  Object.assign(process.env,vars);t.after(()=>{for(const [k,v] of Object.entries(old))v===undefined?delete process.env[k]:process.env[k]=v;});
  const mail=(await import('nodemailer')).default, sent=[];
  t.mock.method(mail,'createTransport',()=>({sendMail:async m=>{sent.push(m);return {accepted:[m.to.address]};}}));
  const history={sessionId:randomUUID(),snapshot:fixture};
  const payload={history,estimate,report,company:'Company',location:'Da Nang',name:'Test',contact:'client@example.test',requestId:randomUUID()};
  const {POST:wordPOST}=await import('../api/word-report.js');
  const {POST:emailPOST}=await import('../api/customer-lead.js');
  const doc=await wordPOST(request(payload));assert.equal(doc.status,200);
  const bytes=Buffer.from(await doc.arrayBuffer());
  const body={...payload,id:randomUUID(),language:'vi'};
  const email=await emailPOST(request(body)); assert.equal(email.status,200);assert.equal((await email.json()).code,'accepted');
  assert.equal(sent.length,2);assert.deepEqual(sent[0].attachments[0].content,bytes);assert.deepEqual(sent[1].attachments[0].content,bytes);
  assert.equal(db.tables.estimator_calculations.length,1);assert.equal(db.tables.estimator_reports.length,1);
  assert.deepEqual(db.tables.estimator_report_events.map(r=>r.status),['ready','accepted']);
  assert.equal((await emailPOST(request(body))).status,200);assert.equal(sent.length,2);
});

test('modern Supabase service key uses apikey only; password login works with history disabled',async t=>{
  withEnv(t,true);const db=fakeDb(t,true);
  const sessionId=randomUUID();assert.equal((await calculatePOST(request({sessionId,snapshot:fixture}))).status,200);
  process.env.HISTORY_ENABLED='false';
  const response=await adminPOST(request({action:'login',password:testPassword}));
  assert.equal(response.status,200);assert.ok((await response.json()).accessToken);
  assert.equal(db.tables.estimator_calculations.length,1);
});
