/* The sign-up round trip, which is where the account's role is decided.
 *
 * Supabase sends a confirmation email by default, so signUp returns no
 * session. The role picker is gone by the time the person comes back, so
 * unless the choice is carried on the account itself, the first sign-in has
 * nothing to go on -- and a carrier silently becomes a driver with no route
 * back through the UI. These checks pin that down. */
const { chromium } = require('playwright');
const BASE = 'http://127.0.0.1:8912';
const UID  = '33333333-3333-3333-3333-333333333333';

// confirmEmail: true  -> signUp returns no session, as Supabase does by default
// metaRole: what the account carries when they come back to sign in
function stub({ confirmEmail, metaRole, existingProfile }) {
  return `(() => {
    // land() navigates on success, which would wipe anything kept on window.
    const log = (k, v) => {
      const a = JSON.parse(sessionStorage.getItem(k) || '[]');
      a.push(v); sessionStorage.setItem(k, JSON.stringify(a));
    };
    window.__read = (k) => JSON.parse(sessionStorage.getItem(k) || '[]');
    const rows = ${JSON.stringify(existingProfile ? [existingProfile] : [])};
    const reply = (d) => Promise.resolve({ data: d, error: null });

    function q(table) {
      const api = {};
      ['select','eq','order','limit','neq','in','is'].forEach(m => api[m] = () => api);
      api.maybeSingle = () => reply(rows[0] || null);
      api.single      = () => reply(rows[0] || null);
      api.insert = (r) => { log('inserted', [table, r]); rows.push(r); return reply(r); };
      api.update = () => reply(null);
      api.then   = (res, rej) => reply(rows).then(res, rej);
      return api;
    }

    window.supabase = { createClient: () => ({
      auth: {
        getSession: () => Promise.resolve({ data: { session: null } }),
        signOut: () => Promise.resolve({}),
        signUp: (args) => {
          log('signUpArgs', args);
          return Promise.resolve({ error: null, data: {
            user: { id: ${JSON.stringify(UID)} },
            session: ${confirmEmail ? 'null' : '{ access_token: "stub" }'}
          }});
        },
        signInWithPassword: () => Promise.resolve({ error: null, data: {
          user: { id: ${JSON.stringify(UID)},
                  user_metadata: ${metaRole ? JSON.stringify({ role: metaRole }) : '{}'} }
        }}),
        resetPasswordForEmail: () => Promise.resolve({})
      },
      from: q,
      rpc: () => reply([])
    })};
  })();`;
}

