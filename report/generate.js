import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import PizZip from 'pizzip';
import Docxtemplater from 'docxtemplater';
import { Resvg } from '@resvg/resvg-js';
import { calculateReport, moneyWords } from './calculations.js';

const template = new URL('./templates/V2_li_cost_table.docx', import.meta.url);
const font = fileURLToPath(new URL('./fonts/LiberationSerif-Bold.ttf', import.meta.url));
const integer = n => new Intl.NumberFormat('vi-VN',{maximumFractionDigits:0}).format(n);
const decimal = n => new Intl.NumberFormat('vi-VN',{maximumFractionDigits:1,minimumFractionDigits:1}).format(n);
const number = n => new Intl.NumberFormat('vi-VN',{maximumFractionDigits:2}).format(n);
const percent = n => number(n*100)+'%';
const notAvailable = 'Không xác định';
const co2Number = n => new Intl.NumberFormat('vi-VN',{maximumFractionDigits:1}).format(n);
const co2Field = n => n === null ? notAvailable : co2Number(n);

// Rendering conventions from create_cash_flow_chart in the reference Python repo.
// The original Word template and the underlying financial data are not modified.
const CHART_WIDTH=1150, CHART_HEIGHT=500;
const MILLION=1_000_000;

// Python round() uses ties to even; match format_number_by_language for chart labels.
export function chartRounded(value) {
  const abs=Math.abs(value), whole=Math.floor(abs), fraction=abs-whole;
  const rounded=fraction===0.5 ? whole+(whole%2) : Math.round(abs);
  return integer(rounded===0 ? 0 : Math.sign(value)*rounded);
}

// Same fixed tick thresholds, padding and zero inclusion as the Python function.
// At very large values use a nice-step equivalent of MaxNLocator(nbins=8).
export function chartYAxis(values) {
  const lowest=Math.min(...values), highest=Math.max(...values);
  const range=highest-lowest || Math.max(Math.abs(highest),1);
  const offset=Math.max(range*0.025,6*MILLION);
  const abs=Math.max(Math.abs(lowest),Math.abs(highest));
  const thresholds=[[200,25],[400,50],[800,100],[1600,200],[3200,400],[6400,800],[12800,2000]];
  const fixed=thresholds.find(([limit])=>abs<limit*MILLION);
  if(fixed){
    const step=fixed[1]*MILLION;
    const min=Math.min(Math.floor((lowest-offset-step*0.45)/step)*step,0);
    const max=Math.max(Math.ceil((highest+offset+step*0.55)/step)*step,0);
    const ticks=Array.from({length:Math.round((max-min)/step)+1},(_,i)=>min+i*step);
    return {min,max,step,ticks};
  }
  const padding=Math.max(range*0.18,Math.abs(highest)*0.05,1);
  const min=Math.min(lowest-offset-padding,0), max=Math.max(highest+offset+padding,0);
  const raw=(max-min)/8, magnitude=10**Math.floor(Math.log10(raw));
  const step=[1,1.5,2,2.5,3,4,5,6,8,10].map(v=>v*magnitude).find(v=>v>=raw)||10*magnitude;
  const ticks=Array.from({length:Math.max(0,Math.floor(max/step)-Math.ceil(min/step)+1)},(_,i)=>(Math.ceil(min/step)+i)*step);
  return {min,max,step,ticks};
}

export function chartSvg(scenarios) {
  const series=[0.15,0.35].map((rate,i)=>{
    const s=scenarios.find(item=>item.rate===rate);
    if (!s || s.curve.length!==10 || !s.curve.every(Number.isFinite)) throw new Error('Missing cash-flow series');
    return {...s,color:['#042698','#2E8B57'][i],border:['#02165C','#1F5F3F'][i]};
  });
  const axis=chartYAxis(series.flatMap(s=>s.curve));
  const {min,max,ticks}=axis;
  const tickWidth=Math.max(...ticks.map(v=>chartRounded(v).length));
  const left=Math.max(142,44+tickWidth*8.5),right=1130,top=26,bottom=460;
  const group=(right-left)/(10*1.06), width=group*0.38;
  const x=i=>left+group*(0.8+i);
  const y=v=>bottom-(v-min)/(max-min)*(bottom-top);
  const zero=y(0);
  const grid=ticks.map(v=>'<line x1="'+left+'" x2="'+right+'" y1="'+y(v)+'" y2="'+y(v)+'" stroke="#b0b0b0" stroke-opacity="0.28" stroke-width="0.8"/><text x="'+(left-8)+'" y="'+(y(v)+5)+'" text-anchor="end">'+chartRounded(v)+'</text>').join('');
  const data=series.map((s,i)=>s.curve.map((amount,j)=>{
    const cx=x(j)+(i===0?-width/2:width/2), end=y(amount);
    // Heights are full precision; multi-series annotations are integer million VND.
    return '<rect data-rate="'+s.rate+'" data-year="'+(j+1)+'" x="'+(cx-width/2)+'" y="'+Math.min(zero,end)+'" width="'+width+'" height="'+Math.abs(end-zero)+'" fill="'+s.color+'" stroke="'+s.border+'" stroke-width="0.8"><title>Năm '+(j+1)+': '+chartRounded(amount)+' VNĐ</title></rect>'+
      '<text data-value-label="'+s.rate+'" x="'+cx+'" y="'+(end+(amount>=0?-11:17))+'" font-size="16" text-anchor="middle">'+chartRounded(amount/MILLION)+'</text>';
  }).join('')).join('');
  const legend=series.map((s,i)=>{
    const lx=left+14, ly=top+15+i*24;
    return '<rect x="'+lx+'" y="'+ly+'" width="29" height="12" fill="'+s.color+'" stroke="'+s.border+'" stroke-width="0.8"/><text x="'+(lx+41)+'" y="'+(ly+11)+'" font-size="16">Mức tiết kiệm '+percent(s.rate)+'</text>';
  }).join('');
  // Transparent background and a vertical Y-axis label (as in the original function).
  return '<svg xmlns="http://www.w3.org/2000/svg" width="'+CHART_WIDTH+'" height="'+CHART_HEIGHT+'" viewBox="0 0 '+CHART_WIDTH+' '+CHART_HEIGHT+'"><g font-family="Liberation Serif" font-weight="bold" font-size="17" fill="black">'+
    '<text transform="translate(30 '+((top+bottom)/2)+') rotate(-90)" text-anchor="middle" font-size="18">Dòng tiền chiết khấu tích lũy (VNĐ)</text>'+
    grid+data+'<line x1="'+left+'" x2="'+right+'" y1="'+zero+'" y2="'+zero+'" stroke="black" stroke-width="1.2"/>'+
    '<path d="M'+left+' '+top+'V'+bottom+'H'+right+'" fill="none" stroke="black" stroke-opacity="0.35"/>'+
    Array.from({length:10},(_,i)=>'<text x="'+x(i)+'" y="480" text-anchor="middle">Năm '+(i+1)+'</text>').join('')+
    legend+'</g></svg>';
}

