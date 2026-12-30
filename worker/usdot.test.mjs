/* The API's own HTTP calls, against a fake network: which key goes in which
 * header, the live FMCSA lookup, and the entry point Cloudflare Pages runs. Earlier tests stubbed
 * all of this away, which is how a wrong apikey header went unnoticed. */
import { api } from './index.js';
import { onRequest } from '../functions/api/[[path]].js';

let failed = 0, passed = 0;
const check = (msg, ok) => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); };

const BASE = { SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon.jwt.key',
               SUPABASE_SERVICE_KEY: 'sb_secret_abc', FMCSA_APP_TOKEN: 'app-tok' };
const FMCSA_ROW = { dot_number: '777001', legal_name: ' PREMIER TRUCKING LLC ', email_address: 'OPS@PREMIER.COM',
                    phone: '6145550100', phy_city: 'COLUMBUS', phy_state: 'OH', status_code: 'A',
                    mcs150_date: '20260303 0000' };

function net({ role = 'carrier', kept = [], fmcsa = [FMCSA_ROW], fmcsaStatus = 200,
               backup = [], backupStatus = 200 } = {}) {
  const calls = [];
  globalThis.fetch = async (url, o = {}) => {
    calls.push({ url: String(url), method: o.method || 'GET', headers: o.headers || {}, body: o.body });
    const r = (b, s = 200) => new Response(b === null ? null : JSON.stringify(b), { status: s });
    if (url.includes('/rpc/my_role')) return r(role);
    if (url.includes('/rpc/')) return r(url.includes('claim_') ? [] : 3);
    if (url.includes('kjg3-diqy')) return r(backup, backupStatus);
    if (url.includes('data.transportation.gov')) return r(fmcsa, fmcsaStatus);
    if (url.includes('/fmcsa_census') && o.method === 'POST') return r(null, 201);
    if (url.includes('/fmcsa_census')) return r(kept);
    throw new Error('unexpected call ' + url);
  };
  return calls;
}
const ask = async (body, { token = 'user.jwt.tok', env = BASE } = {}) => {
  const res = await api(new Request('https://site.test/api/usdot', {
    method: 'POST', headers: token ? { Authorization: 'Bearer ' + token } : {}, body: JSON.stringify(body)
  }), env);
  return { status: res.status, body: await res.json() };
};
const to = (calls, s, m) => calls.find(c => c.url.includes(s) && (!m || c.method === m));
const old = (days) => [{ synced_at: new Date(Date.now() - days * 864e5).toISOString() }];

console.log = ((log) => (...a) => /^(PASS|FAIL|\n|\d)/.test(String(a[0])) && log(...a))(console.log);

let calls = net(), r = await ask({ usdot: 777001 });
check('a carrier can look up a USDOT', r.status === 200 && r.body.found === true);
const who = to(calls, '/rpc/my_role');
check('the user token is sent as Authorization', who.headers.Authorization === 'Bearer user.jwt.tok');
check('and the project key, not the user token, as apikey', who.headers.apikey === 'anon.jwt.key');
const save = to(calls, '/fmcsa_census', 'POST'), row = JSON.parse(save.body);
check('the service key is sent as apikey', save.headers.apikey === 'sb_secret_abc');
check('an sb_secret_ key is never sent as Authorization', !('Authorization' in save.headers));
check('the FMCSA row is mapped and tidied', row.usdot === 777001 && row.legal_name === 'PREMIER TRUCKING LLC'
  && row.email === 'ops@premier.com' && row.status === 'Active' && row.mcs150_date === '2026-03-03' && row.dba_name === null);
check('the email address never reaches the browser', !/premier/i.test(JSON.stringify(r.body)));
const out = to(calls, 'data.transportation.gov');
check('only the USDOT goes to FMCSA', /dot_number=777001&/.test(out.url) && !JSON.stringify(out).includes('user.jwt'));
check('with the app token when one is set', out.headers['X-App-Token'] === 'app-tok');

calls = net(); await ask({ usdot: 777001 }, { env: { ...BASE, SUPABASE_SERVICE_KEY: 'legacy.jwt.service' } });
check('a legacy service key still goes in both headers',
  to(calls, '/fmcsa_census', 'POST').headers.Authorization === 'Bearer legacy.jwt.service');

