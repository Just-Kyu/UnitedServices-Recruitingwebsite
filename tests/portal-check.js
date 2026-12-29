/* Renders the driver and carrier portals against a stubbed Supabase client.
 * Proves the screens actually build from data — card markup, tier gating,
 * the 48-hour prompt, credit packs — without touching the live project. */
const { chromium } = require('playwright');
const BASE = 'http://127.0.0.1:8912';

const DRIVER_UID  = '11111111-1111-1111-1111-111111111111';
const CARRIER_UID = '22222222-2222-2222-2222-222222222222';

function stub(role, data) {
  return `(() => {
    const DATA = ${JSON.stringify(data)};
    const uid = ${JSON.stringify(role === 'driver' ? DRIVER_UID : CARRIER_UID)};
    const reply = (rows) => Promise.resolve({ data: rows, error: null });

    function q(table) {
      const api = {};
      const pass = ['select','eq','neq','gte','lte','gt','lt','in','contains','order','limit','is','not','filter','match'];
      pass.forEach(m => api[m] = () => api);
      api.maybeSingle = () => reply((DATA.tables[table] || [])[0] || null);
      api.single      = () => reply((DATA.tables[table] || [])[0] || null);
      api.insert = (r) => { const o = Object.assign({ id: 'new-row' }, r); (DATA.tables[table] = DATA.tables[table] || []).push(o); return Object.assign({}, api, { select: () => api }); };
      api.update = (r) => { Object.assign((DATA.tables[table] || [{}])[0] || {}, r); return Object.assign({}, api, { select: () => api }); };
      api.then = (res, rej) => reply(DATA.tables[table] || []).then(res, rej);
      return api;
    }

    window.supabase = {
      createClient: () => ({
        auth: {
          getSession: () => Promise.resolve({ data: { session: { user: { id: uid, email: 'test@example.com' }, access_token: 'stub' } } }),
          signOut: () => Promise.resolve({}),
          signInWithPassword: () => Promise.resolve({ data: {}, error: null }),
          signUp: () => Promise.resolve({ data: {}, error: null }),
          resetPasswordForEmail: () => Promise.resolve({})
        },
        from: q,
        rpc: (fn) => reply(DATA.rpc[fn] === undefined ? [] : DATA.rpc[fn])
      })
    };
  })();`;
}

const DRIVER_DATA = {
  tables: {
    profiles: [{ id: DRIVER_UID, role: 'driver' }],
    driver_profiles: [{
      id: 'dddd', user_id: DRIVER_UID, first_name: 'John', last_name: 'Driver',
      full_name: 'John Driver', phone: '+1-555-0100', email: 'john@example.com',
      city: 'Columbus', state: 'OH', years_exp: 3, exp_months: 38, cdl_class: 'A',
      category: 'company_driver', categories: ['company_driver'], terms_version: '2026-12-28.2',
      terms_accepted_at: '2026-12-28T10:00:00Z', email_alerts: true, equipment: ['Dry Van', 'Reefer'], routes: ['OTR'],
      endorsements: ['Hazmat'], sap_status: false, desired_pay: '$0.65/mi',
      available_from: '2027-01-15', is_published: true, is_paused: false,
      last_active_at: new Date().toISOString()
    }],
    price_table: [
      { category: 'sap', label: 'SAP', credits: 30 },
      { category: 'no_experience', label: 'No experience', credits: 30 },
      { category: 'local', label: 'Local', credits: 30 },
      { category: 'company_driver', label: 'Company driver, 2+ years', credits: 60 },
      { category: 'lease', label: 'Lease operator', credits: 75 },
      { category: 'owner_operator', label: 'Owner-operator', credits: 100 }
    ],
    contact_unlocks: [],
    my_cdl_requests: [
      { id: 'r1', status: 'pending', requested_at: new Date(Date.now() - 36e5).toISOString(),
        carrier_name: 'SKETCHY HAULING LLC', carrier_dba: null, carrier_usdot: 333333,
        carrier_city: 'Dallas', carrier_state: 'TX', carrier_verified: false,
        consent_text: 'I consent that SKETCHY HAULING LLC can use my CDL to check my Background and MVR history.' },
      { id: 'r2', status: 'approved', requested_at: new Date(Date.now() - 864e5).toISOString(),
        expires_at: new Date(Date.now() + 25 * 864e5).toISOString(),
        carrier_name: 'CARRIER A LLC', carrier_dba: 'Carrier A Freight', carrier_usdot: 111111,
        carrier_city: 'Columbus', carrier_state: 'OH', carrier_verified: true,
        consent_text: 'I consent that CARRIER A LLC can use my CDL to check my Background and MVR history.' }
    ]
  },
  rpc: {
    get_my_cdl: [{ cdl_number: 'OH-D1234567', dob: '1988-04-12', issue_date: '2021-03-01',
                   expiry_date: '2029-03-01', issue_state: 'OH' }],
    my_settings: [{ user_id: DRIVER_UID, login_email: 'test@example.com', alert_email: null, sends_to: 'john@example.com', email_alerts: true }],
    set_email_alerts: null,
    touch_last_active: null
  }
};

