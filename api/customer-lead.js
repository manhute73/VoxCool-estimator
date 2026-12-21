import { createHash } from 'node:crypto';
import nodemailer from 'nodemailer';
import { generateReport } from '../report/generate.js';
import { validateReport } from '../report/calculations.js';
import { historyEnabled, reportFile, claimEvent, finishEvent, reserve as historyReserve, failure } from '../history/store.js';

const attempts = new Map();
const limits = new Map();
const windowMs = 15 * 60_000;
const maxBodyBytes = 32768;
const emailPattern = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
const phonePattern = /^\+?[0-9(). -]{7,30}$/;
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function json(status, code, extra = {}) {
  return Response.json({ code, ...extra }, {
    status,
    headers: { 'Cache-Control': 'no-store' }
  });
}

function clean(value, max) {
  if (typeof value !== 'string') return '';
  const result = value.trim();
  return result.length <= max && !/[\x00-\x1f\x7f]/.test(result) ? result : '';
}

function validEmail(value) {
  return value.length <= 254 && emailPattern.test(value);
}

async function readPayload(request) {
  if (!request.body) throw new SyntaxError('Missing body');
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBodyBytes) {
      await reader.cancel();
      throw new RangeError('Body too large');
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function parseLead(body) {
  const id = clean(body?.id, 36);
  const name = clean(body?.name, 100);
  const company = clean(body?.company, 150);
  const contact = clean(body?.contact, 254);
  const email = validEmail(contact) ? contact : '';
  const phone = phonePattern.test(contact) && contact.replace(/\D/g, '').length >= 7;
  const estimate = body?.estimate;
  if (!uuidPattern.test(id) || !name || (body.company && !company) || (!email && !phone) ||
      !estimate || typeof estimate !== 'object' || Array.isArray(estimate)) return null;

  const values = {
    length: [0, 10000], width: [0, 10000], height: [0, 10000],
    temperature: [-150, 150], capacity: [0, 1e12], shiftHours: [0, 24],
    count: [0, 1e12], savings: [-1e15, 1e15], savingsRatio: [-1e9, 1e9],
    co2: [-1e12, 1e12]
  };
  const result = { pcm: clean(estimate.pcm, 80) };
  if (!result.pcm) return null;
  for (const [field, [min, max]] of Object.entries(values)) {
    const value = estimate[field];
    if (!Number.isFinite(value) || value < min || value > max) return null;
    result[field] = value;
  }
  const lead = { id, name, company, contact, email, language: body.language === 'en' ? 'en' : 'vi', estimate: result };
  if (body.report !== undefined) {
    try {
      const d = validateReport({...body, company, estimate:result});
      lead.location = d.location;
      lead.shortCompany = body.shortCompany ? d.shortCompany : "";
      lead.report = Object.fromEntries(['count','mass','unitKg','price','iot','shipping','penjico','heat','day','month','baseline','pPeak','pOff','opex','inflation','discount'].map(key => [key,d[key]]));
    } catch { return null; }
  }
  return lead;
}

function config() {
  const { SMTP_HOST: host, SMTP_USER: user, SMTP_PASS: pass, MAIL_TO: to } = process.env;
  const port = Number(process.env.SMTP_PORT || 465);
  const secure = (process.env.SMTP_SECURE || 'true').toLowerCase() === 'true';
  const replyTo = process.env.MAIL_REPLY_TO || to;
  if (!host || !pass || !validEmail(user || '') || !validEmail(to || '') ||
      !validEmail(replyTo || '') || !Number.isInteger(port) || port < 1 || port > 65535) return null;

  return {
    to,
    replyTo,
    from: { name: process.env.MAIL_FROM_NAME || 'VOX Cool', address: user },
    transport: {
      host, port, secure, requireTLS: !secure, auth: { user, pass },
      connectionTimeout: 6000, greetingTimeout: 6000, socketTimeout: 10000,
      disableFileAccess: true, disableUrlAccess: true
    }
  };
}

// These limits and duplicate checks apply to each warm function instance.
function reserve(key, max, now) {
  const entry = limits.get(key) || { count: 0, expires: now + windowMs };
  if (entry.count >= max) return false;
  entry.count += 1;
  limits.set(key, entry);
  return true;
}

function salesText(lead) {
  const { estimate: e } = lead;
  const n = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 });
  return [
    'Mã yêu cầu: ' + lead.id,
    'Họ tên: ' + lead.name,
    'Công ty / Kho: ' + (lead.company || 'Không cung cấp'),
    'Địa điểm: ' + (lead.location || 'Không cung cấp'),
    'Liên hệ: ' + lead.contact,
    '',
    'Kích thước kho: ' + [e.length, e.width, e.height].map(v => n.format(v)).join(' × ') + ' m',
    'Nhiệt độ tính toán: ' + n.format(e.temperature) + ' °C',
    'Khối lượng hàng: ' + n.format(e.capacity / 1000) + ' tấn',
    'Thời gian cắt tải: ' + n.format(e.shiftHours) + ' giờ',
    'Pin lạnh đề xuất: ' + e.pcm + ' — ' + n.format(e.count) + ' viên',
    'Tiết kiệm chi phí ước tính: ' + n.format(e.savings) + ' VNĐ/năm (' + n.format(e.savingsRatio * 100) + '%)',
    'CO₂ quy đổi từ cắt tải: ' + n.format(e.co2) + ' tấn/năm (chưa trừ điện nạp pin)',
    '',
    'Số liệu ước tính từ trình duyệt, cần kiểm tra trước khi tư vấn hoặc báo giá.'
  ].join('\n');
}