calls = net({ kept: old(0.5) }); r = await ask({ usdot: 777001 });
check('a copy under a day old is reused', r.body.found && !to(calls, 'data.transportation.gov'));
calls = net({ kept: [{ ...old(0.5)[0], status: 'Inactive' }] }); r = await ask({ usdot: 777001 });
check('unless it says inactive: that is asked again', r.body.found && !!to(calls, 'data.transportation.gov'));
calls = net({ kept: old(3), fmcsaStatus: 429 }); r = await ask({ usdot: 777001 });
check('an older copy is used when FMCSA is down', r.status === 200 && r.body.stale === true);
calls = net({ fmcsaStatus: 429 }); r = await ask({ usdot: 777001 });
check('no copy and FMCSA down says so, not "not found"', r.status === 503 && !('found' in r.body));
const BACKUP_ROW = { dot_number: '777001', legal_name: 'PREMIER TRUCKING LLC', email_address: 'Ops@Premier.com',
                     telephone: '(614) 555-0100', phy_city: 'COLUMBUS', phy_state: 'OH', mcs150_date: '03-MAR-26' };
calls = net({ fmcsaStatus: 429, backup: [BACKUP_ROW] }); r = await ask({ usdot: 777001 });
const spare = JSON.parse(to(calls, '/fmcsa_census', 'POST').body);
check('when the main file refuses, the safety census answers', r.status === 200 && r.body.found === true);
check('and its different columns are mapped', spare.email === 'ops@premier.com' && spare.phone === '(614) 555-0100'
  && spare.mcs150_date === '2026-03-03' && spare.status === null);
calls = net({ fmcsaStatus: 429, backup: [{ ...BACKUP_ROW, mcs150_date: '31-DEC-98' }] }); await ask({ usdot: 777001 });
check('a two-digit year from last century stays there',
  JSON.parse(to(calls, '/fmcsa_census', 'POST').body).mcs150_date === '1998-12-31');
calls = net({ backup: [{ ...BACKUP_ROW, email_address: 'old@premier.com' }] }); await ask({ usdot: 777001 });
check('the main file wins when both answer', JSON.parse(to(calls, '/fmcsa_census', 'POST').body).email === 'ops@premier.com');
calls = net({ kept: old(3), fmcsaStatus: 429, backup: [BACKUP_ROW] }); r = await ask({ usdot: 777001 });
check('a copy we hold is not overwritten from the backup', r.body.stale === true && !to(calls, '/fmcsa_census', 'POST'));
calls = net({ fmcsaStatus: 429, backupStatus: 429 }); r = await ask({ usdot: 777001 });
check('both refusing is "not answering"', r.status === 503 && !('found' in r.body));

calls = net({ fmcsa: [] }); r = await ask({ usdot: 5 });
check('an unknown USDOT is found:false and nothing is saved', r.body.found === false && !to(calls, '/fmcsa_census', 'POST'));
calls = net({ fmcsa: [{ ...FMCSA_ROW, email_address: 'none' }] }); await ask({ usdot: 777001 });
check('junk in the email field is stored as no email', JSON.parse(to(calls, '/fmcsa_census', 'POST').body).email === null);

calls = net(); r = await ask({ usdot: 1 }, { token: '' });
check('signed out is refused before any call', r.status === 401 && calls.length === 0);
calls = net({ role: 'driver' }); r = await ask({ usdot: 1 });
check('a driver account is refused', r.status === 403 && !to(calls, 'data.transportation.gov'));
for (const bad of ['1 or 1=1', -4, 0, 1.5, null, 1e12]) {
  calls = net(); r = await ask({ usdot: bad });
  check(`bad USDOT ${JSON.stringify(bad)} is refused`, r.status === 400 && !to(calls, 'data.transportation.gov'));
}

/* What Cloudflare Pages actually runs, with nothing set in the dashboard yet. */
const page = async (path, o = {}, env = {}) => {
  const res = await onRequest({ request: new Request('https://site.test' + path, o), env });
  return { status: res.status, body: await res.json() };
};
calls = net();
r = await page('/api/checkout');
check('Pages reaches the API', r.status === 405 && r.body.error === 'POST only');
r = await page('/api/nope');
check('an unknown /api/ path is a JSON 404', r.status === 404 && r.body.error === 'Not found');
r = await page('/api/usdot', { method: 'POST' });
check('only the secret is reported missing; public settings are built in',
  r.status === 503 && /missing SUPABASE_SERVICE_KEY\)/.test(r.body.error));
r = await page('/api/drain-notifications', { method: 'POST' }, { CRON_SECRET: 'right' });
check('the email timer is refused without its secret', r.status === 401);
r = await page('/api/drain-notifications', { method: 'POST', headers: { Authorization: 'Bearer right' } },
  { CRON_SECRET: 'right', SUPABASE_SERVICE_KEY: 'sb_secret_abc', RESEND_API_KEY: 'x' });
check('and runs with it', r.status === 200 && !!to(calls, '/rpc/claim_notifications'));
check('a full batch stays under 50 outside calls',
  3 + 2 * JSON.parse(to(calls, '/rpc/claim_notifications').body).p_limit <= 50);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