const CARRIER_DATA = {
  tables: {
    profiles: [{ id: CARRIER_UID, role: 'carrier' }],
    carriers: [{ id: 'cccc', usdot: 111111, legal_name: 'CARRIER A LLC', dba_name: null,
                 city: 'Columbus', state: 'OH', status: 'verified', credits: 140, is_blocked: false }],
    driver_search: [
      { id: 'd1', first_name: 'John', last_name: 'D.', city: 'Columbus', state: 'OH', years_exp: 3, cdl_class: 'A',
        equipment: ['Dry Van', 'Reefer'], routes: ['OTR'], endorsements: ['Hazmat'],
        category: 'company_driver', sap_status: false, desired_pay: '$0.65/mi',
        available_from: '2027-01-15', last_active_at: new Date(Date.now() - 2 * 36e5).toISOString(),
        in_contact: false },
      { id: 'd2', city: 'Tulsa', state: 'OK', years_exp: 1.5, cdl_class: 'A',
        equipment: ['Flatbed'], routes: ['Regional'], endorsements: [],
        category: 'sap', categories: ['sap', 'local'], exp_months: 18, sap_status: true, desired_pay: '$0.58/mi',
        available_from: null, last_active_at: new Date(Date.now() - 3 * 864e5).toISOString(),
        in_contact: false },
      { id: 'd3', city: 'Dallas', state: 'TX', years_exp: 8, cdl_class: 'A',
        equipment: ['Power Only'], routes: ['OTR'], endorsements: ['Tanker', 'Doubles/Triples'],
        category: 'owner_operator', sap_status: false, desired_pay: '88% of linehaul',
        available_from: null, last_active_at: new Date(Date.now() - 36e5).toISOString(),
        in_contact: true }
    ],
    cdl_requests: [
      { id: 'q1', driver_id: 'd1', status: 'approved',
        requested_at: new Date(Date.now() - 2 * 864e5).toISOString(),
        expires_at: new Date(Date.now() + 28 * 864e5).toISOString(),
        consent_text: 'I consent that CARRIER A LLC can use my CDL to check my Background and MVR history.' },
      { id: 'q2', driver_id: 'd2', status: 'pending',
        requested_at: new Date(Date.now() - 4 * 36e5).toISOString() }
    ],
    contact_unlocks: [
      { id: 'u1', driver_id: 'd1', credits_spent: 60, status: 'active',
        unlocked_at: new Date(Date.now() - 6 * 36e5).toISOString(),
        prompt_due_at: new Date(Date.now() + 42 * 36e5).toISOString(),
        contact_confirmed_at: null, lock_expires_at: null }
    ],
    credit_packs: [
      { id: 'starter_60', credits: 60, price_cents: 3000, is_starter: true, is_active: true, sort: 0 },
      { id: 'pack_50', credits: 50, price_cents: 4900, is_starter: false, is_active: true, sort: 1 },
      { id: 'pack_100', credits: 100, price_cents: 9600, is_starter: false, is_active: true, sort: 2 },
      { id: 'pack_200', credits: 200, price_cents: 18800, is_starter: false, is_active: true, sort: 3 },
      { id: 'pack_500', credits: 500, price_cents: 45000, is_starter: false, is_active: true, sort: 5 }
    ],
    credit_ledger: [
      { id: 'l1', delta: -60, balance_after: 140, reason: 'unlock', created_at: new Date(Date.now() - 6 * 36e5).toISOString() },
      { id: 'l2', delta: 200, balance_after: 200, reason: 'pack_purchase', created_at: new Date(Date.now() - 9 * 864e5).toISOString() }
    ]
  },
  rpc: {
    my_settings: [{ user_id: CARRIER_UID, login_email: 'test@example.com', alert_email: 'dispatch@example.com', sends_to: 'dispatch@example.com', email_alerts: false }],
    category_supply: [
      { category: 'sap', label: 'SAP', credits: 30, available: 4 },
      { category: 'no_experience', label: 'No experience', credits: 30, available: 0 },
      { category: 'local', label: 'Local', credits: 30, available: 2 },
      { category: 'company_driver', label: 'Company driver, 2+ years', credits: 60, available: 11 },
      { category: 'lease', label: 'Lease operator', credits: 75, available: 1 },
      { category: 'owner_operator', label: 'Owner-operator', credits: 100, available: 3 }
    ],
    get_driver_cdl: [{ first_name: 'John', last_name: 'Driver', cdl_number: 'OH-D1234567',
                       dob: '1988-04-12', issue_date: '2021-03-01', expiry_date: '2029-03-01',
                       issue_state: 'OH' }],
    get_driver_contact: [{ full_name: 'John Driver', phone: '+1-555-0100',
                           email: 'john@example.com', city: 'Columbus', state: 'OH' }]
  }
};

