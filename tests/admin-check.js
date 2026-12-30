/* Renders the operations portal against a stubbed Supabase client.
 *
 * The point of these assertions is the things the old portal got wrong: that
 * the page opens on work rather than a form, that a non-admin is refused, that
 * the number to call is actually on screen, and that nobody's contact details
 * leak onto the driver roster. */
const { chromium } = require('playwright');
const BASE = 'http://127.0.0.1:8912';
const ADMIN_UID = '33333333-3333-3333-3333-333333333333';

function stub(role, data) {
  return `(() => {
    const DATA = ${JSON.stringify(data)};
    const reply = (rows) => Promise.resolve({ data: rows, error: null });
    window.__calls = [];
    function q(table) {
      const api = {};
      ['select','eq','neq','gte','lte','gt','lt','in','contains','order','limit','is','not','filter','match']
        .forEach(m => api[m] = () => api);
      api.maybeSingle = () => reply((DATA.tables[table] || [])[0] || null);
      api.single      = () => reply((DATA.tables[table] || [])[0] || null);
      api.insert = (r) => { window.__calls.push(['insert', table, r]);
        (DATA.tables[table] = DATA.tables[table] || []).push(Object.assign({ id: 'new' }, r));
        return Object.assign({}, api, { select: () => api }); };
      api.update = (r) => { window.__calls.push(['update', table, r]);
        return Object.assign({}, api, { select: () => api }); };
      api.delete = () => { window.__calls.push(['delete', table]);
        return Object.assign({}, api, { select: () => api }); };
      api.then = (res, rej) => reply(DATA.tables[table] || []).then(res, rej);
      return api;
    }
    window.supabase = { createClient: () => ({
      auth: {
        getSession: () => Promise.resolve({ data: { session: {
          user: { id: ${JSON.stringify(ADMIN_UID)}, email: 'boss@us-unitedservices.com' },
          access_token: 'stub' } } }),
        signOut: () => Promise.resolve({})
      },
      from: q,
      rpc: (fn, args) => { window.__calls.push(['rpc', fn, args]);
        return reply(DATA.rpc[fn] === undefined ? [] : DATA.rpc[fn]); }
    }) };
  })();`;
}

