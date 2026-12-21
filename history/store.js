import { createHash, createHmac } from 'node:crypto';
import { validateReport } from '../report/calculations.js';

export const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export const EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
const bucket = 'estimator-private-reports';
export class HistoryError extends Error {
  constructor(status, code) { super(code); this.status=status; this.code=code; }
}
const invalid = () => { throw new HistoryError(400,'invalid'); };
export const historyEnabled = () => process.env.HISTORY_ENABLED === 'true' &&
  (process.env.VERCEL_ENV !== 'preview' || process.env.HISTORY_ALLOW_PREVIEW === 'true');
export function json(status, code, extra={}) {
  return Response.json({code,...extra},{status,headers:{'Cache-Control':'no-store'}});
}
export function failure(error) {
  if(error instanceof HistoryError) return json(error.status,error.code);
  console.error('Estimator history operation failed',{name:error.name});
  return json(503,'history_unavailable');
}
export async function readJson(request, max=32768) {
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||'')) throw new HistoryError(415,'invalid');
  const site=request.headers.get('sec-fetch-site');
  if(site && site!=='same-origin') throw new HistoryError(403,'invalid');
  if(!request.body) invalid();
  const reader=request.body.getReader(); const chunks=[]; let size=0;
  while(true){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;
    if(size>max){await reader.cancel();throw new HistoryError(413,'invalid');} chunks.push(value);}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{invalid();}
}
export const sha = value => createHash('sha256').update(value).digest('hex');
function canonical(value) {
  if(value===null || typeof value==='boolean' || typeof value==='string') return value;
  if(typeof value==='number' && Number.isFinite(value)) return value;
  if(Array.isArray(value)) return value.map(canonical);
  if(value && typeof value==='object') return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  invalid();
}
export const fingerprint = value => sha(JSON.stringify(canonical(value)));
function text(value,max,required=false) {
  if(typeof value!=='string') invalid();
  const s=value.trim(); if(s.length>max || /[\x00-\x1f\x7f]/.test(s) || (required&&!s)) invalid();return s;
}
function numeric(value,min=-1e15,max=1e15) {
  if(!Number.isFinite(value)||value<min||value>max) invalid();return value;
}
const reportKeys=['count','mass','unitKg','price','iot','shipping','penjico','heat','day','month','baseline','pPeak','pOff','opex','inflation','discount'];
function estimate(raw) {
  if(!raw) invalid();
  const e={pcm:text(raw.pcm,80,true)};
  for(const [key,min,max] of [['length',0.001,10000],['width',0.001,10000],['height',0.001,10000],['temperature',-150,150],['capacity',0,1e12],['shiftHours',0,24],['count',0,1e12],['savings',-1e15,1e15],['savingsRatio',-1e9,1e9],['co2',0,1e12]]) e[key]=numeric(raw[key],min,max);
  return e;
}
function report(raw,e) {
  if(!raw) invalid();
  const r=Object.fromEntries(reportKeys.map(k=>[k,numeric(raw[k])]));
  // Validate the report arithmetic inputs without needing any customer identity.
  try{validateReport({company:'Anonymous',location:'Anonymous',estimate:e,report:r});}catch{invalid();}
  return r;
}
const numberKeys='pctCooled dTCommodity cpCommodity perspirationRate kWallRoof kFloor lightCount lightKw lightHrs doorKjFactor humanCount humanHrs humanKw safetyFactor ruleM2PerLight ruleM3PerHuman ruleLightHrs ruleHumanHrs ruleDoorKj ruleHumanKw ruleDoorSmallAirlock ruleDoorSmallPvc ruleDoorMedAirlock ruleDoorMedPvc ruleDoorLargeAirlock ruleDoorLargePvc pPeak pStd pOff iotCost batShipRate framePricePerKg penjicoPct markupPct cop dT doorOpenings'.split(' ');
const booleans=['useCustomRules','roundUpBat','includeFrameShip'];
export function snapshot(raw) {
  if(!raw || raw.schema!==1 || !raw.inputs || !raw.config || !raw.results) invalid();
  const e=estimate(raw.estimate), r=report(raw.report,e), i=raw.inputs, cfg=raw.config;
  const inputs={tempFrom:i.tempFrom===null?null:numeric(i.tempFrom,-150,150),tempTo:i.tempTo===null?null:numeric(i.tempTo,-150,150),
    airlock:i.airlock===true,doorFrequency:text(i.doorFrequency,30,true),productType:text(i.productType,40,true),equipment:text(i.equipment,30,true),tariff:text(i.tariff,40,true)};
  const config={};
  for(const k of numberKeys) if(cfg[k]!==undefined && cfg[k]!==null) config[k]=numeric(Number(cfg[k]));
  for(const k of booleans) if(cfg[k]!==undefined) {if(typeof cfg[k]!=='boolean')invalid(); config[k]=cfg[k];}
  for(const k of ['frameShipFormula','penjicoBaseMode','doorShield']) if(cfg[k]!==undefined) config[k]=text(cfg[k],512);
  if(!Array.isArray(cfg.pcmCatalog)||!cfg.pcmCatalog.length||cfg.pcmCatalog.length>100)invalid();
  config.pcmCatalog=cfg.pcmCatalog.map(p=>({id:text(p.id,80,true),name:text(p.name,80,true),temp:numeric(p.temp,-150,150),density:numeric(p.density,0.000001,1e6),weight:numeric(p.weight,0.000001,1e6),price:numeric(p.price,0,1e15)}));
  const pcm=raw.results.selectedPcm;
  if(!pcm) invalid();
  const results={selectedPcm:{name:text(pcm.name,80,true),density:numeric(Number(pcm.density)),weight:numeric(Number(pcm.weight)),price:numeric(Number(pcm.price))}};
  for(const k of 'volume areaWallsRoof areaFloor ruleLights ruleHumans doorAlpha doorVol qComm1 qComm2 qWallsRoof qFloor qLight qDoor qHuman qSum qTotal eDay eMonth costBaseMonth costBaseYear savingsYear pctSavings shiftKwhYear shiftCO2Year batKwhReq batWeight batCountRaw batCount c1_capexBat c2_iotCost c3_shipBat t1_totalVox c4_frameCost c5_frameShip c6_penjicoFee t2_totalPenjico t3_preMarkup c7_markupFee finalQuote paybackYears'.split(' ')) results[k]=numeric(raw.results[k]);
  return {schema:1, inputs,config,estimate:e,report:r,results};
}
function settings(allowDisabled=false) {
  if(!allowDisabled&&!historyEnabled()) throw new HistoryError(503,'history_disabled');
  const url=process.env.HISTORY_SUPABASE_URL||'', key=process.env.HISTORY_SUPABASE_SECRET_KEY||process.env.HISTORY_SUPABASE_SERVICE_ROLE_KEY||'';
  if(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url)||!key) throw new HistoryError(503,'history_unavailable');
  return {url,key};
}
export function version() {return process.env.VERCEL_GIT_COMMIT_SHA || 'local-history-v1';}
export async function sb(path, {method='GET',body,headers={},raw=false,allow=[],allowDisabled=false}={}) {
  const {url,key}=settings(allowDisabled); const apiKey=key;
  // New API keys are not JWTs. Only user access tokens or legacy JWT API keys use Authorization.
  const auth = /^sb_(secret|publishable)_/.test(apiKey) ? {} : {Authorization:'Bearer '+apiKey};
  const res=await fetch(url+path,{method,headers:{apikey:apiKey,...auth,...(body!==undefined?{'Content-Type':'application/json'}:{}),...headers},body:body===undefined?undefined:(Buffer.isBuffer(body)?body:JSON.stringify(body)),signal:AbortSignal.timeout(10000),cache:'no-store'});
  if(!res.ok&&!allow.includes(res.status)) throw new HistoryError(503,'history_unavailable');
  if(raw)return res;
  if(!res.ok)return null;
  const s=await res.text();return s?JSON.parse(s):null;
}
const query = params => new URLSearchParams(params).toString();
export async function reserve(request,kind,max,allowDisabled=false) {
  const {key}=settings(allowDisabled);
  const ip=(request.headers.get('x-vercel-forwarded-for')||'unknown').split(',')[0].trim().slice(0,64);
  const scope=kind+':'+createHmac('sha256',key).update(ip).digest('hex');
  if(!await sb('/rest/v1/rpc/estimator_history_reserve',{method:'POST',body:{p_scope:scope,p_max:max},allowDisabled})) throw new HistoryError(429,'rate_limited');
}
export async function saveCalculation(history) {
  if(!UUID.test(history?.sessionId||'')) invalid();
  const data=snapshot(history.snapshot), v=version(), fp=fingerprint({data,v});
  const row={session_id:history.sessionId,fingerprint:fp,snapshot:data,version:v};
  const rows=await sb('/rest/v1/estimator_calculations?on_conflict=session_id,fingerprint',{method:'POST',body:row,headers:{Prefer:'resolution=ignore-duplicates,return=representation'}});
  if(rows?.length)return rows[0];
  const found=await sb('/rest/v1/estimator_calculations?'+query({session_id:'eq.'+row.session_id,fingerprint:'eq.'+fp,select:'*',limit:'1'}));
  if(!found?.length)throw new HistoryError(503,'history_unavailable');return found[0];
}
export function contact(payload) {
  const email=text(payload.contact||payload.email||'',254,true).toLowerCase();
  if(!EMAIL.test(email))invalid();
  const company=text(payload.company,150,true),location=text(payload.location,180,true);
  const name=text(payload.name||'',100),shortCompany=text(payload.shortCompany||'',60);
  return {email,company,location,name,shortCompany};
}
const storagePath=path=>'/storage/v1/object/authenticated/'+bucket+'/'+path;
async function readFile(path,allow=[]) {
  const res=await sb(storagePath(path),{raw:true,allow});
  return res.ok?Buffer.from(await res.arrayBuffer()):null;
}
export async function reportFile(payload,generateReport) {
  const who=contact(payload);
  // Reconstruct from the same snapshot; no report can be linked by a caller-supplied row ID.
  const calc=await saveCalculation(payload.history);
  const e=estimate(payload.estimate), r=report(payload.report,e);
  if(fingerprint(e)!==fingerprint(calc.snapshot.estimate)||fingerprint(r)!==fingerprint(calc.snapshot.report))invalid();
  const fp=fingerprint({contact:who,generator:version()});
  const rows=await sb('/rest/v1/estimator_reports?on_conflict=calculation_id,fingerprint',{method:'POST',body:{calculation_id:calc.id,fingerprint:fp,contact:who,generator_version:version()},headers:{Prefer:'resolution=ignore-duplicates,return=representation'}});
  const row=rows?.[0] || (await sb('/rest/v1/estimator_reports?'+query({calculation_id:'eq.'+calc.id,fingerprint:'eq.'+fp,select:'*',limit:'1'})))?.[0];
  if(!row)throw new HistoryError(503,'history_unavailable');
  const path=calc.id+'/'+row.id+'.docx';
  let bytes;
  if(row.file_path) {
    bytes=await readFile(path);
    if(row.file_path!==path || sha(bytes)!==row.file_sha256)throw new HistoryError(503,'history_unavailable');
  } else {
    bytes=generateReport({...who,estimate:calc.snapshot.estimate,report:calc.snapshot.report},new Date(row.created_at));
    const upload=await sb('/storage/v1/object/'+bucket+'/'+path,{method:'POST',body:bytes,headers:{'Content-Type':DOCX,'x-upsert':'false'},raw:true,allow:[409,400]});
    if(!upload.ok) {bytes=await readFile(path,[404]);if(!bytes)throw new HistoryError(503,'history_unavailable');}
    await sb('/rest/v1/estimator_reports?id=eq.'+row.id,{method:'PATCH',body:{file_path:path,file_sha256:sha(bytes)}});
  }
  return {id:row.id,bytes};
}
export async function claimEvent(reportId,requestId,kind) {
  if(!UUID.test(requestId||''))invalid();
  const rows=await sb('/rest/v1/estimator_report_events?on_conflict=request_id,kind',{method:'POST',body:{report_id:reportId,request_id:requestId,kind,status:'pending'},headers:{Prefer:'resolution=ignore-duplicates,return=representation'}});
  if(rows?.length)return {fresh:true,row:rows[0]};
  const existing=await sb('/rest/v1/estimator_report_events?'+query({report_id:'eq.'+reportId,request_id:'eq.'+requestId,kind:'eq.'+kind,limit:'1'}));
  if(!existing?.length)throw new HistoryError(409,'invalid');return {fresh:false,row:existing[0]};
}
export async function finishEvent(id,status) {
  await sb('/rest/v1/estimator_report_events?id=eq.'+id,{method:'PATCH',body:{status,updated_at:new Date().toISOString()}});
}
export async function adminFile(id) {
  if(!UUID.test(id||''))invalid();
  const row=(await sb('/rest/v1/estimator_reports?'+query({id:'eq.'+id,select:'id,calculation_id,file_path,file_sha256',limit:'1'})))?.[0];
  if(!row?.file_path)throw new HistoryError(404,'not_found');
  const path=row.calculation_id+'/'+row.id+'.docx';
  if(path!==row.file_path)throw new HistoryError(503,'history_unavailable');
  const bytes=await readFile(path);
  if(sha(bytes)!==row.file_sha256)throw new HistoryError(503,'history_unavailable');return bytes;
}
