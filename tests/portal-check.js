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
    company_cards: [{ carrier_id: 'cccc', legal_name: 'CARRIER A LLC', usdot: 111111, city: 'Columbus', state: 'OH', verified: true,
      about: 'Family company since 1998.', categories: ['company_driver'], equipment: ['Reefer'], routes: ['OTR'], hiring_states: ['OH', 'PA'],
      truck: 'Freightliner Cascadia', truck_year: 2024, fleet_size: 40, pay: '$0.65 to $0.72 a mile', home_time: 'Every weekend', benefits: ['401(k)'] }],
    my_cdl_requests: [
      { id: 'r1', carrier_id: 'cccc', offer_id: 'o1', status: 'pending', requested_at: new Date(Date.now() - 36e5).toISOString(),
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
    my_views: { week: 12, days: [0, 2, 1, 4, 0, 3, 5] },
    offers_for_me: [
      { id: 'o1', carrier_id: 'cccc', title: 'Reefer OTR, home every weekend', company: 'CARRIER A LLC', usdot: 111111, verified: true,
        category: 'company_driver', category_label: 'Company driver, 2+ years', equipment: 'Reefer', route: 'OTR', min_exp_months: 24, states: [],
        pay: '$0.68 a mile', home_time: 'Every weekend', truck: 'Freightliner Cascadia', truck_year: 2024, accepts_sap: true, hazmat: false,
        details: null, created_at: new Date(Date.now() - 5 * 36e5).toISOString(), fit: { score: 10, no: [] }, interested: false },
      { id: 'o2', carrier_id: 'eeee', title: 'Flatbed regional', company: 'SKETCHY HAULING LLC', usdot: 333333, verified: false,
        category: 'local', category_label: 'Local', equipment: 'Flatbed', route: 'Regional', min_exp_months: 60, states: ['TX'],
        pay: null, home_time: null, truck: null, truck_year: null, accepts_sap: false, hazmat: false, details: 'Tarps provided.',
        created_at: new Date(Date.now() - 50 * 36e5).toISOString(), fit: { score: 2, no: ['Looking for: Local', 'Equipment: Flatbed', 'Needs 5+ years of experience', 'Route: Regional', 'Hires in TX'] }, interested: true }
    ],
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
                 city: 'Columbus', state: 'OH', status: 'verified', credits: 140, is_blocked: false, terms_version: '2026-12-28.2' }],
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
        in_contact: true },
      { id: 'd4', first_name: 'Maria', last_name: 'L.', city: 'Atlanta', state: 'GA', years_exp: 4.2, exp_months: 50, cdl_class: 'A',
        equipment: ['Reefer', 'Tanker'], routes: ['OTR'], endorsements: [], category: 'company_driver', categories: ['company_driver'],
        sap_status: false, desired_pay: '$0.70/mi', availability: 'now', available_from: null, published_at: new Date(Date.now() - 864e5).toISOString(),
        last_active_at: new Date(Date.now() - 6e5).toISOString(), in_contact: false }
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
    carrier_offers: [
      { id: 'o1', carrier_id: 'cccc', title: 'Reefer OTR, home every weekend', category: 'company_driver', equipment: 'Reefer', route: 'OTR',
        min_exp_months: 24, states: [], pay: '$0.68 a mile', home_time: 'Every weekend', truck: 'Freightliner Cascadia', truck_year: 2024,
        accepts_sap: true, hazmat: false, details: null, is_open: true, created_at: new Date(Date.now() - 50 * 36e5).toISOString() }
    ],
    offer_interest: [{ id: 'i1', offer_id: 'o1', driver_id: 'd4', created_at: new Date(Date.now() - 36e5).toISOString() }],
    carrier_profiles: [{ carrier_id: 'cccc', about: 'Family company since 1998. We haul groceries for three big chains, so the freight never stops.', categories: ['company_driver', 'sap'], equipment: ['Reefer'], routes: ['OTR', 'Regional'],
      hiring_states: ['OH', 'PA'], truck: 'Freightliner Cascadia', truck_year: 2024, fleet_size: 40, pay: '$0.65 to $0.72 a mile', home_time: 'Every weekend', benefits: ['Health insurance', '401(k)', 'Weekly pay'] }],
    saved_searches: [{ id: 's1', name: 'SAP, in Ohio', filters: { state: 'OH', sap: '1' } }],
    messages: [
      { id: 'm2', unlock_id: 'u1', from_driver: true, body: 'Yes, still looking. Can you call me after 5?', created_at: new Date(Date.now() - 2 * 6e5).toISOString(), read_at: null },
      { id: 'm1', unlock_id: 'u1', from_driver: false, body: 'Hello John, are you still looking? We have a 2024 Cascadia ready.', created_at: new Date(Date.now() - 4 * 6e5).toISOString(), read_at: new Date().toISOString() }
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
    drivers_by_state: { OH: 4, TX: 9, OK: 1, GA: 3, PA: 2, IL: 1, FL: 2 },
    fit_for_offer: { d1: { score: 9, no: ['Hires in PA'] }, d2: { score: 5, no: ['Equipment: Reefer', 'Needs 2+ years of experience', 'Route: OTR'] }, d3: { score: 6, no: ['Looking for: Company driver, 2+ years', 'Equipment: Reefer'] }, d4: { score: 10, no: [] } },
    my_chats: [{ id: 'u1', driver_id: 'd1', carrier_id: 'cccc', closed: false, name: 'John Driver', place: 'Columbus, OH', last: 'Yes, still looking. Can you call me after 5?', at: new Date(Date.now() - 2 * 6e5).toISOString(), mine: false, unread: 1 }],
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
    r.push({ ok: /Good (morning|afternoon|evening), John/.test(await page.textContent('#st-hello')) && await page.isVisible('#panel-start'), msg: 'opens on the start screen and greets by first name' });
    r.push({ ok: /SKETCHY HAULING LLC is asking for your CDL/.test(await page.textContent('#st-next')), msg: 'the one next step is the request that waits' });
    await page.waitForFunction(() => document.querySelector('#n-views').textContent === '12');
    r.push({ ok: await page.locator('#week i').count() === 7 && await page.textContent('#n-fit') === '1', msg: 'views this week with seven bars, and one offer that fits' });
    r.push({ ok: await page.isChecked('#st-avail input[value="soon"]'), msg: 'availability shows what was saved' });

    await page.click('.tab[data-panel="offers"]');
    const fits = await page.$$eval('#offer-list .ring b', n => n.map(x => parseInt(x.textContent, 10)));
    r.push({ ok: fits.join() === '10,2' && /Needs 5\+ years/.test(await page.textContent('#offer-list')), msg: `offers best fit first, with what does not match (${fits.join(', ')})` });
    await page.check('#of-verified');
    r.push({ ok: await page.locator('#offer-list .offer').count() === 1, msg: 'verified companies only leaves one' });
    await page.click('#offer-list [data-co]'); await page.waitForSelector('#sheet[open]');
    r.push({ ok: /CARRIER A LLC[\s\S]*Family company since 1998/.test(await page.textContent('#sheet')), msg: 'the company opens in a side sheet' });
    await page.keyboard.press('Escape'); await page.waitForSelector('#sheet:not([open])', { state: 'attached' });

    await page.click('.tab[data-panel="profile"]');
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

    r.push({ ok: await page.locator('#meter svg').count() > 0 && await page.getAttribute('#meter', 'aria-valuenow') === '100', msg: 'the truck reached the end of the road' });
    const strip = await page.textContent('#status-strip');
    r.push({ ok: /on the board/i.test(strip), msg: 'status strip says published' });

    await page.click('.tab[data-panel="cdl"]');
    await page.waitForTimeout(250);
    const cdlNum = await page.inputValue('#c-number');
    r.push({ ok: cdlNum === 'OH-D1234567', msg: `CDL vault decrypted into the form (${cdlNum})` });

    await page.click('.tab[data-panel="requests"]');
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

    r.push({ ok: await page.isVisible('#panel-start') && /Did you reach John Driver/.test(await page.textContent('#st-next')), msg: 'opens on the start screen with the unanswered 48-hour question' });
    r.push({ ok: /CARRIER A LLC[\s\S]*verified/i.test(await page.textContent('#st-door')), msg: 'the truck door carries the company and its stamp' });
    await page.click('.tab[data-panel="find"]');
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

    r.push({ ok: await page.locator('#map .st.has').count() === 7, msg: 'seven states light up on the map' });
    await page.selectOption('#f-offer', 'o1'); await page.waitForFunction(() => document.querySelectorAll('#results .ring').length === 4);
    const score = await page.$$eval('#results .ring b', n => n.map(x => parseInt(x.textContent, 10)));
    r.push({ ok: score.join() === '10,9,6,5', msg: `drivers sorted by how well they fit the offer (${score.join(', ')})` });

    await page.click('.tab[data-panel="credits"]');
    await page.waitForFunction(() => document.querySelector('#bal-n').textContent === '140').catch(() => {});
    const bal = await page.textContent('#bal-n');
    r.push({ ok: bal === '140', msg: `credit balance (${bal})` });

    await page.click('.tab[data-panel="hiring"]');
    const cols = await page.$$eval('#board .col', n => n.map(x => x.dataset.col + x.querySelectorAll('.bcard').length));
    r.push({ ok: cols.join() === 'asked1,approved0,talking1,hired0', msg: `hiring board (${cols.join(', ')})` });

    await page.click('#board [data-col="talking"] .bcard');
    await page.waitForFunction(() => /0100/.test(document.querySelector('#sheet-b').textContent));
    const con = await page.textContent('#sheet-b');
    r.push({ ok: /\+1-555-0100/.test(con), msg: 'tier 3 shows the phone number' });
    r.push({ ok: /Did you contact this driver\?/.test(con), msg: '48-hour prompt is present' });
    r.push({ ok: /may release their “in contact” flag/.test(con) && /apply for other jobs/.test(con),
             msg: 'prompt carries the exact warning wording' });
    r.push({ ok: /left to answer|hours left/.test(con), msg: 'countdown shown' });

    await page.screenshot({ path: 'carrier-contacts.png', fullPage: true });
    await page.click('#sheet .x');

    await page.click('.tab[data-panel="chat"]'); await page.locator('#chat-list [data-thread]').first().click();
    await page.waitForFunction(() => /after 5/.test((document.querySelector('#msgs') || {}).textContent || ''));
    r.push({ ok: /Hello John[\s\S]*after 5/.test(await page.textContent('#msgs')), msg: 'chat reads top to bottom, oldest first' });
    await page.click('.tab[data-panel="company"]');
    r.push({ ok: /since 1998/.test(await page.inputValue('#c-about')) && /2024 Freightliner/.test(await page.textContent('#company-preview')), msg: 'company profile filled in, with its preview' });

    await page.click('.tab[data-panel="settings"]');
    await page.waitForFunction(() => document.querySelector('#s-to').textContent);
    r.push({ ok: await page.textContent('#s-to') === 'dispatch@example.com' && !(await page.isChecked('#s-alerts')) && await page.isVisible('#s-clear'),
             msg: 'settings show the connected email and the saved choice' });

    await page.click('.tab[data-panel="credits"]');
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

  // ───────── approved, not yet paid for ─────────
  const YES = JSON.parse(JSON.stringify(CARRIER_DATA));
  YES.tables.contact_unlocks = [];
  await run('approved request, before paying', '/app/carrier.html#requests', YES, 'carrier', async (page) => {
    const r = [];
    r.push({ ok: await page.isVisible('#panel-hiring'), msg: 'the old #requests link opens the hiring board' });
    await page.click('#board [data-col="approved"] .bcard');
    r.push({ ok: /Checks passed: unlock contact · 60 credits/.test(await page.textContent('#sheet-b')), msg: 'approved request offers the unlock at the category price' });
    await page.click('[data-cdl="d1"]');
    await page.waitForTimeout(400);
    const cdlBox = await page.textContent('#cdl-d1');
    r.push({ ok: /OH-D1234567/.test(cdlBox) && /John/.test(cdlBox), msg: 'tier 2 reveals name + licence (what PSP needs)' });
    r.push({ ok: /FCRA/.test(cdlBox), msg: 'FCRA duty is stated to the carrier' });
    await page.click('#sheet [data-unlock]');
    r.push({ ok: /not refunded/.test(await page.textContent('#ask')), msg: 'and asks before spending credits' });
    await page.click('#ask-no');
    await page.click('#sheet .x'); await page.click('#board [data-col="asked"] .bcard');
    r.push({ ok: /Waiting on the driver/.test(await page.textContent('#sheet-b')), msg: 'pending request shows as waiting' });
    return r;
  });

  // ───────── phone: bottom bar, nothing wider than the screen ─────────
  for (const [who, data] of [['driver', DRIVER_DATA], ['carrier', CARRIER_DATA]])
    await run(who + ' on a phone', '/app/' + who + '.html', data, who, async (page) => {
      await page.setViewportSize({ width: 360, height: 740 }); await page.waitForTimeout(300);
      const bar = await page.$eval('#nav', n => { const b = n.getBoundingClientRect(); return Math.round(innerHeight - b.bottom) + '/' + Math.round(b.width); });
      const wide = [];
      for (const n of await page.$$eval('.tab[data-panel]', l => l.map(x => x.dataset.panel))) {
        await page.evaluate((h) => { location.hash = h; }, n); await page.waitForTimeout(120);
        if (!(await page.isVisible('#panel-' + n)) || await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) wide.push(n);
      }
      await page.click('#nav-more');
      return [{ ok: bar === '0/360', msg: `menu sits at the bottom edge (${bar})` }, { ok: !wide.length, msg: 'every page opens and fits 360 pixels' + (wide.length ? ', except ' + wide : '') },
              { ok: await page.isVisible('.tab[data-panel="settings"]'), msg: 'More opens the rest of the menu' }];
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
    await page.click('.tab[data-panel="hiring"]'); await page.click('#board [data-col="talking"] .bcard');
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
