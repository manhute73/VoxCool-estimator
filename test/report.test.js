import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import PizZip from 'pizzip';
import {calculateReport, moneyWords, scenarioCashflow, scenarioCo2} from '../report/calculations.js';
import {generateReport, chartSvg, chartYAxis, chartRounded} from '../report/generate.js';
const fixture = {company:'Công ty TNHH Ví dụ & Cộng tác',shortCompany:'VÍ DỤ',location:'Đà Nẵng',estimate:{length:5,width:4,height:3,capacity:20000,shiftHours:5,pcm:'VOX STORA',co2:4.7},report:{count:79.523,mass:206.759575,unitKg:2.6,price:166000,iot:22000000,shipping:620279,penjico:24545733,heat:150,day:93.75,month:2812.5,baseline:240000000,pPeak:5000,pOff:2000,opex:0,inflation:0,discount:0}};
test('KP055 reference cost arithmetic, without changing web inputs',()=>{
  const input=structuredClone(fixture), d=calculateReport(input);
  assert.deepEqual(d.parts,{pins:13280000,frame:8270383,iot:22000000,installation:25200000});
  assert.equal(d.total,68750383);
  assert.equal(d.scenarios[0].annual,36000000);
  assert.equal(d.scenarios[4].annual,84000000);
  assert.equal(d.scenarios[0].payback,d.total/36000000);
  assert.deepEqual(input,fixture);
});
test('money in Vietnamese and non-conventional IRR',()=>{
  assert.equal(moneyWords(68750383),'Sáu mươi tám triệu bảy trăm năm mươi nghìn ba trăm tám mươi ba đồng');
  assert.equal(moneyWords(1000001),'Một triệu không trăm lẻ một đồng');
  assert.equal(scenarioCashflow(100,150,{opex:0,inflation:0,discount:0}).irr,null);
  const s=scenarioCashflow(100,20,{opex:0,inflation:0,discount:0});
  assert.ok(s.irr>0);assert.equal(s.eoy10,100);
});
test('invalid input is rejected',()=>{
  assert.throws(()=>calculateReport({...fixture,location:''}));
  assert.throws(()=>calculateReport({...fixture,report:{...fixture.report,price:NaN}}));
});
test('Vietnamese DOCX renders all tags, includes chart and escaped user input',()=>{
  const buf=generateReport(fixture,new Date('2026-12-18T18:00:00Z'));
  const zip=new PizZip(buf);
  const document=zip.file('word/document.xml').asText();
  assert.ok(document.includes('68.750.383'));
  const plain=document.replace(/<[^>]+>/g,'');
  assert.ok(plain.includes('Căn cứ thông số nhập trên Web, thông số của 1 kho đông như sau:'));
  assert.ok(plain.includes('Cung cấp tấm Pin Lạnh N21 chuyên dụng'));
  assert.ok(plain.includes('Co.opmart'));
  assert.ok(plain.includes('TS. LÊ XUÂN KHOA'));
  assert.ok(document.includes('Đà Nẵng'));
  assert.ok(plain.includes('~8,8 – 20,5 CO₂'));
  assert.ok(plain.includes('8,8 tấn/năm'));
  assert.ok(plain.includes('20,5 tấn/năm'));
  assert.ok(document.includes('&amp;'));
  assert.ok(!document.includes('{{'));
  assert.ok(!zip.file('word/header1.xml').asText().includes('{{'));
  assert.ok(zip.file('word/media/report-cashflow.png').asNodeBuffer().length>1000);
  assert.ok(zip.file('word/_rels/document.xml.rels').asText().includes('rIdReportCashflow'));
  if(process.env.REPORT_SAMPLE) writeFileSync(process.env.REPORT_SAMPLE,buf);
});
test('download endpoint returns DOCX, rejects bad payload and cross-site request',async()=>{
  const {POST}=await import('../api/word-report.js');
  const req=(body,site='same-origin')=>new Request('https://example.test/api/word-report',{method:'POST',headers:{'content-type':'application/json','sec-fetch-site':site},body:JSON.stringify(body)});
  const good=await POST(req(fixture));
  assert.equal(good.status,200);
  assert.match(good.headers.get('content-type'),/wordprocessingml/);
  assert.ok(new PizZip(await good.arrayBuffer()).file('word/document.xml'));
  assert.equal((await POST(req({...fixture,location:''}))).status,400);
  assert.equal((await POST(req(fixture,'cross-site'))).status,403);
});

test('reference-style grouped chart uses only 15% and 35%, ten years each',()=>{
  const d=calculateReport(fixture);
  const svg=chartSvg(d.scenarios);
  for (const rate of [0.15,0.35]) {
    assert.equal((svg.match(new RegExp('data-rate="'+rate+'"','g'))||[]).length,10);
  }
  assert.equal((svg.match(/data-year=/g)||[]).length,20);
  for (const rate of [0.20,0.25,0.30]) {
    assert.ok(!svg.includes('data-rate="'+rate+'"'));
  }
  assert.ok(svg.includes('Mức tiết kiệm 15%'));
  assert.ok(svg.includes('Mức tiết kiệm 35%'));
  assert.equal(d.scenarios.length,5);
  const s=scenarioCashflow(100_000_000,15_000_000,{opex:0,inflation:0,discount:0});
  assert.equal(s.curve[0],-85_000_000);
  assert.equal(s.curve[9],50_000_000);
});

