/* The Worker's own HTTP calls, against a fake network: which key goes in which
 * header, the live FMCSA lookup, and the 48-hour release. Earlier tests stubbed
 * all of this away, which is how a wrong apikey header went unnoticed. */
import worker from './index.js';

let failed = 0, passed = 0;
const check = (msg, ok) => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); };

const BASE = { SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon.jwt.key',
               SUPABASE_SERVICE_KEY: 'sb_secret_abc', FMCSA_APP_TOKEN: 'app-tok' };
const FMCSA_ROW = { dot_number: '777001', legal_name: ' PREMIER TRUCKING LLC ', email_address: 'OPS@PREMIER.COM',
                    phone: '6145550100', phy_city: 'COLUMBUS', phy_state: 'OH', status_code: 'A',
                    mcs150_date: '20260303 0000' };

function net({ role = 'carrier', kept = [], fmcsa = [FMCSA_ROW], fmcsaStatus = 200 } = {}) {
  const calls = [];
  globalThis.fetch = async (url, o = {}) => {
    calls.push({ url: String(url), method: o.method || 'GET', headers: o.headers || {}, body: o.body });
    const r = (b, s = 200) => new Response(b === null ? null : JSON.stringify(b), { status: s });
    if (url.includes('/rpc/my_role')) return r(role);
    if (url.includes('/rpc/')) return r(url.includes('claim_') ? [] : 3);
    if (url.includes('data.transportation.gov')) return r(fmcsa, fmcsaStatus);
    if (url.includes('/fmcsa_census') && o.method === 'POST') return r(null, 201);
    if (url.includes('/fmcsa_census')) return r(kept);
    throw new Error('unexpected call ' + url);
  };
  return calls;
}
const ask = async (body, { token = 'user.jwt.tok', env = BASE } = {}) => {
  const res = await worker.fetch(new Request('https://site.test/api/usdot', {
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
calls = net({ kept: old(3), fmcsaStatus: 429 }); r = await ask({ usdot: 777001 });
check('an older copy is used when FMCSA is down', r.status === 200 && r.body.stale === true);
calls = net({ fmcsaStatus: 429 }); r = await ask({ usdot: 777001 });
check('no copy and FMCSA down says so, not "not found"', r.status === 503 && !('found' in r.body));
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

const tick = async (env) => { let p; await worker.scheduled({}, env, { waitUntil: (x) => { p = x; } }); await p; };
calls = net(); await tick(BASE);
check('the timer releases expired holds even with no email set up', !!to(calls, '/rpc/sweep_expired_locks'));
check('and does not try to send mail', !to(calls, '/rpc/claim_notifications'));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
