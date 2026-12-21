import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const section = (start, end) => {
  const from = html.indexOf(start);
  const to = html.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, start);
  return html.slice(from, to);
};

function harness() {
  const nodes = new Map();
  const saved = new Map();
  const ctx = vm.createContext({
    document: { getElementById(id) { if (!nodes.has(id)) nodes.set(id, {value: '', textContent: ''}); return nodes.get(id); } },
    localStorage: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) },
    showToast() {}, validateDefaultShiftHours: () => true, collectLockedValues() {},
    updateAdminTariffButtonsUI() {},
    pcmCatalogReady: true, publishedShiftHours: 5, currentClientLang: 'vi',
    STORAGE_KEY_CONFIG: 'published', STORAGE_KEY_ADMIN_DRAFT: 'draft',
    clientText: () => 'đ/kWh',
  });
  const code = section('    const DEFAULT_TARIFFS =', '    const DEFAULT_FIXED_CONFIG =') +
    section('    function formatCustomerNumber(', '    function formatCustomerMoney(') +
    section('    function applyAdminTariffPreset(', '    function loadSavedFixedConfig(') +
    section('    function syncTariffLabelsToCustomer(', 'let lastRestartBackup') +
    section('    function syncConfigToClient(', '    function resetAdminInputsToZero(') +
    `let config = { ...DEFAULT_TARIFFS.business, tariffs: normalizeTariffs(), tariffPreset: 'business', defaultShiftHours: 5 };
      function setValSafe(id, value) { document.getElementById(id).value = value; }
      function getNumSafe(id) { return Number(document.getElementById(id).value); }
      function recalcAdmin() {
        ${section("      config.pPeak = getNumSafe('adm-p-peak'", "      config.iotCost =")}
        syncTariffLabelsToCustomer();
      }
      applyAdminTariffPreset('business');`;
  vm.runInContext(code, ctx);
  return { run: code => vm.runInContext(code, ctx), nodes, saved };
}

test('default customer tariffs and Vietnamese display match Admin presets', () => {
  const {run, nodes} = harness();
  assert.equal(nodes.get('lbl-cust-peak').textContent, '5.964,2 đ/kWh');
  assert.equal(nodes.get('lbl-cust-std').textContent, '3.467,2 đ/kWh');
  assert.equal(nodes.get('lbl-cust-off').textContent, '2.109,8 đ/kWh');
  assert.equal(run("getCustomerTariff('admin_default').pPeak"), 5964.2);
  assert.equal(run("getCustomerTariff('industrial_lt6').pPeak"), 3640);
  run("currentClientLang = 'en'; syncTariffLabelsToCustomer()");
  assert.equal(nodes.get('lbl-cust-peak').textContent, '5,964.2 đ/kWh');
});

test('switching Admin presets retains each edited tariff without exposing drafts', () => {
  const {run, nodes} = harness();
  run("setValSafe('adm-p-peak', 6000); recalcAdmin(); applyAdminTariffPreset('industrial_lt6')");
  assert.equal(nodes.get('adm-p-peak').value, 3640);
  assert.equal(run("getCustomerTariff('admin_default').pPeak"), 5964.2);
  run("setValSafe('adm-p-peak', 3700); recalcAdmin(); applyAdminTariffPreset('business')");
  assert.equal(nodes.get('adm-p-peak').value, 6000);
  assert.equal(run('syncConfigToClient()'), true);
  assert.equal(run("getCustomerTariff('admin_default').pPeak"), 6000);
  assert.equal(run("getCustomerTariff('industrial_lt6').pPeak"), 3700);
  assert.equal(nodes.get('lbl-cust-peak').textContent, '6.000 đ/kWh');
  assert.equal(nodes.get('lbl-cust-industrial-peak').textContent, '3.700 đ/kWh');
  assert.ok(html.includes('const tariffOverride = getCustomerTariff(custTariffMode);'));
});

test('legacy cloud configuration migrates the active tariff only', () => {
  const {run, saved, nodes} = harness();
  saved.set('published', JSON.stringify({tariffPreset:'industrial_lt6', pPeak:4000, pStd:2000, pOff:1400}));
  run('loadPublishedTariffs(); syncTariffLabelsToCustomer()');
  assert.equal(run("getCustomerTariff('admin_default').pPeak"), 5964.2);
  assert.equal(run("getCustomerTariff('industrial_lt6').pPeak"), 4000);
  assert.equal(nodes.get('lbl-cust-peak').textContent, '5.964,2 đ/kWh');
  saved.set('published', JSON.stringify({tariffPreset:'business', pPeak:6100, pStd:3500, pOff:2200}));
  run('loadPublishedTariffs(); syncTariffLabelsToCustomer()');
  assert.equal(run("getCustomerTariff('admin_default').pPeak"), 6100);
  assert.equal(run("getCustomerTariff('industrial_lt6').pPeak"), 3640);
});

test('published tariff map survives reload and ignores invalid saved values', () => {
  const {run, saved} = harness();
  saved.set('published', JSON.stringify({tariffPreset:'industrial_lt6', tariffs:{
    business:{pPeak:5964.2,pStd:3467.2,pOff:2109.8},
    industrial_lt6:{pPeak:3800,pStd:null,pOff:-1}
  }}));
  run('loadPublishedTariffs()');
  assert.equal(run("getCustomerTariff('admin_default').pOff"), 2109.8);
  assert.equal(run("getCustomerTariff('industrial_lt6').pPeak"), 3800);
  assert.equal(run("getCustomerTariff('industrial_lt6').pStd"), 1997);
  assert.equal(run("getCustomerTariff('industrial_lt6').pOff"), 1304);
});