function receipt(lead, replyTo) {
  if (lead.language === 'en') return {
    subject: 'VOX Cool received your consultation request',
    text: 'Hello,\n\nVOX Cool has received your consultation request and will contact you to review your cold storage needs.\n\nReference: ' +
      lead.id + '\nContact: ' + replyTo + '\n\nVOX Cool'
  };
  return {
    subject: 'VOX Cool đã nhận yêu cầu tư vấn',
    text: 'Chào Quý khách,\n\nVOX Cool đã nhận yêu cầu tư vấn và sẽ liên hệ để trao đổi về nhu cầu kho lạnh của Quý khách.\n\nMã yêu cầu: ' +
      lead.id + '\nLiên hệ: ' + replyTo + '\n\nVOX Cool'
  };
}

async function sendLead(lead, mail, archived) {
  let attachments;
  if (lead.report) {
    try {
      attachments = [{
        filename:'VOX_Cool_Thuyet_minh_Du_toan_VI.docx',
        content:archived?.bytes || generateReport(lead),
        contentType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      }];
    } catch(error) {
      console.error('Word report generation failed', {name:error.name});
      return {status:500,code:'report_failed'};
    }
  }
  const transport = nodemailer.createTransport(mail.transport);
  try {
    const result = await transport.sendMail({
      from: mail.from,
      to: { address: mail.to },
      replyTo: { address: lead.email || mail.replyTo },
      subject: '[VOX Cool Estimator] Yêu cầu tư vấn mới',
      text: salesText(lead), attachments
    });
    if (!result.accepted.length) throw new Error('Internal recipient rejected');
  } catch (error) {
    console.error('Estimator SMTP sales delivery failed', { code: error.code, responseCode: error.responseCode });
    return { status: 502, code: 'send_failed' };
  }

  if (lead.email) {
    try {
      const result = await transport.sendMail({
        from: mail.from,
        to: { address: lead.email },
        replyTo: { address: mail.replyTo },
        ...receipt(lead, mail.replyTo), attachments
      });
      if (!result.accepted.length) throw new Error('Confirmation recipient rejected');
    } catch (error) {
      console.error('Estimator SMTP confirmation failed', { code: error.code, responseCode: error.responseCode });
      return { status: 200, code: 'accepted_without_confirmation' };
    }
  }
  return { status: 200, code: 'accepted' };
}

export async function POST(request) {
  const type = request.headers.get('content-type') || '';
  if (!/^application\/json(?:\s*;|$)/i.test(type)) return json(415, 'invalid');
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin') return json(403, 'invalid');

  let lead, body;
  try {
    body = await readPayload(request);
    lead = parseLead(body);
  } catch (error) {
    return error instanceof RangeError ? json(413, 'invalid') : json(400, 'invalid');
  }
  if (!lead || (historyEnabled() && (!lead.email || !lead.report))) return json(400, 'invalid');

  const mail = config();
  if (!mail) return json(503, 'unconfigured');
  if (process.env.VERCEL_ENV === 'preview' && lead.email) {
    const allowed = [mail.to, mail.from.address, process.env.MAIL_PREVIEW_TO].filter(Boolean);
    if (!allowed.some(address => address.toLowerCase() === lead.email.toLowerCase())) {
      return json(403, 'preview_recipient');
    }
  }

  const now = Date.now();
  for (const [key, entry] of attempts) if (entry.expires <= now) attempts.delete(key);
  for (const [key, entry] of limits) if (entry.expires <= now) limits.delete(key);
  const signature = createHash('sha256').update(JSON.stringify(historyEnabled()?{lead,history:body.history}:lead)).digest('hex');
  const existing = attempts.get(lead.id);
  if (existing) {
    if (existing.signature !== signature) return json(409, 'invalid');
    const result = await existing.result;
    return json(result.status, result.code);
  }

  const ip = request.headers.get('x-vercel-forwarded-for') || 'unknown';
  if (!reserve('ip:' + ip.slice(0, 64), 5, now) ||
      !reserve('contact:' + lead.contact.toLowerCase(), 3, now) || !reserve('global', 40, now)) return json(429, 'rate_limited');

  async function deliver() {
    if(!historyEnabled())return sendLead(lead,mail);
    try {
      await historyReserve(request,'email',12);
      const archived=await reportFile({...lead,history:body.history},generateReport);
      const event=await claimEvent(archived.id,lead.id,'email');
      if(!event.fresh){
        const status=event.row.status;
        if(status==='accepted'||status==='accepted_without_confirmation')return {status:200,code:status};
        // A process may have died after SMTP accepted the mail. Never resend automatically.
        return {status:409,code:'delivery_unknown'};
      }
      const result=await sendLead(lead,mail,archived);
      await finishEvent(event.row.id,result.code==='report_failed'?'send_failed':result.code);
      return result;
    }catch(error){
      const response=failure(error);
      return {status:response.status,code:(await response.json()).code};
    }
  }
  const attempt = { signature, expires: now + windowMs, result: deliver() };
  attempts.set(lead.id, attempt);
  const result = await attempt.result;
  if (result.status >= 500) attempts.delete(lead.id);
  return json(result.status, result.code);
}