(async () => {
  const browser = await chromium.launch();
  let fails = 0;

  async function run(label, opts, steps) {
    const ctx  = await browser.newContext();
    const page = await ctx.newPage();
    const errs = [], trail = [];
    page.on('pageerror', e => errs.push(String(e)));
    // The portal bounces back to login because the stub has no session, so
    // the final URL says nothing. Where it was SENT is the thing under test.
    page.on('framenavigated', f => {
      if (f === page.mainFrame()) { try { trail.push(new URL(f.url()).pathname); } catch (e) {} }
    });
    await page.route('**/supabase-js@2/**', r => r.fulfill({
      status: 200, contentType: 'application/javascript', body: '/* stubbed */' }));
    await page.addInitScript(stub(opts));
    await page.goto(BASE + '/app/login.html', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);

    const out = await steps(page, trail);
    const ok = errs.length === 0 && out.every(o => o.ok);
    if (!ok) fails++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
    out.forEach(o => console.log(`      ${o.ok ? '+' : '!'} ${o.msg}`));
    errs.forEach(e => console.log('      ! ' + e.slice(0, 160)));
    await ctx.close();
  }

  async function signUpAs(page, who) {
    await page.click('#t-up');
    await page.waitForTimeout(200);
    await page.check(`input[name="role"][value="${who}"]`, { force: true });
    await page.fill('#a-email', 'new@carrier.com');
    await page.fill('#a-pass', 'a-long-enough-password');
    await page.click('#a-go');
    await page.waitForTimeout(400);
  }

  /* ── 1. signing up as a carrier ── */
  await run('carrier sign-up needs nothing but an email', { confirmEmail: true }, async (page) => {
    const r = [];
    await signUpAs(page, 'carrier');
    const args = (await page.evaluate(() => window.__read('signUpArgs')))[0];
    r.push({ ok: !!args && !!args.email && !!args.password,
             msg: 'email and password are all that is sent' });
    r.push({ ok: !!args && !/usdot|mc_number|fmcsa/i.test(JSON.stringify(args)),
             msg: 'no USDOT and no FMCSA lookup at sign-up' });
    r.push({ ok: !!args && args.options && args.options.data
                 && args.options.data.role === 'carrier',
             msg: 'the carrier choice is stored on the account, not just the page' });
    const msg = await page.locator('#f-code').innerText();
    r.push({ ok: /check your email/i.test(msg) && /new@carrier\.com/.test(msg),
             msg: 'and they are asked for the code sent to that address' });
    const ins = await page.evaluate(() => window.__read('inserted'));
    r.push({ ok: ins.length === 0,
             msg: 'no profile row yet — there is no session to write one with' });
    return r;
  });

  /* ── 2. THE REGRESSION: coming back after confirming the email ── */
  await run('a confirmed carrier signs in as a carrier',
            { confirmEmail: true, metaRole: 'carrier' }, async (page, trail) => {
    const r = [];
    await page.fill('#a-email', 'new@carrier.com');
    await page.fill('#a-pass', 'a-long-enough-password');
    await page.click('#a-go');
    await page.waitForTimeout(500);
    const ins = await page.evaluate(() => window.__read('inserted'));
    const prof = ins.find(i => i[0] === 'profiles');
    r.push({ ok: !!prof, msg: 'a profile row is created on first sign-in' });
    r.push({ ok: !!prof && prof[1].role === 'carrier',
             msg: `and it is a carrier, not a driver (got "${prof ? prof[1].role : 'none'}")` });
    r.push({ ok: trail.includes('/app/carrier.html'),
             msg: `they are sent to the carrier portal (${trail.join(' -> ')})` });
    return r;
  });

  /* ── 3. a driver is still a driver ── */
  await run('a confirmed driver signs in as a driver',
            { confirmEmail: true, metaRole: 'driver' }, async (page, trail) => {
    const r = [];
    await page.fill('#a-email', 'new@driver.com');
    await page.fill('#a-pass', 'a-long-enough-password');
    await page.click('#a-go');
    await page.waitForTimeout(500);
    const ins = await page.evaluate(() => window.__read('inserted'));
    const prof = ins.find(i => i[0] === 'profiles');
    r.push({ ok: !!prof && prof[1].role === 'driver',
             msg: 'profile row is a driver' });
    r.push({ ok: trail.includes('/app/driver.html'),
             msg: `and is sent to the driver portal (${trail.join(' -> ')})` });
    return r;
  });

  /* ── 4. an existing account keeps the role it already has ── */
  await run('an existing carrier is not demoted by signing in',
            { confirmEmail: true, metaRole: 'driver',
              existingProfile: { id: UID, role: 'carrier' } }, async (page, trail) => {
    const r = [];
    await page.fill('#a-email', 'old@carrier.com');
    await page.fill('#a-pass', 'a-long-enough-password');
    await page.click('#a-go');
    await page.waitForTimeout(500);
    const ins = await page.evaluate(() => window.__read('inserted'));
    r.push({ ok: ins.length === 0, msg: 'no second profile row is written' });
    r.push({ ok: trail.includes('/app/carrier.html'),
             msg: 'the stored role wins over whatever the account metadata says' });
    return r;
  });

  await browser.close();
  console.log(fails ? `\n${fails} group(s) failed.` : '\nAll sign-up checks passed.');
  process.exit(fails ? 1 : 0);
})();