const ADMIN_DATA = {
  tables: {
    profiles: [{ id: ADMIN_UID, role: 'admin' }],
    offers: [
      { id: 'aaaaaaaa-0000-0000-0000-000000000001', company: 'Premier Trucking Group',
        location: 'Columbus, OH', route: 'OTR', equipment: 'Dry Van', pay: '$0.62/mi',
        tags: ['CDL-A', '2+ yrs', 'Men only', 'age: 25-60'], is_published: true,
        created_at: '2026-11-01T10:00:00Z' },
      { id: 'aaaaaaaa-0000-0000-0000-000000000002', company: 'Clean Lines LLC',
        location: 'Dallas, TX', route: 'Regional', pay: '$1,450/wk',
        tags: ['CDL-A', 'Hazmat'], is_published: true, created_at: '2026-11-02T10:00:00Z' }
    ],
    driver_leads: [{ id: 'l1', ref: 'DL-204', name: 'Real Applicant', phone: '555-0123',
      email: 'real@applicant.com', location: 'Dallas, TX', cdl_class: 'CDL-A',
      years: '2–3 years', sap_status: 'No', notes: 'Looking for OTR',
      created_at: '2026-12-20T10:00:00Z' }],
    company_leads: [{ id: 'l2', ref: 'CL-88', company: 'Some Carrier', name: 'Jane Doe',
      email: 'jane@carrier.com', phone: '555-0188', hire_count: '6–15',
      notes: 'Need drivers', created_at: '2026-12-21T10:00:00Z' }]
  },
  rpc: {
    admin_overview: [{
      verify_waiting: 2, tickets_open: 1, disputes_open: 1,
      carriers_total: 14, carriers_verified: 11, carriers_blocked: 1,
      drivers_total: 37, drivers_active_7d: 12,
      credits_outstanding: 420, revenue_cents_30d: 186000, unlocks_30d: 9,
      offers_live: 2, leads_new: 2, flagged_tags: 1
    }],
    admin_verify_queue: [
      { carrier_id: 'cccccccc-0000-0000-0000-000000000001', usdot: 777002,
        legal_name: 'DEAD MAILBOX LLC', city: 'Dallas', state: 'TX', status: 'unverified',
        created_at: '2026-12-18T10:00:00Z', census_email: 'gone@nowhere.com',
        census_phone: '555-555-0199', asked_for_help: true,
        code_sent_to: 'g•••@n•••.com', code_attempts: 3, code_expires_at: null },
      { carrier_id: 'cccccccc-0000-0000-0000-000000000002', usdot: 777003,
        legal_name: 'SLOW TO CONFIRM INC', city: 'Reno', state: 'NV', status: 'unverified',
        created_at: '2026-12-22T10:00:00Z', census_email: 'ops@slow.com',
        census_phone: '555-555-0177', asked_for_help: false,
        code_sent_to: null, code_attempts: 0, code_expires_at: null }
    ],
    admin_tickets: [{ id: 'tttttttt-0000-0000-0000-000000000001', kind: 'duplicate_usdot',
      usdot: 777001, email: 'second@premier.com', name: null, phone: null,
      message: 'We tried to register but it says already registered.',
      status: 'open', created_at: '2026-12-22T12:00:00Z', handled_at: null,
      carrier_name: 'PREMIER TRUCKING GROUP LLC', census_name: 'PREMIER TRUCKING GROUP LLC',
      census_phone: '614-555-0100' }],
    admin_disputes: [{ id: 'pppppppp-0000-0000-0000-000000000001', status: 'open',
      reason: 'no_response', detail: 'Driver never answered in 7 days.',
      created_at: '2026-12-21T09:00:00Z', resolution: null, credits_refunded: 0,
      carrier_id: 'cccccccc-0000-0000-0000-000000000003',
      carrier_name: 'PREMIER TRUCKING GROUP LLC', usdot: 777001, carrier_credits: 40,
      driver_label: 'Marcus Webb', paid_credits: 60, unlocked_at: '2026-12-14T09:00:00Z', by_driver: false, carrier_phone: null },
      { id: 'pppppppp-0000-0000-0000-000000000002', status: 'open',
      reason: 'nobody_called', detail: 'No missed calls, no texts.',
      created_at: '2026-12-22T09:00:00Z', resolution: null, credits_refunded: 0,
      carrier_id: 'cccccccc-0000-0000-0000-000000000004',
      carrier_name: 'SLOW TO CONFIRM INC', usdot: 777003, carrier_credits: 10,
      driver_label: 'eeeeeeee', paid_credits: 60, unlocked_at: '2026-12-20T09:00:00Z', by_driver: true, carrier_phone: '555-555-0177' }],
    admin_jobs: { offers: [{ id: 'o1', title: 'Reefer OTR, home weekly', is_open: true, created_at: '2026-12-20T09:00:00Z', pay: '$0.65/mi', route: 'OTR',
        equipment: 'Reefer', details: 'New trucks, paid orientation.', category: 'Company driver', company: 'PREMIER TRUCKING GROUP LLC', usdot: 777001, verified: true, asked: 1,
        interested: [{ driver: 'dddddddd', at: '2026-12-21T09:00:00Z', place: 'Dallas, TX', fit: '9' }, { driver: 'eeeeeeee', at: '2026-12-21T11:00:00Z', place: 'Columbus, OH', fit: '7' }] },
      { id: 'o2', title: 'Local dry van', is_open: false, created_at: '2026-12-01T09:00:00Z', pay: null, route: 'Local', equipment: 'Dry Van', details: null,
        category: 'Local', company: 'SLOW TO CONFIRM INC', usdot: 777003, verified: false, asked: 0, interested: [] }],
      hires: [{ id: 'u1', hired_at: '2026-12-22T09:00:00Z', unlocked_at: '2026-12-18T09:00:00Z', credits_spent: 60, company: 'PREMIER TRUCKING GROUP LLC', usdot: 777001,
        driver: 'ffffffff', place: 'Reno, NV', category: 'Company driver', disputed: false, offer: 'Reefer OTR, home weekly' }] },
    my_settings: [{ user_id: 'u', login_email: 'boss@us-unitedservices.com', alert_email: null, sends_to: 'boss@us-unitedservices.com', email_alerts: true }],
    admin_carriers: [{ id: 'cccccccc-0000-0000-0000-000000000003', usdot: 777001,
      mc_number: '1234567', legal_name: 'PREMIER TRUCKING GROUP LLC', dba_name: 'Premier',
      contact_name: 'Sean', contact_email: 'sean@premier.com', contact_phone: '614-555-0100',
      city: 'Columbus', state: 'OH', status: 'verified', is_blocked: false,
      block_reason: null, credits: 40, created_at: '2026-10-01T10:00:00Z',
      verified_at: '2026-10-02T10:00:00Z', review_notes: 'Called SAFER number, spoke to Dana.',
      verified_method: 'phone', spent_credits: 180, unlocks: 3, starter_claims: 1 }],
    admin_drivers: [{ id: 'dddddddd-0000-0000-0000-000000000001',
      created_at: '2026-09-01T10:00:00Z', last_active_at: '2026-12-22T10:00:00Z',
      category: 'company_driver', years_exp: 2.5, city: 'Dallas', state: 'TX',
      sap_status: false, is_published: true, is_paused: false,
      has_cdl: true, is_locked: true, open_requests: 1, unlocks: 2 }],
    admin_audit: [{ id: 9, at: '2026-12-22T11:00:00Z', action: 'carrier_verified_manually',
      target_type: 'carrier', target_id: 'cccccccc-0000-0000-0000-000000000001',
      actor: ADMIN_UID, actor_email: 'boss@us-unitedservices.com',
      detail: { usdot: 777001, note: 'Called SAFER number.' } }],
    admin_mark_verified: [{ usdot: 777002, legal_name: 'DEAD MAILBOX LLC', status: 'verified' }],
    admin_resolve_ticket: true,
    admin_resolve_dispute: [{ refunded: 60, balance: 100 }],
    admin_adjust_credits: [{ balance: 60 }],
    admin_set_blocked: true
  }
};

