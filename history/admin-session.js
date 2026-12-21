import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { HistoryError, reserve } from './store.js';
const derive = promisify(scrypt);
export const SESSION_SECONDS = 30 * 60;
function config() {
  const passwordHash = process.env.ADMIN_PASSWORD_HASH || '';
  const secret = process.env.ADMIN_SESSION_SECRET || '';
  const match = passwordHash.match(/^scrypt:([a-f0-9]{32}):([a-f0-9]{64})$/);
  if (!match || !/^[a-f0-9]{64}$/i.test(secret)) throw new HistoryError(503,'admin_unconfigured');
  return { salt:match[1], expected:Buffer.from(match[2],'hex'),
    signingKey:createHmac('sha256',Buffer.from(secret,'hex')).update(passwordHash).digest() };
}
const sign = (payload,key) => createHmac('sha256',key).update(payload).digest('base64url');
export async function login(request,password) {
  const cfg=config();
  await reserve(request,'admin-login',5,true);
  const actual=await derive(password,Buffer.from(cfg.salt,'hex'),32);
  if(!timingSafeEqual(actual,cfg.expected))throw new HistoryError(401,'unauthorized');
  const now=Math.floor(Date.now()/1000), exp=now+SESSION_SECONDS;
  const payload=Buffer.from(JSON.stringify({v:1,iat:now,exp,nonce:randomBytes(16).toString('hex')})).toString('base64url');
  return {accessToken:payload+'.'+sign(payload,cfg.signingKey), expiresAt:exp*1000};
}
export function authorize(request) {
  const token=(request.headers.get('authorization')||'').match(/^Bearer ([A-Za-z0-9_-]{1,512})\.([A-Za-z0-9_-]{43})$/);
  if(!token)throw new HistoryError(401,'unauthorized');
  const cfg=config(),expected=Buffer.from(sign(token[1],cfg.signingKey));
  if(!timingSafeEqual(Buffer.from(token[2]),expected))throw new HistoryError(401,'unauthorized');
  let data;try{data=JSON.parse(Buffer.from(token[1],'base64url').toString('utf8'));}catch{throw new HistoryError(401,'unauthorized');}
  const now=Math.floor(Date.now()/1000);
  if(data?.v!==1||!Number.isInteger(data.iat)||!Number.isInteger(data.exp)||data.exp-data.iat!==SESSION_SECONDS||data.iat>now||data.exp<=now||!(/^[a-f0-9]{32}$/.test(data.nonce||'')))throw new HistoryError(401,'unauthorized');
  return data;
}
