// Report-only arithmetic. No changes to the Estimator's engineering model.
const MAX_MONEY = 1e15;
export const FRAME_PRICE_PER_KG = 40000;
// Legacy KP055 Excel reference factor, used only in Word scenario estimates.
export const REPORT_CO2_FACTOR = 0.6766;
export const SCENARIOS = [0.15, 0.20, 0.25, 0.30, 0.35];

function str(value, max) {
  if (typeof value !== 'string') throw new TypeError('Invalid report text');
  const s = value.trim();
  if (!s || s.length > max || /[\x00-\x1f\x7f]/.test(s)) throw new TypeError('Invalid report text');
  return s;
}
function number(value, min, max) {
  if (!Number.isFinite(value) || value < min || value > max) throw new TypeError('Invalid report number');
  return value;
}
export function validateReport({ company, location, shortCompany, estimate: e, report: r } = {}) {
  if (!e || !r) throw new TypeError('Missing report snapshot');
  company = str(company, 150);
  location = str(location, 180);
  shortCompany = shortCompany ? str(shortCompany, 60) : company;
  return {
    company, location, shortCompany,
    L: number(e.length, 0.001, 10000), W: number(e.width, 0.001, 10000), H: number(e.height, 0.001, 10000),
    capacity: number(e.capacity, 0, 1e12), shiftHours: number(e.shiftHours, 0, 24),
    pcm: str(e.pcm, 80), co2: number(e.co2, 0, 1e12),
    count: number(r.count, 0, 1e9), mass: number(r.mass, 0, 1e10),
    unitKg: number(r.unitKg, 0.001, 1000), price: number(r.price, 0, MAX_MONEY),
    iot: number(r.iot, 0, MAX_MONEY), shipping: number(r.shipping, 0, MAX_MONEY),
    penjico: number(r.penjico, 0, MAX_MONEY), heat: number(r.heat, 0, 1e12),
    day: number(r.day, 0, 1e12), month: number(r.month, 0, 1e13),
    baseline: number(r.baseline, 0, MAX_MONEY),
    pPeak: number(r.pPeak, 0, MAX_MONEY), pOff: number(r.pOff, 0, MAX_MONEY),
    opex: number(r.opex, 0, 1), inflation: number(r.inflation, -0.99, 1),
    discount: number(r.discount, -0.99, 1)
  };
}

// Cashflow convention matches updateCashflowAndSensitivity: year 1 at t=0,
// including initial capex and that year's benefit/opex.
export function scenarioCashflow(total, annual, { opex, inflation, discount }) {
  const flows = Array.from({length:10}, (_, t) => (annual - total * opex) * (1 + inflation) ** t - (t === 0 ? total : 0));
  let cumulative = 0;
  const curve = flows.map((cf,t) => (cumulative += cf / (1 + discount) ** t));
  // Solve only conventional cash flows with both signs and a bracketed root.
  let irr = null;
  if (flows[0] < 0 && flows.slice(1).every(v => v > 0)) {
    const npv = rate => flows.reduce((sum, cf, t) => sum + cf / (1 + rate) ** t, 0);
    let lo = -0.999999, hi = 1;
    while (npv(hi) > 0 && hi < 1e7) hi *= 2;
    if (npv(lo) > 0 && npv(hi) < 0) {
      for (let i=0; i<100; i++) {
        const mid = (lo + hi) / 2;
        if (npv(mid) > 0) lo = mid; else hi = mid;
      }
      irr = (lo + hi) / 2;
    }
  }
  return {curve, irr, eoy10: curve.at(-1)};
}

// Equivalent to Cold Storage K109/K113, with C99 = 0.
// annual = baseline annual electricity cost * scenario rate.
// This is an indicative cost-based CO2 equivalent, not verified avoided emissions.
export function scenarioCo2(annual, pPeak, pOff) {
  if (![annual,pPeak,pOff].every(Number.isFinite) || annual < 0 || pPeak <= pOff || pOff < 0) return null;
  const tonnes = annual / (pPeak - pOff) * (26 / 24) * REPORT_CO2_FACTOR / 1000;
  return Number.isFinite(tonnes) ? tonnes : null;
}

export function calculateReport(input) {
  const d = validateReport(input);
  // Use the calculated mass/shipping/Penjico fee as-is; round only the quoted
  // number of panels (already CEILING when enabled in the original model).
  const count = Math.round(d.count);
  const parts = {
    pins: Math.round(d.price * count),
    frame: Math.round(d.mass * FRAME_PRICE_PER_KG),
    iot: Math.round(d.iot),
    installation: Math.ceil((d.penjico + d.shipping) / 100000) * 100000
  };
  const total = Object.values(parts).reduce((a,b) => a+b,0);
  if (!Number.isSafeInteger(total) || total > MAX_MONEY || total <= 0) throw new TypeError('Invalid report total');
  const scenarios = SCENARIOS.map(rate => {
    const annual = d.baseline * rate;
    return {rate, annual, co2: scenarioCo2(annual,d.pPeak,d.pOff), payback: annual > 0 ? total / annual : null, ...scenarioCashflow(total, annual, d)};
  });
  return {...d, count, parts, total, scenarios};
}

const digits = ['không','một','hai','ba','bốn','năm','sáu','bảy','tám','chín'];
function groupThree(n, full) {
  const h = Math.floor(n/100), t = Math.floor(n/10)%10, o = n%10, out=[];
  if (h || full) out.push(digits[h], 'trăm');
  if (t === 0 && o && (h || full)) out.push('lẻ');
  if (t === 1) out.push('mười');
  if (t > 1) out.push(digits[t], 'mươi');
  if (o) out.push(o === 1 && t > 1 ? 'mốt' : o === 5 && t > 0 ? 'lăm' : digits[o]);
  return out.join(' ');
}
export function moneyWords(n) {
  if (!Number.isSafeInteger(n) || n < 0 || n > MAX_MONEY) throw new TypeError('Invalid money');
  if (!n) return 'Không đồng';
  const scales=['','nghìn','triệu','tỷ','nghìn tỷ','triệu tỷ'];
  const groups=[];
  while(n){groups.push(n%1000); n=Math.floor(n/1000);}
  const words=groups.map((v,i)=>v ? [groupThree(v,i<groups.length-1),scales[i]].filter(Boolean).join(' ') : '').reverse().filter(Boolean).join(' ');
  return words[0].toUpperCase()+words.slice(1)+' đồng';
}