(async () => {
  const browser = await chromium.launch();
  const results = [];
  const errs = [];

  async function screen(name, role, data, fn) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1100 } });
    page.on('pageerror', e => errs.push(`${name}: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error') errs.push(`${name}: ${m.text()}`); });
    // The real CDN would overwrite the stub, so it must not load.
    await page.route('**/supabase-js@2/**', r => r.fulfill({
      status: 200, contentType: 'application/javascript', body: '/* stubbed */' }));
    await page.addInitScript(stub(role, data));
    const r = await fn(page);
    results.push([name, r]);
    await page.close();
  }

  await screen('operations portal', 'admin', ADMIN_DATA, async (page) => {
    const r = [];
    await page.goto(`${BASE}/app/admin.html`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(500);

    r.push({ ok: !(await page.locator('#portal').isHidden()), msg: 'portal shown for an admin' });
    r.push({ ok: await page.locator('#denied').isHidden(), msg: 'the refusal screen is not shown' });

    // The whole complaint about the old one was that it opened on a form.
    const firstPanel = await page.locator('.panel.is-on').getAttribute('id');
    r.push({ ok: firstPanel === 'panel-today', msg: 'opens on Today, not on a form' });
    const formsOnToday = await page.locator('#panel-today form').count();
    r.push({ ok: formsOnToday === 0, msg: 'no data-entry form on the landing tab' });

    const stats = await page.locator('#stats').innerText();
    r.push({ ok: /\b14\b/.test(stats) && /11 verified/.test(stats), msg: 'carrier counts render' });
    r.push({ ok: /\$1,860/.test(stats), msg: '30-day revenue renders as money ($1,860)' });
    r.push({ ok: /\b420\b/.test(stats), msg: 'outstanding credit liability shown' });

    const pip = await page.locator('.tab[data-panel="today"] .pip').innerText();
    r.push({ ok: pip === '4', msg: `Today badge totals the three queues (${pip})` });

    // verification queue
    const vq = await page.locator('#verify-list').innerText();
    r.push({ ok: /DEAD MAILBOX LLC/.test(vq), msg: 'carriers awaiting verification are listed' });
    r.push({ ok: /asked for help/.test(vq), msg: 'the support request is flagged' });
    r.push({ ok: /555-555-0199/.test(vq), msg: 'the SAFER phone number is on screen to call' });
    r.push({ ok: /3 attempts/.test(vq), msg: 'failed code attempts shown' });
    const order = await page.locator('#verify-list .qrow').first().innerText();
    r.push({ ok: /DEAD MAILBOX/.test(order), msg: 'the one who asked for help is first' });

    // a note is required, and the button sends it
    await page.fill('#verify-list .qrow:first-child [id^="note-"]',
                    'Called 555-555-0199, spoke to Dana in dispatch.');
    await page.click('[data-verify="cccccccc-0000-0000-0000-000000000001"]');
    await page.waitForTimeout(400);
    const calls = await page.evaluate(() => window.__calls.filter(c => c[1] === 'admin_mark_verified'));
    r.push({ ok: calls.length === 1 && /Dana in dispatch/.test(calls[0][2].p_note),
             msg: 'marking verified sends the note the operator typed' });

    // tickets
    const tq = await page.locator('#ticket-list').innerText();
    r.push({ ok: /Duplicate USDOT/.test(tq), msg: 'duplicate-USDOT ticket is readable' });
    r.push({ ok: /second@premier\.com/.test(tq), msg: 'who to contact is shown' });
    r.push({ ok: /614-555-0100/.test(tq), msg: 'and the number on file for that USDOT' });

    // disputes
    const dq = await page.locator('#dispute-list').innerText();
    r.push({ ok: /60 credits at stake/.test(dq), msg: 'dispute shows what was paid' });
    r.push({ ok: /balance now 40/.test(dq), msg: 'and the carrier current balance' });
    r.push({ ok: /No Response/i.test(dq), msg: 'the reason is spelled out' });
const acts = await page.locator('#dispute-list .qrow').evaluateAll(l => l.map(n => [...n.querySelectorAll('button')].map(b => b.textContent).join('|')));
    r.push({ ok: acts[0] === 'Refund 60|Reject', msg: 'both refund and reject are offered' });
    r.push({ ok: acts[1] === 'Put driver back on the board|They did call, keep the hold' && /raised by the driver/.test(dq) && /555-555-0177/.test(dq),
             msg: 'a driver who was never called is a different decision, with the number to ring' });

    // flagged legacy tags
    const warn = await page.locator('#flagged').innerText();
    r.push({ ok: /1 live offer/.test(warn) && /sex or age/.test(warn),
             msg: 'legacy unlawful tags are surfaced, not silently tolerated' });

    await page.screenshot({ path: 'admin-today.png', fullPage: true });

    /* ── carriers ── */
    await page.click('.tab[data-panel="carriers"]');
    await page.waitForTimeout(400);
    const cq = await page.locator('#carrier-list').innerText();
    r.push({ ok: /USDOT 777001/.test(cq) && /MC 1234567/.test(cq), msg: 'carrier identity shown' });
    r.push({ ok: /1 of 3/.test(cq), msg: 'starter-pack claims shown against the cap' });
    r.push({ ok: /Called SAFER number/.test(cq), msg: 'the verification note is kept visible' });
    // adjusting credits with no amount must not fire a request
    await page.click('[data-adj]');
    await page.waitForTimeout(250);
    const adj = await page.evaluate(() => window.__calls.filter(c => c[1] === 'admin_adjust_credits'));
    r.push({ ok: adj.length === 0, msg: 'adjusting with no amount is refused before the round trip' });
    await page.fill('#panel-carriers [id^="amt-"]', '-20');
    await page.fill('#panel-carriers [id^="note-"]', 'Chargeback.');
    await page.click('[data-adj]');
    await page.waitForTimeout(350);
    const adj2 = await page.evaluate(() => window.__calls.filter(c => c[1] === 'admin_adjust_credits'));
    r.push({ ok: adj2.length === 1 && adj2[0][2].p_delta === -20,
             msg: 'a negative adjustment is sent as a negative number' });
    await page.screenshot({ path: 'admin-carriers.png', fullPage: true });

    /* ── drivers ── */
    await page.click('.tab[data-panel="drivers"]');
    await page.waitForTimeout(400);
    const drv = await page.locator('#panel-drivers').innerText();
    r.push({ ok: /company driver/i.test(drv), msg: 'driver roster renders' });
    r.push({ ok: /in contact/.test(drv), msg: 'exclusivity state shown' });
    // admin_drivers deliberately returns no contact columns, so none of this
    // can be on the page unless someone adds them back.
    r.push({ ok: !/@/.test(drv), msg: 'no email address anywhere on the driver roster' });
    r.push({ ok: !/\d{3}-\d{4}/.test(drv), msg: 'no phone number either' });
    r.push({ ok: !/Marcus|Webb/.test(drv), msg: 'and no driver name' });

    /* ── compliance ──
       Offers and inbound leads are managed on /admin now. What this tab owes
       the operator is the one thing that screen does not do: surface rows
       carrying a tag a job ad may not lawfully use. */
    await page.click('.tab[data-panel="jobs"]');
    await page.waitForSelector('#job-list .qrow');
    const jq = await page.innerText('#panel-jobs');
    r.push({ ok: /Reefer OTR[\s\S]*Interested\s*2/.test(jq) && /Dallas, TX · 9 of 10/.test(jq), msg: 'job offers show who is interested and how well they fit' });
    r.push({ ok: /Reno, NV/.test(jq) && /company not verified/.test(jq), msg: 'hires are listed, and an unverified company is marked' });
    await page.click('.tab[data-panel="settings"]');
    await page.waitForFunction(() => /boss@/.test(document.querySelector('#s-to').innerText));
    r.push({ ok: !await page.locator('#s-gone').count() && /something is waiting/.test(await page.innerText('#panel-settings')), msg: 'the operator chooses their own alerts, and cannot delete the account by mistake' });

    await page.click('.tab[data-panel="board"]');
    await page.waitForTimeout(500);
    const board = await page.locator('#panel-board').innerText();
    r.push({ ok: /Men only/.test(board) && /age: 25-60/.test(board),
             msg: 'the exact unlawful tags are named so they can be found' });
    r.push({ ok: !/Clean Lines/.test(board),
             msg: 'and a lawful offer is not listed here — this is not a second board' });
    r.push({ ok: await page.locator('[data-fix]').count() === 1,
             msg: 'a one-click strip is offered for the offending offer' });
    r.push({ ok: await page.locator('[data-pub], [data-del]').count() === 0,
             msg: 'no publish or delete here — /admin owns editing' });
    r.push({ ok: !/Real Applicant/.test(board) && !/Some Carrier/.test(board),
             msg: 'inbound leads are not duplicated onto this tab' });
    r.push({ ok: /admin\.html/.test(await page.locator('#panel-board').innerHTML()),
             msg: 'and the operator is pointed at /admin for the rest' });

    await page.click('[data-fix]');
    await page.waitForTimeout(350);
    const fix = await page.evaluate(() =>
      window.__calls.filter(c => c[0] === 'update' && c[1] === 'offers'));
    const kept = fix.length ? fix[0][2].tags : [];
    r.push({ ok: fix.length === 1 && kept.join() === 'CDL-A,2+ yrs',
             msg: `stripping keeps the lawful tags only (${kept.join(', ')})` });
    await page.screenshot({ path: 'admin-board.png', fullPage: true });

    /* ── audit ── */
    await page.click('.tab[data-panel="audit"]');
    await page.waitForTimeout(400);
    const aud = await page.locator('#audit-list').innerText();
    r.push({ ok: /carrier verified manually/.test(aud), msg: 'audit entries render' });
    r.push({ ok: /boss@us-unitedservices\.com/.test(aud), msg: 'with who did it' });
    return r;
  });

  // A signed-in driver must be refused, not shown an empty operator console.
  const AS_DRIVER = JSON.parse(JSON.stringify(ADMIN_DATA));
  AS_DRIVER.tables.profiles = [{ id: ADMIN_UID, role: 'driver' }];
  await screen('non-admin is refused', 'admin', AS_DRIVER, async (page) => {
    const r = [];
    await page.goto(`${BASE}/app/admin.html`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(400);
    r.push({ ok: await page.locator('#portal').isHidden(), msg: 'the console is not rendered' });
    r.push({ ok: !(await page.locator('#denied').isHidden()), msg: 'a plain refusal is shown instead' });
    const calls = await page.evaluate(() =>
      window.__calls.filter(c => String(c[1]).indexOf('admin_') === 0));
    r.push({ ok: calls.length === 0, msg: 'and no admin query is even attempted' });
    return r;
  });

  await browser.close();

  let bad = 0;
  for (const [name, checks] of results) {
    const failed = checks.filter(c => !c.ok);
    console.log(`${failed.length ? 'FAIL' : 'PASS'}  ${name}`);
    checks.forEach(c => console.log(`      ${c.ok ? '+' : '!'} ${c.msg}`));
    if (failed.length) bad++;
  }
  if (errs.length) { console.log('\nJS errors:'); errs.forEach(e => console.log('  ' + e)); }
  console.log(bad || errs.length ? `\n${bad} screen(s) failed.` : '\nAll admin checks passed.');
  process.exit(bad || errs.length ? 1 : 0);
})();