(async () => {
  const browser = await chromium.launch();
  let fails = 0;

  async function run(label, path, data, role, steps) {
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 1500 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push('JS: ' + e.message));
    page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });

    // The real supabase-js CDN script would overwrite window.supabase and
    // undo the stub, so keep it off the page entirely.
    await page.route('**/supabase-js@2/**', route => route.fulfill({
      status: 200, contentType: 'application/javascript', body: '/* stubbed out */'
    }));
    await page.addInitScript(stub(role, data));
    await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(700);

    const out = await steps(page);
    const ok = errs.length === 0 && out.every(o => o.ok);
    if (!ok) fails++;

    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
    out.forEach(o => console.log(`      ${o.ok ? '+' : '!'} ${o.msg}`));
    errs.forEach(e => console.log('      ! ' + e.slice(0, 180)));
    await ctx.close();
    return page;
  }

  // ───────── driver ─────────
  await run('driver portal', '/app/driver.html', DRIVER_DATA, 'driver', async (page) => {
    const r = [];
    const firstName = await page.inputValue('#p-first');
    r.push({ ok: firstName === 'John', msg: `profile loaded (first name "${firstName}")` });

    const eqChecked = await page.$$eval('#p-equipment input:checked', n => n.map(x => x.value));
    r.push({ ok: eqChecked.includes('Dry Van') && eqChecked.includes('Reefer'),
             msg: `equipment chips restored: ${eqChecked.join(', ')}` });

    const typed = [await page.inputValue('#p-exp-y'), await page.inputValue('#p-exp-m')].join(' years ');
    r.push({ ok: typed === '3 years 2', msg: `38 months shown as ${typed} months` });

    await page.click('#p-category .chip:has(input[value="local"])');
    await page.check('#p-sap');
    const cats = await page.$$eval('#p-category input:checked', n => n.map(x => x.value));
    r.push({ ok: cats.join() === 'sap,local,company_driver', msg: `several categories, and the SAP box ticks the SAP one (${cats.join(', ')})` });

    const preview = await page.textContent('#preview');
    r.push({ ok: /3 yr 2 mo/.test(preview) && /SAP/.test(preview) && /John D\./.test(preview) && !/John Driver|0100|john@/.test(preview),
             msg: 'preview follows the form: name shown, phone and email not' });

    const body = await page.textContent('#f-profile');
    const terms = await page.$eval('#f-profile a[href$="terms.html"]', a => a.target);
    r.push({ ok: !/Conestoga|Hotshot|CDL class|TWIC|Doubles/.test(body) && terms === '_blank',
             msg: 'retired choices are gone, and the terms open in a new tab' });

    const under = await page.$eval('#p-alerts', (a) => !!(a.compareDocumentPosition(document.querySelector('#p-save')) & 4));
    r.push({ ok: under, msg: 'the email box comes before Save' });

    const was = await page.getAttribute('html', 'data-theme');
    await page.click('#theme-btn');
    await page.waitForFunction((w) => document.documentElement.dataset.theme !== w, was);
    const now = await page.getAttribute('html', 'data-theme');
    r.push({ ok: await page.evaluate(() => localStorage.getItem('usr-theme')) === now &&
                 await page.getAttribute('#theme-btn', 'aria-checked') === String(now === 'dark'),
             msg: `day and night switch works and is remembered (${was} to ${now})` });

    const tall = await page.$$eval('#theme-btn, #app-bar-who .tag', (l) => l.map((e) => e.getBoundingClientRect().height));
    r.push({ ok: tall.length === 2 && Math.abs(tall[0] - tall[1]) < .5, msg: `switch is as tall as the badge beside it (${tall.map((n) => n.toFixed(1)).join(', ')})` });

    const pubLabel = await page.textContent('#p-publish');
    r.push({ ok: /Unpublish/.test(pubLabel), msg: `publish button reflects live state ("${pubLabel.trim()}")` });

    const strip = await page.textContent('#status-strip');
    r.push({ ok: /on the board/i.test(strip), msg: 'status strip says published' });

    await page.click('[data-panel="cdl"]');
    await page.waitForTimeout(250);
    const cdlNum = await page.inputValue('#c-number');
    r.push({ ok: cdlNum === 'OH-D1234567', msg: `CDL vault decrypted into the form (${cdlNum})` });

    await page.click('[data-panel="requests"]');
    await page.waitForTimeout(400);
    const reqText = await page.textContent('#req-list');
    r.push({ ok: /SKETCHY HAULING LLC/.test(reqText), msg: 'pending request shows the carrier name' });
    r.push({ ok: /Not verified/.test(reqText), msg: 'unverified carrier is flagged to the driver' });
    r.push({ ok: /I consent that SKETCHY HAULING LLC can use my CDL/.test(reqText),
             msg: 'consent sentence names that carrier' });

    const approveDisabled = await page.getAttribute('[data-approve="r1"]', 'disabled');
    r.push({ ok: approveDisabled !== null, msg: 'Approve is disabled until the box is ticked' });

    await page.check('[data-consent="r1"]');
    await page.waitForTimeout(150);
    const nowEnabled = await page.getAttribute('[data-approve="r1"]', 'disabled');
    r.push({ ok: nowEnabled === null, msg: 'ticking the box enables Approve' });

    const pip = await page.textContent('.tab[data-panel="requests"] .pip').catch(() => null);
    r.push({ ok: pip === '1', msg: `tab badge counts pending (${pip})` });

    await page.screenshot({ path: 'driver-requests.png', fullPage: true });

    await page.click('.tab[data-panel="settings"]');
    await page.waitForFunction(() => document.querySelector('#s-to').textContent);
    r.push({ ok: await page.textContent('#s-to') === 'john@example.com' && await page.isChecked('#s-alerts') && await page.isHidden('#s-clear'),
             msg: 'settings show where alerts go' });
    await page.uncheck('#s-alerts');
    await page.waitForFunction(() => /are off/.test(document.querySelector('#s-alerts-msg').textContent));
    r.push({ ok: !(await page.isChecked('#p-alerts')), msg: 'and the box on the profile follows the one in settings' });
    return r;
  });

  // ───────── carrier ─────────
  await run('carrier portal', '/app/carrier.html', CARRIER_DATA, 'carrier', async (page) => {
    const r = [];
    const hidden = await page.getAttribute('#portal', 'hidden');
    r.push({ ok: hidden === null, msg: 'portal shown (carrier account exists)' });

    const supply = await page.textContent('#supply');
    const counts = await page.$$eval('#supply .pc', n => n.map(x => x.textContent));
    r.push({ ok: /High demand/.test(supply) && counts.join(',') === '4,0,2,11,1,3',
             msg: `live counts per category (${counts.join(', ')}) with the SAP demand label` });

    const results = await page.textContent('#results');
    r.push({ ok: /Columbus, OH/.test(results), msg: 'driver cards render from driver_search' });
    r.push({ ok: /1 yr 6 mo/.test(results), msg: 'experience shown in years and months' });
    r.push({ ok: /In contact with another carrier/.test(results),
             msg: 'locked driver shows no Request button' });
    r.push({ ok: /John D\./.test(results) && !/John Driver|555-0100|john@example/.test(results),
             msg: 'a confirmed company sees the name, and no phone or email' });

    const bal = await page.textContent('#bal-n');
    r.push({ ok: bal === '140', msg: `credit balance (${bal})` });

    await page.click('[data-panel="requests"]');
    await page.waitForTimeout(400);
    const reqs = await page.textContent('#req-list');
    r.push({ ok: /Checks passed — unlock contact · 60 credits/.test(reqs),
             msg: 'approved request offers the unlock at the category price' });
    r.push({ ok: /Waiting on driver/.test(reqs), msg: 'pending request shows as waiting' });

    await page.click('[data-cdl="d1"]');
    await page.waitForTimeout(400);
    const cdlBox = await page.textContent('#cdl-d1');
    r.push({ ok: /OH-D1234567/.test(cdlBox) && /John/.test(cdlBox),
             msg: 'tier 2 reveals name + licence (what PSP needs)' });
    r.push({ ok: /FCRA/.test(cdlBox), msg: 'FCRA duty is stated to the carrier' });

    await page.click('[data-panel="contacts"]');
    await page.waitForTimeout(500);
    const con = await page.textContent('#contact-list');
    r.push({ ok: /\+1-555-0100/.test(con), msg: 'tier 3 shows the phone number' });
    r.push({ ok: /Did you contact this driver\?/.test(con), msg: '48-hour prompt is present' });
    r.push({ ok: /may release their “in contact” flag/.test(con) && /apply for other jobs/.test(con),
             msg: 'prompt carries the exact warning wording' });
    r.push({ ok: /left to answer|hours left/.test(con), msg: 'countdown shown' });

    await page.screenshot({ path: 'carrier-contacts.png', fullPage: true });

    await page.click('.tab[data-panel="settings"]');
    await page.waitForFunction(() => document.querySelector('#s-to').textContent);
    r.push({ ok: await page.textContent('#s-to') === 'dispatch@example.com' && !(await page.isChecked('#s-alerts')) && await page.isVisible('#s-clear'),
             msg: 'settings show the connected email and the saved choice' });

    await page.click('[data-panel="credits"]');
    await page.waitForTimeout(400);
    const credits = await page.textContent('#panel-credits');
    r.push({ ok: !/First order/.test(credits),
             msg: 'starter pack correctly hidden (this carrier already bought one)' });
    r.push({ ok: /10% off/.test(credits), msg: '500 pack caps at 10% off' });

    // What the page sends to /api/checkout is the whole security question for
    // this flow: an amount from the browser is an amount anyone can choose.
    let sentBody = null, sentAuth = null;
    await page.route('**/api/checkout', async (route) => {
      sentBody = route.request().postData();
      sentAuth = route.request().headers()['authorization'];
      await route.fulfill({ status: 200, contentType: 'application/json',
        body: JSON.stringify({ ok: true, url: '/privacy.html?stripe=stub' }) });
    });

    await page.click('[data-pack="pack_100"]');
    let navigated = true;
    await page.waitForURL('**stripe=stub**', { timeout: 6000 }).catch(() => { navigated = false; });

    const body = sentBody ? JSON.parse(sentBody) : {};
    r.push({ ok: body.pack_id === 'pack_100', msg: `checkout sends the pack id (${body.pack_id})` });
    r.push({ ok: Object.keys(body).length === 1,
             msg: `and nothing else — no price, no credits (keys: ${Object.keys(body).join(', ') || 'none'})` });
    r.push({ ok: !/price|amount|cents|credits/i.test(sentBody || ''),
             msg: 'no amount field anywhere in the request body' });
    r.push({ ok: /^Bearer /.test(sentAuth || ''), msg: 'the access token is attached' });
    r.push({ ok: navigated && page.url().includes('stripe=stub'),
             msg: 'the browser is sent to the URL Stripe returned' });

    await page.screenshot({ path: 'carrier-credits.png', fullPage: true });
    return r;
  });

  // ───────── carrier with no account: onboarding ─────────
  const EMPTY = JSON.parse(JSON.stringify(CARRIER_DATA));
  EMPTY.tables.carriers = [];
  EMPTY.rpc.usdot_email = 'jerry@example.com';
  EMPTY.rpc.lookup_usdot = [{ usdot: 3747575, legal_name: 'KINGDOM MINDED ENTERPRISES LLC',
    dba_name: null, city: 'Antioch', state: 'TN', status: 'ACTIVE',
    has_email: true, masked_email: 'j***@e***.com', already_registered: false }];

  await run('carrier onboarding', '/app/carrier.html', EMPTY, 'carrier', async (page) => {
    const r = [];
    const onb = await page.getAttribute('#onboard', 'hidden');
    r.push({ ok: onb === null, msg: 'onboarding shown when no carrier account' });

    let asked = null, tok = null;
    await page.route('**/api/usdot', route => {
      asked = route.request().postData(); tok = route.request().headers()['authorization'];
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"found":true}' });
    });
    await page.fill('#o-usdot', '3747575');
    await page.click('#o-look');
    await page.waitForTimeout(500);
    const found = await page.textContent('#o-found');
    r.push({ ok: /KINGDOM MINDED ENTERPRISES LLC/.test(found), msg: 'census identity shown' });
    r.push({ ok: /jerry@example\.com/.test(found) && /Registering sends nothing/.test(found), msg: 'whole verification address shown, and that registering emails nobody' });
    r.push({ ok: /This is us — register/.test(found), msg: 'register action offered' });
    r.push({ ok: asked === '{"usdot":3747575}' && /^Bearer ./.test(tok || ''),
             msg: 'FMCSA is asked live, with the number and the session only' });
    await page.screenshot({ path: 'carrier-onboarding.png', fullPage: true });
    return r;
  });

  // ───────── the number is not on file: say which of the two reasons it is ─────────
  const NONE = JSON.parse(JSON.stringify(EMPTY));
  NONE.rpc.lookup_usdot = [];
  await run('USDOT not found vs FMCSA down', '/app/carrier.html', NONE, 'carrier', async (page) => {
    const r = [];
    await page.route('**/api/usdot', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '{"found":false}' }));
    const look = async () => {
      await page.fill('#o-usdot', '99');
      await page.click('#o-look');
      await page.waitForTimeout(400);
      return page.textContent('#o-found');
    };
    r.push({ ok: /FMCSA has no carrier with USDOT 99/.test(await look()), msg: 'a wrong number is called wrong' });
    await page.evaluate(() => { window.fetch = () => Promise.resolve(new Response('{}', { status: 503 })); });
    const t = await look();
    r.push({ ok: /could not reach FMCSA/.test(t) && !/has no carrier/.test(t),
             msg: 'an outage is not blamed on the carrier' });
    r.push({ ok: /Register anyway/.test(t), msg: 'and the phone route stays open' });
    await page.evaluate(() => { window.fetch = () => Promise.reject(new TypeError('Failed to fetch')); });
    const off = await look() + await page.textContent('#usdot-msg');
    r.push({ ok: /could not reach our website/.test(off) && !/FMCSA/.test(off) && !/Register anyway/.test(off),
             msg: 'a blocked connection is not blamed on FMCSA' });
    return r;
  });

  // ───────── the refund claim on a paid contact ─────────
  const REF = JSON.parse(JSON.stringify(CARRIER_DATA));
  REF.rpc.refund_eligibility = [{ can_claim: true, needs_review: true, credits: 60,
    reason: 'You answered that you did contact this driver, so support will review this one.' }];
  await run('refund claim that needs review', '/app/carrier.html', REF, 'carrier', async (page) => {
    await page.click('.tab[data-panel="contacts"]');
    await page.waitForTimeout(400);
    const t = await page.textContent('#refund-u1');
    await page.screenshot({ path: 'carrier-contacts.png', fullPage: true });
    return [{ ok: /Claim 60 back/.test(t), msg: 'the claim is offered with the amount' },
            { ok: /Expect a response in 1-2 work days/.test(t), msg: 'and says how long support takes' }];
  });

  await browser.close();
  console.log(fails === 0 ? '\nAll portal checks passed.' : `\n${fails} screen(s) failed.`);
  process.exit(fails === 0 ? 0 : 1);
})();