export function chartPng(scenarios) {
  return Buffer.from(new Resvg(chartSvg(scenarios),{
    font:{fontFiles:[font],loadSystemFonts:false,defaultFontFamily:'Liberation Serif'},
    fitTo:{mode:'zoom',value:2}
  }).render().asPng());
}

function insertChart(zip, chart) {
  const name='report-cashflow.png';
  const relationship='rIdReportCashflow';
  const marker='VOX_REPORT_CHART_MARKER';
  const xml=zip.file('word/document.xml').asText();
  if (xml.split(marker).length !== 2) throw new Error('Chart placeholder missing or duplicated');
  const cx=5400000,cy=Math.round(cx*CHART_HEIGHT/CHART_WIDTH); // 150 mm, as in the reference InlineImage
  const drawing='<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="'+cx+'" cy="'+cy+'"/><wp:docPr id="900001" name="Dòng tiền tích lũy"/><wp:cNvGraphicFramePr/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="900001" name="'+name+'"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="'+relationship+'"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="'+cx+'" cy="'+cy+'"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';
  const pattern=/<w:t(?:\s[^>]*)?>VOX_REPORT_CHART_MARKER<\/w:t>/;
  if (!pattern.test(xml)) throw new Error('Chart marker must occupy its own text run');
  zip.file('word/document.xml',xml.replace(pattern,drawing));
  const relPath='word/_rels/document.xml.rels';
  const rels=zip.file(relPath).asText();
  if (rels.includes(relationship)) throw new Error('Chart relationship already exists');
  zip.file(relPath,rels.replace('</Relationships>','<Relationship Id="'+relationship+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/'+name+'"/></Relationships>'));
  zip.file('word/media/'+name,chart);
}

export function generateReport(input, now = new Date()) {
  const d=calculateReport(input);
  const date=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Ho_Chi_Minh',day:'numeric',month:'numeric',year:'numeric'}).formatToParts(now).map(p=>[p.type,p.value]));
  const first=d.scenarios[0], last=d.scenarios.at(-1);
  const fields={
    Customer_name_UPCASE:d.company.toLocaleUpperCase('vi-VN'), Customer_name:d.company,
    Location:d.location, OCC:d.shortCompany.toLocaleUpperCase('vi-VN'),
    Da:date.day, Mo:date.month, Ye:date.year,
    Invest:integer(d.total), L_m:number(d.L), W_m:number(d.W), H_m:number(d.H),
    // Original template places its own surrounding text and units around these fields.
    CO2y1:co2Field(first.co2), CO2y2:co2Field(last.co2),
    Capacity_of_Cold_room:number(d.capacity/1000), Total_Heat_load:integer(d.heat),
    Electrical_chiller:integer(d.day), e_chiller_m:integer(d.month), Hour_off:number(d.shiftHours),
    ncb:integer(d.count), ccb:integer(d.price), tcc:integer(d.parts.pins),
    cfp:integer(d.parts.frame), ciot:integer(d.parts.iot), cpen:integer(d.parts.installation),
    totalcost:integer(d.total), totalcost_char:moneyWords(d.total),
    IRR1:first.irr===null?notAvailable:percent(first.irr),
    IRR2:last.irr===null?notAvailable:percent(last.irr),
    EOY10_1:integer(first.eoy10)+' VNĐ', EOY10_2:integer(last.eoy10)+' VNĐ',
    chart_min:'VOX_REPORT_CHART_MARKER'
  };
  d.scenarios.forEach((s,i)=>{
    fields['PS_'+(i+1)]=percent(s.rate);
    fields['Sy_d'+(i+1)]=decimal(s.annual/1e6);
    fields['Pb_d'+(i+1)]=s.payback===null?'N/A':decimal(s.payback);
  });
  const doc=new Docxtemplater(new PizZip(readFileSync(template)),{
    delimiters:{start:'{{',end:'}}'}, parser: tag => ({get: scope => scope[tag.trim()]}), nullGetter(part){throw new Error('Missing report field: '+part.value);}
  });
  doc.render(fields);
  const zip=doc.getZip();
  insertChart(zip,chartPng(d.scenarios));
  return zip.generate({type:'nodebuffer',compression:'DEFLATE'});
}