test('scenario CO2 uses selected tariff spread and report-only reference factor',()=>{
  const d=calculateReport(fixture);
  assert.equal(d.co2,fixture.estimate.co2);
  const expected=rate=>fixture.report.baseline*rate/(5000-2000)*26/24*0.6766/1000;
  for(const s of d.scenarios) assert.ok(Math.abs(s.co2-expected(s.rate))<1e-10);
  assert.equal(scenarioCo2(0,5000,2000),0);
  assert.equal(scenarioCo2(1000,2000,2000),null);
  assert.equal(scenarioCo2(1000,1000,2000),null);
  assert.equal(scenarioCo2(1000,NaN,2000),null);
  const narrow=calculateReport({...fixture,report:{...fixture.report,pPeak:3640,pOff:1304}});
  assert.ok(narrow.scenarios[0].co2>d.scenarios[0].co2);
  assert.throws(()=>calculateReport({...fixture,report:{...fixture.report,pPeak:undefined}}));
});
test('invalid tariff spread does not publish an infinite or fabricated CO2 value',()=>{
  const zip=new PizZip(generateReport({...fixture,report:{...fixture.report,pPeak:2000,pOff:2000}}));
  const xml=zip.file('word/document.xml').asText();
  assert.ok(xml.includes('Không xác định'));
  assert.ok(!xml.includes('Infinity'));
  assert.ok(!xml.includes('NaN'));
});
test('SMTP route passes selected tariffs into both Word attachments without live email',async t=>{
  const nodemailer=(await import('nodemailer')).default;
  const out=[];
  t.mock.method(nodemailer,'createTransport',()=>({sendMail:async mail=>{out.push(mail);return {accepted:[mail.to.address]};}}));
  const vars={SMTP_HOST:'smtp.example.test',SMTP_USER:'sender@example.test',SMTP_PASS:'test-only',MAIL_TO:'sales@example.test',MAIL_REPLY_TO:'sales@example.test',VERCEL_ENV:'preview'};
  const original=Object.fromEntries(Object.keys(vars).map(k=>[k,process.env[k]]));
  Object.assign(process.env,vars);
  try {
    const {POST}=await import('../api/customer-lead.js');
    const body={...fixture,name:'Khách mẫu',contact:'sales@example.test',id:'a3a8d819-7984-4c31-a39c-7f61a0da9359',estimate:{...fixture.estimate,temperature:-21,count:80,savings:10000000,savingsRatio:0.15}};
    const res=await POST(new Request('https://example.test/api/customer-lead',{method:'POST',headers:{'content-type':'application/json','sec-fetch-site':'same-origin'},body:JSON.stringify(body)}));
    assert.equal(res.status,200);
    assert.equal((await res.json()).code,'accepted');
    assert.equal(out.length,2);
    for(const msg of out){
      const attachment=msg.attachments[0];
      const xml=new PizZip(attachment.content).file('word/document.xml').asText();
      assert.ok(xml.replace(/<[^>]+>/g,'').includes('~8,8 – 20,5 CO₂'));
    }
  } finally {
    for (const [key,value] of Object.entries(original)) value===undefined?delete process.env[key]:process.env[key]=value;
  }
});

test('Word template matches the approved local baseline package',()=>{
  const zip=new PizZip(readFileSync(new URL('../report/templates/V2_li_cost_table.docx',import.meta.url)));
  const old='Căn cứ số liệu thực tế do Chủ đầu tư cung cấp';
  const revised='Căn cứ thông số nhập trên Web';
  const hash=createHash('sha256');
  for (const path of Object.keys(zip.files).filter(p=>!zip.files[p].dir).sort()){
    const data=zip.file(path).asNodeBuffer();
    if(path==='word/document.xml'){
      const xml=data.toString('utf8');
      assert.equal(xml.split(revised).length,2);
      assert.ok(!xml.includes(old));
    }
    hash.update(path).update('\0').update(createHash('sha256').update(data).digest('hex')).update('\n');
  }
  // Approved 2026-12-21: main Git blob 6a25e8810346f01c0e4e0755c3f8fa097ebf3f38.
  // Verify every package member, including images, signatures, styles and headers.
  assert.equal(hash.digest('hex'),'61b517d9b1e39cab7b62db652a1d7c4385e0931d11193045fcb215b596321154');
});

test('reference chart styling, axis thresholds and Python integer label rounding',()=>{
  const axis=chartYAxis([-60_000_000,132_000_000]);
  assert.equal(axis.min,-100_000_000);
  assert.equal(axis.max,175_000_000);
  assert.equal(axis.step,25_000_000);
  for(const [value,step] of [[199e6,25e6],[200e6,50e6],[400e6,100e6],[800e6,200e6],[1600e6,400e6],[3200e6,800e6],[6400e6,2000e6]]){
    assert.equal(chartYAxis([0,value]).step,step);
  }
  const large=chartYAxis([-20e9,200e9]);
  assert.ok(large.ticks.length<=10 && large.min<=-20e9 && large.max>=200e9);
  assert.equal(chartRounded(0.166), '0');
  assert.equal(chartRounded(2.5), '2');
  assert.equal(chartRounded(-3.5), '-4');
  const svg=chartSvg(calculateReport(fixture).scenarios);
  assert.ok(svg.includes('rotate(-90)'));
  assert.ok(svg.includes('font-family="Liberation Serif" font-weight="bold"'));
  assert.ok(svg.includes('stroke="black" stroke-width="1.2"'));
  assert.equal((svg.match(/data-value-label=/g)||[]).length,20);
  assert.ok(!svg.includes('Nhãn cột:'));
});
