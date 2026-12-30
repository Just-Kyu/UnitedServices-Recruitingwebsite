/* Every function of the site, one by one, the way people use it: real pages in
 * a real browser, the real server code, and a real Postgres. See local-stack.js
 * for what is a stand-in. Needs a local Postgres and two packages:
 *   npm i --no-save pg @supabase/supabase-js@2
 *   node tests/end-to-end.js */
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { start } = require('./local-stack.js');
const UMD = path.join(require.resolve('@supabase/supabase-js').split('@supabase')[0], '@supabase/supabase-js/dist/umd/supabase.js');
const PASS = 'a-long-password-1';
let S, browser, passed = 0; const failed = [];
const need = (ok, why) => { if (!ok) throw new Error(why); };

async function step(name, fn) {
  try { await fn(); passed++; console.log('PASS  ' + name); }
  catch (e) { failed.push(name); for (const [k, p] of Object.entries(step.pages || {})) if (process.env.VERBOSE && !p.isClosed()) console.log(`        [${k}] ${p.url()} ` + (await p.innerText('body').catch(() => '')).replace(/\s+/g, ' ').slice(0, 260));
    console.log('FAIL  ' + name + '\n        ' + String(e.message).split('\n').slice(0, 3).join(' | ').slice(0, 420)); }
}
async function outside(route) {
  const u = new URL(route.request().url());
  if (/supabase-js/.test(u.href)) return route.fulfill({ contentType: 'application/javascript', body: fs.readFileSync(UMD) });
  if (u.hostname.endsWith('.supabase.co')) {
    const r = await route.fetch({ url: S.BASE + u.pathname + u.search });
    return route.fulfill({ response: r, headers: { ...r.headers(), 'access-control-allow-origin': '*' } });
  }
  return route.abort();
}
async function person() {
  const ctx = await browser.newContext(); ctx.setDefaultTimeout(4000);
  await ctx.route((u) => !u.href.startsWith(S.BASE), (route) => outside(route).catch(() => {}));  // page left mid-request
  const p = await ctx.newPage();
  p.said = []; p.errs = []; step.pages = { ...step.pages, ['last']: p };
  p.on('dialog', (d) => { p.said.push(d.message()); d.accept(); });
  p.on('pageerror', (e) => p.errs.push(e.message));
  p.on('console', (m) => { if (/Content Security Policy/.test(m.text()) && !/google|fonts/.test(m.text())) p.errs.push(m.text()); });
  return p;
}
const sees = (p, sel, re) => p.waitForFunction(([s, r]) => {
  const n = document.querySelector(s); return n && n.getClientRects().length && new RegExp(r, 'i').test(n.innerText); }, [sel, re.source])
  .catch(async () => { throw new Error(`${sel} never said /${re.source}/. It says: ` + await p.locator(sel).first().innerText({ timeout: 500 }).catch(() => '(missing)')); });
const tab = async (p, n) => { await p.evaluate(() => window.USR && window.USR.shut && window.USR.shut()); await p.click(`.tab[data-panel="${n}"]`); };
// One driver on the hiring board, opened in the side sheet.
const deal = async (p, who) => { await tab(p, 'hiring'); await p.locator('#board .bcard', { hasText: who }).click(); await p.waitForSelector('#sheet[open]'); };
const says = (p, re) => sees(p, '#toasts', re);
// What one browser would do with a notification: check who signed it, and decrypt it.
function openPush(m, sub) {
  const hk = (secret, salt, info, n) => Buffer.from(crypto.hkdfSync('sha256', secret, salt, info, n));
  const b = m.body, salt = b.subarray(0, 16), pub = b.subarray(21, 21 + b[20]), text = b.subarray(21 + b[20]);
  const ikm = hk(sub.ecdh.computeSecret(pub), sub.auth, Buffer.concat([Buffer.from('WebPush: info\0'), sub.ecdh.getPublicKey(), pub]), 32);
  const d = crypto.createDecipheriv('aes-128-gcm', hk(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), hk(ikm, salt, 'Content-Encoding: nonce\0', 12));
  d.setAuthTag(text.subarray(-16)); const out = Buffer.concat([d.update(text.subarray(0, -16)), d.final()]);
  const [, h, c, s, k] = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(m.headers.Authorization), raw = Buffer.from(k, 'base64url');
  const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') } });
  need(crypto.verify('sha256', Buffer.from(h + '.' + c), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')), 'bad signature');
  need(JSON.parse(Buffer.from(c, 'base64url')).aud === new URL(m.url).origin && out.at(-1) === 2, 'wrong audience or padding');
  return { ...JSON.parse(out.subarray(0, -1)), key: k };
}
async function phone(p, name) {
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys(); const auth = crypto.randomBytes(16), endpoint = 'https://fcm.googleapis.com/fcm/send/' + name;
  await p.evaluate((a) => window.USR.rpc('save_push', a), { p_endpoint: endpoint, p_key: ecdh.getPublicKey('base64url'), p_auth: auth.toString('base64url') });
  return { ecdh, auth, endpoint, got: async () => { for (let i = 0; i < 30; i++) { const m = S.world.pushes.filter((x) => x.url === endpoint); if (m.length) { S.world.pushes = S.world.pushes.filter((x) => x.url !== endpoint); return openPush(m.at(-1), { ecdh, auth }); } await new Promise((r) => setTimeout(r, 100)); } throw new Error('nothing arrived on the phone of ' + name); } };
}
const lastMail = (to, re = /./) => [...S.world.emails].reverse().find((m) => m.to === to && re.test(m.kind || m.subject));
const wait60 = (e) => S.world.lastSend.delete(e);

async function fillSignup(p, email, role) {
  await p.goto(S.BASE + '/app/login'); await p.click('#t-up');
  await p.check(`input[name=role][value=${role}]`, { force: true });
  await p.fill('#a-email', email); await p.fill('#a-pass', PASS); await p.click('#a-go');
}
async function signUp(p, email, role) {
  await fillSignup(p, email, role);
  await sees(p, '#f-code', /check your email/);
  await p.fill('#c-code', lastMail(email).code); await p.click('#c-go');
  await p.waitForURL('**/app/' + role);
}
async function signIn(p, email, pass = PASS) {
  await p.goto(S.BASE + '/app/login'); await p.fill('#a-email', email); await p.fill('#a-pass', pass); await p.click('#a-go');
}
async function driverProfile(p, o) {
  await p.waitForSelector('#p-category input', { state: 'attached' }); await tab(p, 'profile');
  await p.fill('#p-first', o.first); await p.fill('#p-last', o.last); await p.fill('#p-phone', o.phone);
  await p.fill('#p-city', o.city); await p.fill('#p-state', o.state); await p.fill('#p-exp-y', String(o.exp[0])); await p.fill('#p-exp-m', String(o.exp[1]));
  for (const c of o.cats) await p.check(`#p-category input[value="${c}"]`, { force: true });
  await p.check(`#p-equipment input[value="${o.eq}"]`, { force: true }); await p.check('#p-routes input[value="OTR"]', { force: true });
  if (o.sap) await p.check('#p-sap');
  await p.check('#p-terms');
}
async function licence(p, n) {
  await tab(p, 'cdl'); await p.fill('#c-number', n); await p.fill('#c-dob', '1990-04-05'); await p.fill('#c-issue-state', 'OH');
  await p.fill('#c-issued', '2022-01-02'); await p.fill('#c-expiry', '2030-01-02'); await p.click('#c-save');
}
async function register(p, usdot) {
  await p.waitForSelector('#o-usdot'); await p.fill('#o-usdot', usdot); await p.click('#o-look');
  await p.waitForSelector('#o-reg, #o-anyway'); if (await p.locator('#o-terms').count()) await p.check('#o-terms'); await p.click('#o-reg, #o-anyway');
}
async function hook(type, object, secret = S.WHSEC) {
  const raw = JSON.stringify({ type, data: { object } }), t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  const r = await fetch(S.BASE + '/api/stripe-webhook', { method: 'POST', body: raw, headers: { 'Stripe-Signature': `t=${t},v1=${v1}` } });
  return { status: r.status, body: await r.json() };
}
const paid = (f, pi) => ({ payment_status: 'paid', payment_intent: pi, client_reference_id: f.client_reference_id,
  amount_total: Number(f['line_items[0][price_data][unit_amount]']), metadata: { carrier_id: f['metadata[carrier_id]'], pack_id: f['metadata[pack_id]'] } });
const credits = async (usdot) => (await S.sql('select credits from carriers where usdot=$1', [usdot]))[0].credits;
// The five-minute timer: run the job the database holds, then make the call it asked for.
async function mailRun() {
  await S.sql(`update notifications set send_after = now() - interval '1 minute' where sent_at is null`);
  await S.sql(`update profiles set last_seen_at = now() - interval '2 hours'`).catch(() => {});
  await S.sql(`update driver_profiles set last_active_at = now() - interval '2 hours'`);
  await S.sql('delete from net.calls'); await S.job('send-queued-email');
  const [c] = await S.sql('select * from net.calls');
  const r = await fetch(c.url.replace('https://us-unitedservices.com', S.BASE), { method: 'POST', headers: c.headers, body: '{}' });
  const out = await r.json(); need(r.status === 200, 'mail run said ' + r.status + JSON.stringify(out)); return out;
}

(async () => {
  S = await start(); browser = await chromium.launch();
  const guest = await person(), drv = await person(), drv2 = await person(), car = await person(), car2 = await person(), op = await person();
  step.pages = { drv, car, car2 };
  Object.assign(S.world.fmcsa, {
    1111: { dot_number: '1111', legal_name: 'ACME FREIGHT LLC', email_address: 'OWNER@ACME.COM', phone: '5551112222', phy_city: 'COLUMBUS', phy_state: 'OH', status_code: 'A', mcs150_date: '20250401 0000' },
    3333: { dot_number: '3333', legal_name: 'LATE FREIGHT LLC', email_address: 'BOSS@LATE.COM', telephone: '5552223333', phy_city: 'TOLEDO', phy_state: 'OH', mcs150_date: '30-JUL-26' },
    2222: { dot_number: '2222', legal_name: 'BETA HAULING INC', phone: '5553334444', phy_city: 'DAYTON', phy_state: 'OH', status_code: 'A' },
    4444: { dot_number: '4444', legal_name: 'DEAD MAILBOX LLC', email_address: 'GONE@DEAD.COM', phone: '5554445555', phy_city: 'AKRON', phy_state: 'OH', status_code: 'A' },
    5555: { dot_number: '5555', legal_name: 'PARKED TRUCKS LLC', email_address: 'BOSS@PARKED.COM', phone: '5556667777', phy_city: 'AKRON', phy_state: 'OH', status_code: 'I' } });

  console.log('\n— Setup —');
  await step('one paste sets the database up, twice over, keeping the encryption key', async () => {
    const r = Object.fromEntries(S.world.setup.rows.map((x) => [x.check, x.result]));
    need(S.world.setup.keyKept, 'the CDL key changed on the second run');
    need(r['Operator accounts'] === 'admin@us-unitedservices.com', JSON.stringify(r));
    need(r['Timed jobs (should be 2)'] === '2' && r['Credit packs (should be 6)'] === '6', JSON.stringify(r));
  });

  console.log('\n— Public site —');
  await step('the openings board shows live offers', async () => { await guest.goto(S.BASE + '/offers'); await sees(guest, 'body', /Old Offer Inc/); });
  await step('the home page may load the pictures packed inside its 3D truck', async () => {
    await guest.goto(S.BASE + '/'); const r = await guest.evaluate(() => fetch(URL.createObjectURL(new Blob(['x']))).then((x) => x.text(), (e) => String(e))); need(r === 'x', r);
  });
  await step('every page offers "Sign in" at the top, on a phone too', async () => {
    const p = await person();
    for (const [w, page] of [[1280, '/'], [390, '/'], [390, '/offers']]) {
      await p.setViewportSize({ width: w, height: 800 }); await p.goto(S.BASE + page); await p.locator('.nav-in').click(); await p.waitForURL('**/app/login'); await sees(p, '#a-title', /welcome back/);
    }
    await p.context().close();
  });
  await step('driver application form reaches the database', async () => {
    await guest.goto(S.BASE + '/apply');
    for (let i = 0; i < 7 && !(await guest.locator('#apply-success.show').count()); i++) {
      for (const [s, v] of [['#full-name', 'Jo Form'], ['#phone', '5550002222'], ['#email', 'jo@form.com'], ['#location', 'Dallas, TX']])
        if (await guest.locator(s).isVisible()) await guest.fill(s, v);
      for (const s of ['#cdl-class', '#experience']) if (await guest.locator(s).isVisible()) await guest.selectOption(s, { index: 1 });
      for (const s of await guest.locator('.apply-step.active .seg').all()) await s.locator('.seg-opt').first().click();
      await guest.click('#btn-next'); await guest.waitForTimeout(350);
    }
    need((await S.sql(`select 1 from driver_leads where name='Jo Form'`)).length === 1, 'no row was saved');
    need(!await guest.locator('input[type=file]').count(), 'still offers an upload that goes nowhere');
    await sees(guest, '#apply-success', /create your profile/); await guest.locator('.ok-next a', { hasText: 'Create your profile' }).click(); await sees(guest, '#a-title', /create your account/); need(await guest.isChecked('input[name=role][value=driver]'), 'not set to driver');
  });
  await step('partner form reaches the database', async () => {
    await guest.goto(S.BASE + '/for-companies');
    await guest.fill('#p-co', 'Form Co'); await guest.fill('#p-name', 'Pat'); await guest.fill('#p-email', 'pat@co.com'); await guest.fill('#p-phone', '5551234567');
    for (const s of ['#p-eq', '#p-count']) await guest.selectOption(s, { index: 1 }).catch(() => {});
    await guest.locator('#p-co').press('Enter'); await guest.waitForTimeout(600);
    need((await S.sql(`select 1 from company_leads where company='Form Co'`)).length === 1, 'no row was saved');
  });

  console.log('\n— Accounts —');
  await step('sign-up emails a code; a wrong one is refused; the right one signs you in', async () => {
    await fillSignup(drv, 'dan@d.com', 'driver'); await sees(drv, '#f-code', /check your email[\s\S]*dan@d\.com/);
    await drv.fill('#c-code', '000001'); await drv.click('#c-go'); await sees(drv, '#c-msg', /wrong or has expired/);
    await drv.fill('#c-code', lastMail('dan@d.com').code); await drv.click('#c-go'); await drv.waitForURL('**/app/driver');
  });
  await step('"send a new code" waits a minute, then sends one that works', async () => {
    await drv2.clock.install(); await fillSignup(drv2, 'eve@d.com', 'driver'); await sees(drv2, '#c-again', /\(\d+s\)/);
    const first = lastMail('eve@d.com').code; wait60('eve@d.com'); await drv2.clock.runFor(61000); await drv2.click('#c-again');
    await sees(drv2, '#c-msg', /sent/); need(lastMail('eve@d.com').code !== first, 'no second email');
  });
  await step('signing in before confirming asks for the code instead of failing', async () => {
    const p = await person(); await signIn(p, 'eve@d.com'); await sees(p, '#c-msg', /not confirmed yet/);
    await p.fill('#c-code', lastMail('eve@d.com').code); await p.click('#c-go'); await p.waitForURL('**/app/driver'); await p.context().close();
    await signIn(drv2, 'eve@d.com'); await drv2.waitForURL('**/app/driver');
  });
  await step('signing up with an email that has an account says so', async () => {
    await fillSignup(guest, 'dan@d.com', 'driver'); await sees(guest, '#a-msg', /already has an account/);
  });
  await step('forgot password: code plus new password; the old one stops working', async () => {
    const p = await person(); await p.goto(S.BASE + '/app/login'); await p.fill('#a-email', 'eve@d.com'); wait60('eve@d.com'); await p.click('#lnk-reset');
    await sees(p, '#c-title', /set a new password/); await p.fill('#c-code', lastMail('eve@d.com', /recovery/).code); await p.fill('#c-pass', 'brand-new-pass-2'); await p.click('#c-go');
    await p.waitForURL('**/app/driver'); await p.click('#app-signout'); await p.waitForURL('**/app/login');
    await signIn(p, 'eve@d.com', PASS); await sees(p, '#a-msg', /wrong email or password/i);
    await signIn(p, 'eve@d.com', 'brand-new-pass-2'); await p.waitForURL('**/app/driver'); await p.context().close();
  });
  await step('emailed links work too: confirm, and reset', async () => {
    const link = async (email, type) => { const r = await fetch(S.BASE + '/auth/v1/token?grant_type=password', { method: 'POST', headers: { apikey: 'sb_secret_test' }, body: JSON.stringify({ email, password: PASS }) }); const j = await r.json();
      return `${S.BASE}/app/login#access_token=${j.access_token}&refresh_token=x&expires_in=3600&token_type=bearer&type=${type}`; };
    const p = await person(); await fillSignup(p, 'link@c.com', 'carrier'); await sees(p, '#f-code', /check/); S.world.users.get('link@c.com').confirmed = true;
    await p.goto('about:blank'); await p.goto(await link('link@c.com', 'signup')); await p.waitForURL('**/app/carrier');
    await p.goto('about:blank'); await p.goto(await link('link@c.com', 'recovery')); await sees(p, '#c-title', /set a new password/); await p.context().close();
  });
  await step('a crafted sign-in link cannot run code or leave the site', async () => {
    for (const bad of ['javascript:document.title="owned"', 'https://evil.example/', '//evil.example']) {
      const p = await person(); await p.goto(S.BASE + '/app/login?next=' + encodeURIComponent(bad)); await p.fill('#a-email', 'dan@d.com'); await p.fill('#a-pass', PASS); await p.click('#a-go');
      await p.waitForURL('**/app/driver'); need((await p.title()) !== 'owned', 'script ran'); await p.context().close();
    }
  });

  console.log('\n— Driver —');
  await step('cannot publish an empty profile; told what is missing', async () => { await drv.waitForSelector('#p-category input', { state: 'attached' }); await sees(drv, '#st-next', /finish your profile/); await sees(drv, '#st-sub', /not on the board yet/); await drv.click('#st-next [data-go]'); await drv.click('#p-publish'); await sees(drv, '#profile-msg', /add your name/); });
  await step('fill in, save and publish a profile', async () => {
    await driverProfile(drv, { first: 'Dan', last: 'Driver', phone: '(555) 777-8888', city: 'Columbus', state: 'oh', exp: [5, 4], cats: ['local', 'company_driver'], eq: 'Reefer' });
    await drv.click('#p-save'); await sees(drv, '#profile-msg', /^saved/); await drv.click('#p-publish'); await sees(drv, '#status-strip', /on the board/);
    await driverProfile(drv2, { first: 'Eve', last: 'Sapp', phone: '(555) 222-3333', city: 'Dallas', state: 'TX', exp: [1, 2], cats: [], eq: 'Flatbed', sap: true });
    await drv2.uncheck('#p-terms'); await drv2.click('#p-publish'); await sees(drv2, '#profile-msg', /agreement to the terms/); await drv2.check('#p-terms');
    await drv2.click('#p-publish'); await sees(drv2, '#status-strip', /on the board/);
    const [dan, eve] = await S.sql('select category, categories, exp_months, terms_version, terms_accepted_at from driver_profiles order by first_name');
    need(dan.category === 'company_driver' && dan.categories.length === 2 && dan.exp_months === 64, JSON.stringify(dan));
    need(eve.category === 'sap' && eve.exp_months === 14 && eve.terms_version && eve.terms_accepted_at, JSON.stringify(eve));
  });
  await step('save licence details, encrypted, and read them back', async () => {
    await licence(drv, 'OH1234567'); await sees(drv, '#cdl-msg', /saved and encrypted/);
    const [r] = await S.sql('select encode(cdl_number_e, \'escape\') as x from driver_cdl limit 1'); need(!/1234567/.test(r.x), 'stored in the clear');
    await drv.reload(); await tab(drv, 'cdl'); await drv.waitForFunction(() => document.querySelector('#c-number').value === 'OH1234567');
  });

  console.log('\n— Carrier: joining —');
  await step('sign up as a carrier with only an email and password', async () => { await signUp(car, 'sam@acme.com', 'carrier'); await sees(car, '#onboard', /register your company/); });
  await step('USDOT: not in FMCSA, FMCSA down, and found with the whole email; looking up and registering email nobody', async () => {
    await car.fill('#o-usdot', '9999'); await car.click('#o-look'); await sees(car, '#o-found', /no carrier with USDOT 9999/);
    S.world.fmcsaDown = true; await car.fill('#o-usdot', '1111'); await car.click('#o-look'); await sees(car, '#o-found', /could not reach FMCSA/); S.world.fmcsaDown = false;
    await car.click('#o-look'); await sees(car, '#o-found', /ACME FREIGHT LLC[\s\S]*owner@acme\.com/);
  });
  await step('after registering, the portal is filled in without a reload', async () => {
    await car.click('#o-reg'); await says(car, /agree to the terms/); need(!(await S.sql('select 1 from carriers')).length, 'registered without agreeing'); await car.check('#o-terms');
    await car.click('#o-reg'); await sees(car, '#verify-banner', /confirm you are ACME/); need((await S.sql('select terms_version v from carriers'))[0].v === '2026-12-28.2' && !await car.innerText('#terms-ask'), 'agreement not kept'); need(!lastMail('owner@acme.com'), 'emailed the company without being asked'); await sees(car, '#st-door', /ACME FREIGHT LLC[\s\S]*USDOT 1111/); await tab(car, 'find'); await sees(car, '#supply', /from 30 credits/);
    await sees(car, '#results', /2 drivers match/); need(await car.locator('#f-category option').count() > 3, 'category filter is empty');
  });
  await step('an unconfirmed company sees no names, phones or emails', async () => { const t = await car.content(); need(!/Dan|777-8888|dan@d\.com|OH1234567/.test(t), 'private detail on the page'); });
  await step('cannot buy credits or unlock before verifying', async () => { await tab(car, 'credits'); await car.click('[data-pack="starter_60"]'); await sees(car, '#pack-msg', /verify your company/); });
  await step('verification code goes to the FMCSA address; wrong refused, right accepted', async () => {
    await tab(car, 'start');
    await sees(car, '#v-send', /^send code to owner@acme\.com$/);
    await car.click('#v-send'); await sees(car, '#v-msg', /code sent to owner@acme\.com/); const m = lastMail('owner@acme.com'); need(m, 'no email to the FMCSA address');
    await car.fill('#v-code', '000000'); await car.click('#v-check'); await sees(car, '#v-msg', /code is not right/); const [g] = await S.sql(`select attempts from carrier_verifications order by created_at desc limit 1`); need(g.attempts === 1, 'wrong guess not counted'); await car.fill('#v-code', /\d{6}/.exec(m.subject)[0]); await car.click('#v-check');
    await car.waitForFunction(() => !document.querySelector('#verify-banner').innerText); await sees(car, '#st-door', /verified/);
  });
  await step('once confirmed it sees a first name and one letter, but no full name, phone, email or licence', async () => { await tab(car, 'find'); await sees(car, '#results', /Dan D\.[\s\S]*Eve S\.|Eve S\.[\s\S]*Dan D\./); const t = await car.content(); need(!/Dan Driver|Eve Sapp|777-8888|dan@d\.com|OH1234567/.test(t), 'private detail on the page'); });
  await step('same USDOT again opens a support ticket instead of a second account', async () => { const p = await person(); await signUp(p, 'copy@acme.com', 'carrier'); await register(p, '1111'); await sees(p, '#o-found', /already registered/); await p.context().close(); });
  await step('registered while FMCSA was down: asked again later, named, and the code arrives', async () => {
    const p = await person(); await signUp(p, 'ann@late.com', 'carrier'); S.world.fmcsaDown = true; await p.fill('#o-usdot', '3333'); await p.click('#o-look'); await p.check('#o-terms'); await p.click('#o-anyway');
    await sees(p, '#verify-banner', /confirm you are USDOT 3333[\s\S]*FMCSA is not answering/); await p.click('#v-send'); await sees(p, '#v-msg', /FMCSA is not answering right now/); need(!lastMail('boss@late.com'), 'mail sent with no address');
    S.world.fmcsaDown = false; S.world.fmcsaShaky = 2; await p.reload(); await sees(p, '#verify-banner', /confirm you are LATE FREIGHT LLC[\s\S]*code goes to b/); S.world.fmcsaShaky = 0; await sees(p, '#v-send', /^send code to boss@late\.com$/);
    await p.click('#v-send'); await sees(p, '#v-msg', /code sent to b/); need(lastMail('boss@late.com'), 'no email to the FMCSA address'); await p.context().close();
  });
  await step('the send button alone also recovers a company saved without its record', async () => {
    await S.sql(`delete from fmcsa_census where usdot = 3333`); await S.sql(`delete from carrier_verifications where carrier_id = (select id from carriers where usdot = 3333)`); await S.sql(`update carriers set legal_name = 'USDOT 3333', contact_email = null where usdot = 3333`);
    const p = await person(); S.world.fmcsaDown = true; await signIn(p, 'ann@late.com'); await sees(p, '#verify-banner', /FMCSA is not answering/); S.world.fmcsaDown = false; const n = S.world.emails.length;
    await p.click('#v-send'); await sees(p, '#v-msg', /code sent to b/); need(S.world.emails.slice(n).some((m) => m.to === 'boss@late.com' && /LATE FREIGHT/.test(m.text)), 'code not sent, or without the company name'); await p.context().close();
  });
  await step('no FMCSA email: the only way is a request to the admin, and it says 1-2 work days before and after', async () => {
    await signUp(car2, 'bo@beta.com', 'carrier'); await car2.fill('#o-usdot', '2222'); await car2.click('#o-look'); await sees(car2, '#o-found', /no email for this company[\s\S]*request to our admin[\s\S]*expect a response in 1-2 work days/);
    await register(car2, '2222'); await sees(car2, '#verify-banner', /BETA[\s\S]*no email address on file[\s\S]*ask our admin[\s\S]*expect a response in 1-2 work days/); need(!await car2.isVisible('#v-send'), 'offers a code it cannot send');
    await car2.fill('#h-name', 'Bo'); await car2.fill('#h-phone', '5559990000'); await car2.click('#h-send'); await sees(car2, '#v-asked', /request is with our admin[\s\S]*expect a response in 1-2 work days/); need(!await car2.isVisible('#h-send'), 'asks twice');
    await car2.reload(); await sees(car2, '#v-asked', /expect a response in 1-2 work days/); await car2.waitForTimeout(300); need(!await car2.isVisible('#h-send') && !await car2.isVisible('#v-send'), 'forgotten after a reload');
  });
  await step('FMCSA email that no longer exists: the page says so by itself and opens the request; a stranger cannot fake it', async () => {
    const p = await person(); await signUp(p, 'di@dead.com', 'carrier'); await p.fill('#o-usdot', '4444'); await p.click('#o-look'); await sees(p, '#o-found', /no access to that inbox\?[\s\S]*expect a response in 1-2 work days/); await register(p, '4444');
    await p.click('#v-send'); await sees(p, '#v-msg', /code sent to gone@dead\.com/); const m = lastMail('gone@dead.com');
    await p.reload(); await sees(p, '#v-msg', /already sent a code/); need(await p.isVisible('#v-code'), 'nowhere to type a code sent before the reload');
    const tell = (type, email_id, bounce) => fetch(S.BASE + '/api/mail-events', { method: 'POST', body: JSON.stringify({ type, data: { email_id, bounce } }) }).then((r) => r.status);
    const back = async () => (await S.sql('select count(*)::int n from carrier_verifications where bounced_at is not null'))[0].n;
    await Promise.all([tell('email.delivered', m.id), tell('email.bounced', m.id, { type: 'Transient' }), tell('email.bounced', 'x'), tell('email.bounced', '00000000-0000-4000-8000-000000000000')]); need(await back() === 0, 'marked as returned when it was not');
    await p.click('#v-send'); await sees(p, '#v-msg', /code sent to gone/); need(await tell('email.bounced', lastMail('gone@dead.com').id, { type: 'Permanent' }) === 200 && await back() === 1, 'not marked');
    await p.waitForFunction(() => /could not be delivered/.test(document.querySelector('#v-msg').innerText), null, { timeout: 9000 }); need(!await p.isVisible('#v-code') && !await p.isVisible('#v-send') && await p.isVisible('#h-send'), 'request form not opened');
    await p.fill('#h-name', 'Di'); await p.click('#h-send'); await sees(p, '#v-asked', /expect a response in 1-2 work days/); await p.context().close();
  });
  await step('a company FMCSA lists as inactive cannot register, on the page or past it; once fixed at FMCSA it can', async () => {
    const p = await person(); await signUp(p, 'pat@parked.com', 'carrier'); await p.fill('#o-usdot', '5555'); await p.click('#o-look'); await sees(p, '#o-found', /PARKED TRUCKS LLC[\s\S]*inactive/); need(!await p.locator('#o-reg').count(), 'register offered');
    const r = await p.evaluate(() => window.USR.rpc('register_carrier', { p_usdot: 5555, p_terms: '2026-12-28.2' }).then(() => 'registered', (e) => window.USR.clean(e))); need(/inactive/.test(r), r);
    S.world.fmcsa[5555].status_code = 'A'; await p.click('#o-look'); await sees(p, '#o-found', /this is us/); await p.context().close();
  });

  console.log('\n— Carrier: paying —');
  await step('starter pack: charged $30, 60 credits land, and the page says so', async () => {
    await tab(car, 'credits'); await car.click('[data-pack="starter_60"]'); await car.waitForURL('**/__stripe**'); const f = S.world.stripe.at(-1);
    need(f['line_items[0][price_data][unit_amount]'] === '3000', 'price ' + f['line_items[0][price_data][unit_amount]']);
    const r = await hook('checkout.session.completed', paid(f, 'pi_1')); need(r.status === 200, JSON.stringify(r)); need(await credits(1111) === 60, 'credits ' + await credits(1111));
    await car.goto(f.success_url); await sees(car, '#pack-msg', /balance is now 60/);
  });
  await step('Stripe repeating itself adds nothing; a forged message is refused', async () => {
    const o = paid(S.world.stripe.at(-1), 'pi_1'); await hook('checkout.session.completed', o); need(await credits(1111) === 60, 'credited twice');
    need((await hook('checkout.session.completed', { ...o, payment_intent: 'pi_x' }, 'wrong')).status === 400, 'forgery accepted'); need(await credits(1111) === 60, 'forgery credited');
  });
  await step('starter pack disappears after the first purchase; other packs charge the right price', async () => {
    await car.waitForFunction(() => !document.querySelector('[data-pack="starter_60"]') && document.querySelector('[data-pack="pack_200"]'));
    for (const [k, c, n] of [['pack_50', 4900, 50], ['pack_100', 9600, 100], ['pack_200', 18800, 200], ['pack_300', 27600, 300], ['pack_500', 45000, 500]]) {
      await tab(car, 'credits'); await car.click(`[data-pack="${k}"]`); await car.waitForURL('**/__stripe**'); const f = S.world.stripe.at(-1);
      need(+f['line_items[0][price_data][unit_amount]'] === c && +f['metadata[credits]'] === n, k + ' ' + JSON.stringify(f)); if (k === 'pack_200') await hook('checkout.session.completed', paid(f, 'pi_2'));
      await car.goto(f.cancel_url); await sees(car, '#pack-msg', /cancelled/);
    }
    need(await credits(1111) === 260, 'balance ' + await credits(1111));
  });

  console.log('\n— Offers, chat, hiring board, alerts —');
  await step('company profile is saved and previewed', async () => {
    await tab(car, 'company'); await car.fill('#c-about', 'Call us at 555-111-2222'); await car.click('#c-save'); await sees(car, '#company-msg', /phone|email|link/);
    await car.fill('#c-home', '3005550143 call us'); await sees(car, '#f-company', /Home time[\s\S]*Leave out phone numbers/); need(!/3005550143|555-111/.test(await car.innerText('#company-preview')), 'the preview shows a number'); await car.fill('#c-home', '');
    await car.fill('#c-about', 'Family company, steady freight.'); await car.check('#c-equipment input[value="Reefer"]', { force: true }); await car.fill('#c-states', 'oh, pa'); await car.fill('#c-truck', 'Freightliner Cascadia'); await car.fill('#c-year', '2024');
    await car.click('#c-save'); await sees(car, '#company-msg', /saved/); await sees(car, '#company-preview', /steady freight[\s\S]*2024 Freightliner Cascadia[\s\S]*OH/);
  });
  await step('phone numbers are caught the same way on the page and in the database, on both sides', async () => {
    const c = JSON.parse(fs.readFileSync(path.join(__dirname, 'contact-cases.json'), 'utf8')), all = c.refused.concat(c.allowed);
    const page = await car.evaluate((l) => l.map(window.USR.contact), all), db = (await S.sql('select public.has_contact(x) as c from unnest($1::text[]) with ordinality u(x, n) order by n', [all])).map((r) => r.c);
    const wrong = all.map((x, n) => `${x} (page ${page[n]}, database ${db[n]})`).filter((x, n) => page[n] !== n < c.refused.length || db[n] !== n < c.refused.length);
    need(!wrong.length, wrong.join('; '));
    await drv.goto(S.BASE + '/app/driver'); await tab(drv, 'profile'); const pay = await drv.inputValue('#p-pay'), city = await drv.inputValue('#p-city');
    await drv.fill('#p-pay', '555 one two three 4567'); await drv.click('#p-save'); await sees(drv, '#profile-msg', /Leave out phone numbers/);
    await drv.fill('#p-pay', pay); await drv.fill('#p-city', 'Columbus 5551234567'); await drv.click('#p-save'); await sees(drv, '#profile-msg', /name of the city/);
    need(!/5551234567/.test(await drv.innerText('#preview')), 'the preview shows a number');
    await drv.fill('#p-city', city); await drv.click('#p-save'); await sees(drv, '#profile-msg', /^saved/);
  });
  await step('post an offer; both drivers see it with their own score', async () => {
    await tab(car, 'offers'); await sees(car, '#offer-list', /post your first offer/); await car.click('#o-new');
    await car.fill('#e-title', 'Reefer OTR, home weekly'); await car.selectOption('#e-category', 'company_driver'); await car.selectOption('#e-equipment', 'Reefer'); await car.selectOption('#e-route', 'OTR'); await car.fill('#e-pay', '$0.68 a mile');
    await car.click('#e-save'); await sees(car, '#offer-list', /Reefer OTR, home weekly[\s\S]*open/);
    await drv.goto(S.BASE + '/app/driver'); await tab(drv, 'offers'); await sees(drv, '#offer-list', /Reefer OTR[\s\S]*ACME FREIGHT LLC[\s\S]*Verified/); const a = parseInt(await drv.innerText('#offer-list .ring b'), 10);
    await drv2.goto(S.BASE + '/app/driver'); await tab(drv2, 'offers'); await sees(drv2, '#offer-list', /does not match[\s\S]*Equipment/); const b = parseInt(await drv2.innerText('#offer-list .ring b'), 10); need(a >= 9 && b <= 3, `scores ${a} and ${b}`);
    await drv.click('#offer-list [data-co]'); await sees(drv, '#sheet-b', /ACME FREIGHT LLC[\s\S]*steady freight/); need(!/owner@acme|555111/i.test(await drv.innerText('#sheet')), 'company contact shown');
  });
  let dan;
  await step('"I\'m interested" reaches the company, on its page and on its phone, without a phone number', async () => {
    const boss = await phone(car, 'boss'); dan = await phone(drv, 'dan');
    await tab(drv, 'offers'); await drv.click('#offer-list [data-want]'); await says(drv, /we told ACME/); const m = await boss.got(); need(/interested/.test(m.title) && /Reefer OTR/.test(m.body) && m.url === '/app/carrier#offers', JSON.stringify(m));
    await car.goto(S.BASE + '/app/carrier'); await sees(car, '#st-news', /interest in .Reefer OTR/); await tab(car, 'offers'); await sees(car, '#offer-list', /Dan D\./); need(!/777-8888|Dan Driver/.test(await car.content()), 'private detail on the page');
    need(await car.innerText('.tab[data-panel="offers"] .pip') === '1', 'no badge');
  });
  await step('score every driver against the offer, and the map filters by state', async () => {
    await car.click('[data-match]'); await car.waitForFunction(() => document.querySelectorAll('#results .ring').length === 2); need(/Columbus/.test(await car.innerText('#results .dcard')), 'best fit is not first');
    await car.click('#map [data-st="TX"]'); await sees(car, '#results', /1 driver match[\s\S]*Dallas/); await car.click('#map [data-st="TX"]'); await sees(car, '#results', /2 drivers match/);
  });
  await step('looking at a driver counts as a view, once, and the driver is not told who', async () => {
    await car2.goto(S.BASE + '/app/carrier'); await tab(car2, 'find'); for (let i = 0; i < 2; i++) { await car2.locator('.dcard', { hasText: 'Columbus' }).locator('[data-turn]').nth(i).click(); await car2.waitForTimeout(700); if (i) await car2.reload(); }
    await drv.goto(S.BASE + '/app/driver'); await drv.waitForFunction(() => document.querySelector('#n-views').textContent === '1'); need(!/BETA/.test(await drv.innerText('#panel-start')), 'names the company');
  });
  await step('"in 2 weeks" and "ready now" are one tap, and companies can filter on it', async () => {
    await drv2.goto(S.BASE + '/app/driver'); await drv2.locator('#st-avail label', { hasText: 'In 2 weeks' }).click(); await says(drv2, /companies now see/); await drv.locator('#st-avail label', { hasText: 'Ready now' }).click(); await says(drv, /ready now/);
    await tab(car, 'find'); await car.click('#f-clear'); await car.selectOption('#f-ready', '0'); await car.click('#f-search'); await sees(car, '#results', /1 driver match[\s\S]*Ready now/); await car.click('#f-clear');
  });
  await step('a saved search tells the company when a new driver fits', async () => {
    await car2.selectOption('#f-equipment', 'Tanker'); await car2.click('#f-save'); await sees(car2, '#saved', /Tanker/);
    await mailRun(); need(!lastMail('bo@beta.com', /new driver|Tanker/i), 'alert with nobody new');
    await S.sql(`insert into auth.users (id, email) values ('cccccccc-0000-0000-0000-00000000000c', 'tia@d.com')`); await S.sql(`insert into profiles (id, role) values ('cccccccc-0000-0000-0000-00000000000c', 'driver') on conflict (id) do update set role = 'driver'`);
    await S.sql(`insert into driver_profiles (id, user_id, first_name, last_name, phone, city, state, exp_months, equipment, routes, categories, terms_version, terms_accepted_at, is_published) select 'cccccccc-0000-0000-0000-00000000000c', 'cccccccc-0000-0000-0000-00000000000c', 'Tia', 'Tank', '5550007777', 'Reno', 'NV', 40, '{Tanker}', '{OTR}', '{company_driver}', terms_version, now(), true from driver_profiles where first_name = 'Dan'`);
    await mailRun(); const m = lastMail('bo@beta.com', /driver/i); need(m && /Tanker/.test(m.subject + m.text) && !/Tia|7777/.test(m.text), JSON.stringify(m)); const n = S.world.emails.length; await mailRun(); need(!S.world.emails.slice(n).some((x) => x.to === 'bo@beta.com'), 'told twice');
    await car2.click('#saved [data-drop]'); await car2.waitForFunction(() => !/Tanker/.test(document.querySelector('#saved').innerText)); await S.sql(`delete from auth.users where email = 'tia@d.com'`); need((await S.sql(`select 1 from driver_profiles where first_name = 'Tia'`)).length === 0, 'profile outlived its account');
  });

  console.log('\n— Finding and contacting a driver —');
  await step('every search filter', async () => {
    await tab(car, 'find'); await sees(car, '#results', /2 drivers match/);
    const t = async (set, re) => { await car.click('#f-clear'); await set(); await car.click('#f-search'); await sees(car, '#results', re); };
    await t(() => car.fill('#f-state', 'tx'), /1 driver match[\s\S]*Dallas/); await t(() => car.selectOption('#f-exp', '3'), /1 driver match[\s\S]*Columbus/);
    await t(() => car.selectOption('#f-equipment', 'Flatbed'), /1 driver match[\s\S]*Dallas/); await t(() => car.check('#f-sap', { force: true }), /1 driver match[\s\S]*SAP/);
    await t(() => car.selectOption('#f-category', 'company_driver'), /1 driver match[\s\S]*Columbus/); await t(() => car.selectOption('#f-route', 'Local'), /nothing matches/);
    await car.click('#f-clear'); await sees(car, '#results', /2 drivers match/);
  });
  await step('request a CDL; the driver is emailed and pointed to the site', async () => {
    for (const c of ['Columbus', 'Dallas']) { await car.locator('.dcard', { hasText: c }).locator('[data-ask]').click(); await car.waitForFunction((n) => [...document.querySelectorAll('.dcard')].filter((d) => /Requested/.test(d.innerText)).length === n, c === 'Columbus' ? 1 : 2); }
    const r = await mailRun(); need(r.sent >= 2 && !r.failed && !r.unknown, JSON.stringify(r)); need(/ACME/.test(lastMail('dan@d.com', /ACME|CDL|carrier/i).text), 'email does not name the carrier');
  });
  await step('a driver with no licence saved is told to add it before approving', async () => {
    await drv2.reload(); await tab(drv2, 'requests'); await sees(drv2, '#req-list', /add your licence first/); await drv2.check('[data-consent]'); need(await drv2.locator('[data-approve]').isDisabled(), 'can approve with nothing to share');
    await licence(drv2, 'TX7654321'); await sees(drv2, '#cdl-msg', /saved/); await tab(drv2, 'requests'); await drv2.waitForFunction(() => !/Add your licence/.test(document.querySelector('#req-list').innerText));
  });
  await step('driver must tick the consent naming that carrier, then approves', async () => {
    for (const d of [drv, drv2]) { await d.goto(S.BASE + '/app/driver'); await tab(d, 'requests'); await sees(d, '#req-list', /ACME FREIGHT LLC/); need(await d.locator('[data-approve]').isDisabled(), 'approve is open without consent');
      await d.check('[data-consent]'); await d.click('[data-approve]'); await sees(d, '#req-list', /approved/); }
  });
  await step('carrier sees the licence details, and still no phone number', async () => {
    await car.goto(S.BASE + '/app/carrier'); await sees(car, '#st-next', /said yes|approved/); await deal(car, 'Columbus'); await sees(car, '#sheet-b', /approved/); await car.click('#sheet [data-cdl]');
    await sees(car, '#sheet-b', /Dan Driver[\s\S]*OH1234567[\s\S]*Apr 5, 1990/); need(!/777-8888/.test(await car.content()), 'phone shown before payment');
  });
  await step('unlock: 60 credits spent, phone shown, driver told', async () => {
    await deal(car, 'Columbus'); await car.click('#sheet [data-unlock]'); await sees(car, '#ask', /not refunded[\s\S]*48 hours/); need(await credits(1111) === 260, 'charged before the answer'); await car.click('#ask-no'); await car.click('#sheet [data-unlock]'); await car.click('#ask-yes');
    await sees(car, '#sheet-b', /777-8888/); await sees(car, '#sheet-h', /Dan Driver/);
    need(await credits(1111) === 200, 'balance ' + await credits(1111)); await mailRun(); need(/ACME/.test(lastMail('dan@d.com').text), 'driver not told'); await drv.goto(S.BASE + '/app/driver'); await sees(drv, '#st-news', /ACME FREIGHT LLC paid to reach you/); await tab(drv, 'profile'); await sees(drv, '#status-strip', /ACME FREIGHT LLC paid to reach you/); need(!await drv.locator('[data-nocall]').count(), 'asked before a day has passed');
  });
  await step('unlocking the same driver again is free', async () => { await car.evaluate((id) => window.USR.rpc('unlock_contact', { p_driver: id }), (await S.sql(`select id from driver_profiles where first_name = 'Dan'`))[0].id).catch(() => {}); need(await credits(1111) === 200, 'charged twice'); });
  await step('other carriers see that driver as taken', async () => { await car2.goto(S.BASE + '/app/carrier'); await tab(car2, 'find'); await sees(car2, '#results', /1 driver match/); await car2.uncheck('#f-free', { force: true }); await car2.click('#f-search'); await sees(car2, '#results', /in contact with another carrier/); });
  await step('"Yes, I contacted them" holds the driver for five days', async () => { await tab(car, 'start'); await sees(car, '#st-next', /did you reach Dan Driver/); await deal(car, 'Dan Driver'); await sees(car, '#sheet-b', /did you contact this driver[\s\S]*48 hours/); need(/\d\dh/.test(await car.innerText('#sheet .ring')), 'no countdown'); await car.click('#sheet [data-confirm]'); await sees(car, '#sheet-b', /held for you until/); });
  await step('no answer in 48 hours: reminder emails, then the timer releases the driver', async () => {
    await deal(car, 'Dallas'); await car.click('#sheet [data-unlock]'); await car.click('#ask-yes'); await sees(car, '#sheet-h', /Eve Sapp/); await mailRun(); need(lastMail('sam@acme.com', /contact|reach|driver/i), 'carrier never asked');
    await S.sql(`update contact_unlocks set prompt_due_at = now() - interval '1 minute' where contact_confirmed_at is null`); await S.job('release-expired-holds'); await car2.click('#f-clear'); await sees(car2, '#results', /Dallas/);
    await car.goto(S.BASE + '/app/carrier'); await deal(car, 'Eve Sapp'); await sees(car, '#sheet-b', /released back to the board/);
  });

  await step('chat opens only after an unlock, and works both ways, on the phone too', async () => {
    await tab(car2, 'chat'); await sees(car2, '#chat-app', /./); need(!/Dan/.test(await car2.innerText('#chat-app')), 'chat without an unlock');
    await deal(car, 'Dan Driver'); await car.click('#sheet [data-chat]'); await car.fill('#chat-in', 'Hello Dan, can you talk today?'); await car.click('#chat-send'); await sees(car, '#msgs', /can you talk today/);
    const m = await dan.got(); need(/wrote to you/.test(m.body) && !/talk today/.test(m.body) && m.url === '/app/driver#chat', JSON.stringify(m));
    await drv.goto(S.BASE + '/app/driver'); await sees(drv, '#st-next', /ACME FREIGHT LLC wrote to you/); await tab(drv, 'chat'); await drv.locator('#chat-list [data-thread]').first().click(); await sees(drv, '#msgs', /can you talk today/);
    await drv.fill('#chat-in', 'Yes, after 5 <b>PM</b>'); await drv.click('#chat-send'); await car.waitForFunction(() => /after 5 <b>PM<\/b>/.test(document.querySelector('#msgs').innerText), null, { timeout: 9000 });
  });
  await step('hired: the driver is told, the board moves, and it can be put right', async () => {
    await deal(car, 'Dan Driver'); await car.click('#sheet [data-out="hired"]'); await car.click('#ask-yes'); await sees(car, '#board [data-col="hired"]', /Dan Driver/); const m = await dan.got(); need(/hired/.test(m.body), JSON.stringify(m));
    await drv.goto(S.BASE + '/app/driver'); await sees(drv, '#st-news', /marked you as hired/); await S.sql(`update contact_unlocks set outcome = null, hired_at = null`);
  });
  await step('the driver can close a chat; a phone that said no is forgotten', async () => {
    await tab(drv, 'chat'); await drv.locator('#chat-list [data-thread]').first().click(); await drv.click('#chat-close'); await drv.click('#ask-yes'); await sees(drv, '#chat-app', /closed/);
    await car.goto(S.BASE + '/app/carrier'); await tab(car, 'chat'); await car.locator('#chat-list [data-thread]').first().click(); await sees(car, '#chat-app', /closed/); await S.sql('update contact_unlocks set chat_closed_at = null');
    S.world.pushGone = true; await S.sql(`select notify_enqueue('contact_unlocked', id, email, gen_random_uuid(), '{"carrier":"X"}'::jsonb) from auth.users where email = 'dan@d.com'`); await mailRun(); S.world.pushGone = false;
    need((await S.sql('select 1 from push_subscriptions where endpoint = $1', [dan.endpoint])).length === 0, 'kept a dead phone');
  });
  await step('it installs as an app: manifest, icons and its helper file load', async () => {
    const r = await drv.evaluate(async () => { const m = await (await fetch(document.querySelector('link[rel=manifest]').href)).json(); const ok = []; for (const i of m.icons) ok.push((await fetch(new URL(i.src, location.origin + '/app/'))).status); const reg = await navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }); await navigator.serviceWorker.ready; return { m, ok, scope: reg.scope, key: (await (await fetch('/api/push')).json()).key }; });
    need(r.ok.every((x) => x === 200) && r.m.display === 'standalone' && /\/app\/$/.test(r.scope) && r.key.length === 87, JSON.stringify(r)); need((await fetch(S.BASE + '/api/push', { method: 'POST' })).status === 401, 'anyone can trigger pushes');
  });

  console.log('\n— Refunds —');
  await step('no response after 7 days: credits come back once', async () => {
    const before = await credits(1111); await S.sql(`update contact_unlocks set unlocked_at = now() - interval '8 days'`); await car.goto(S.BASE + '/app/carrier'); await deal(car, 'Eve Sapp');
    await car.fill('#sheet .note-in', 'Called Monday and Tuesday'); await car.click('#sheet [data-refund]'); await sees(car, '#sheet-b', /refunded\. you keep/); need(await credits(1111) === before + 30, `${before} -> ${await credits(1111)}`);
  });
  await step('said "I contacted them": goes to support, 1-2 work days', async () => { await deal(car, 'Dan Driver'); await sees(car, '#sheet-b', /1-2 work days/); await car.fill('#sheet .note-in', 'Voicemail only'); await car.click('#sheet [data-refund]'); await says(car, /1-2 work days/); });

  console.log('\n— Operator —');
  await step('drivers and carriers are kept out of the operations console', async () => { await drv.goto(S.BASE + '/app/admin'); await drv.waitForTimeout(700); need(!/Revenue/.test(await drv.innerText('body')), 'driver can see it'); });
  await step('operator signs in and sees today\'s work', async () => { await signIn(op, 'admin@us-unitedservices.com', 'operator-pass'); await op.waitForURL('**/app/admin'); await sees(op, '#stats', /carriers[\s\S]*drivers/); await sees(op, '#verify-list', /BETA HAULING[\s\S]*asked for help[\s\S]*5553334444/); await sees(op, '#ticket-list', /duplicate usdot/); await sees(op, '#dispute-list', /ACME/); });
  await step('mark a carrier verified by phone', async () => { await op.locator('#verify-list .qrow', { hasText: 'BETA' }).locator('.note-in').fill('Spoke to Bo on SAFER number'); await op.locator('#verify-list .qrow', { hasText: 'BETA' }).locator('[data-verify]').click(); await op.waitForFunction(() => !/BETA/.test(document.querySelector('#verify-list').innerText)); need((await S.sql('select status from carriers where usdot=2222'))[0].status === 'verified', 'not verified');
    await mailRun(); const m = lastMail('bo@beta.com', /is verified/); need(m && /BETA HAULING INC/.test(m.text), 'the company was not told'); });
  await step('close a support ticket', async () => { const n = await op.locator('[data-ticket]').count(); await op.locator('[data-ticket]').first().click(); await op.waitForFunction((k) => document.querySelectorAll('[data-ticket]').length === k - 1, n); });
  await step('approve a refund, once', async () => { const b = await credits(1111); await op.locator('#dispute-list .note-in').first().fill('Checked the call log'); await op.click('[data-dispute][data-ok="1"]'); await sees(op, '#dispute-list', /no open disputes/); need(await credits(1111) === b + 60, 'balance wrong'); await car.goto(S.BASE + '/app/carrier'); await deal(car, 'Dan Driver'); await car.waitForTimeout(600); need(await car.locator('[data-refund]').count() === 0, 'can claim again'); });
  await step('add credits by hand; block and unblock a carrier', async () => {
    await tab(op, 'carriers'); const row = () => op.locator('#carrier-list .qrow', { hasText: 'BETA' }); await row().locator('[id^="amt-"]').fill('100'); await row().locator('[id^="note-"]').fill('Goodwill'); await row().locator('[data-adj]').click(); await op.waitForFunction(() => /BETA[\s\S]*?Balance\s*100/i.test(document.querySelector('#carrier-list').innerText));
    await row().locator('[id^="note-"]').fill('Test block'); await row().locator('[data-block]').click(); await op.waitForSelector('[data-unblock]'); await car2.goto(S.BASE + '/app/carrier'); await tab(car2, 'find'); await car2.locator('[data-ask]').first().click(); await says(car2, /blocked/);
    await row().locator('[id^="note-"]').fill('Done'); await row().locator('[data-unblock]').click(); await op.waitForFunction(() => !document.querySelector('[data-unblock]'));
  });
  await step('no Stripe yet: carrier asks for a pack, operator confirms the money, credits land once', async () => {
    const key = S.env.STRIPE_SECRET_KEY, b = await credits(2222); delete S.env.STRIPE_SECRET_KEY;
    try {
      await car2.goto(S.BASE + '/app/carrier'); await tab(car2, 'credits'); await car2.click('[data-pack="pack_100"]');
      await sees(car2, '#pack-msg', /request sent: 100 credits for \$96[\s\S]*bo@beta\.com/); need(await credits(2222) === b, 'credited before paying');
      await op.goto(S.BASE + '/app/admin'); const row = op.locator('#ticket-list .qrow', { hasText: 'Wants to buy' }), pay = row.locator('[data-paid]'); await pay.waitFor();
      need(/\$96 received, add 100 credits/i.test(await pay.innerText()), await row.innerText());
      if (process.env.SHOT) { await op.screenshot({ path: process.env.SHOT + '/order-admin.png' }); await car2.screenshot({ path: process.env.SHOT + '/order-carrier.png' }); }
      await pay.click(); await sees(op, '#ticket-list', /say how they paid/); need(await credits(2222) === b, 'credited without a reference');
      await row.locator('.note-in').fill('Bank transfer, ref 881'); await pay.click(); await op.waitForFunction(() => !document.querySelector('[data-paid]'));
      need(await credits(2222) === b + 100, 'balance ' + await credits(2222));
      await car2.reload(); await tab(car2, 'credits'); await sees(car2, '#ledger', /\+100/);
    } finally { S.env.STRIPE_SECRET_KEY = key; }
  });
  await step('the operator hears about orders and calls for help, by email and on the phone', async () => {
    const mine = await phone(op, 'op'), me = 'admin@us-unitedservices.com'; await mailRun();
    const m = lastMail(me, /BETA HAULING INC wants to buy 100 credits/); need(m && /\$96\.00[\s\S]*Email: bo@beta\.com[\s\S]*\/app\/admin/.test(m.text), JSON.stringify(m)); need(lastMail(me, /BETA HAULING INC asks you to verify them/) && lastMail(me, /second sign-up for ACME/i) && lastMail(me, /60 credits back/), 'help, duplicate or dispute not told');
    const key = S.env.STRIPE_SECRET_KEY; delete S.env.STRIPE_SECRET_KEY; try { await tab(car2, 'credits'); await car2.click('[data-pack="pack_200"]'); await sees(car2, '#pack-msg', /request sent: 200/); } finally { S.env.STRIPE_SECRET_KEY = key; }
    const n = await mine.got(); need(/wants to buy 200 credits/.test(n.title) && n.url === '/app/admin#today', JSON.stringify(n));
    await op.goto(S.BASE + '/app/admin#settings'); await op.reload(); await sees(op, '#s-to', /admin@us-unitedservices\.com/); need(!await op.locator('#s-gone').count(), 'offers to delete the operator');
  });
  await step('operator sees the jobs companies posted, who is interested, and who was hired', async () => {
    await S.sql(`update contact_unlocks set outcome = 'hired', hired_at = now() where driver_id = (select id from driver_profiles where first_name = 'Eve')`);
    await op.goto(S.BASE + '/app/admin'); await tab(op, 'jobs'); await sees(op, '#job-list', /ACME FREIGHT LLC[\s\S]*Interested\s*1/); await sees(op, '#hire-list', /ACME FREIGHT LLC[\s\S]*Dallas, TX/);
    need(!/Dan|Eve/.test(await op.innerText('#panel-jobs')), 'name shown'); await S.sql(`update contact_unlocks set outcome = null, hired_at = null`);
  });
  await step('driver list hides names; audit log records what happened', async () => { await tab(op, 'drivers'); await sees(op, '#driver-list', /CDL on file/); need(!/Dan|Eve/.test(await op.innerText('#driver-list')), 'name shown'); await tab(op, 'audit'); await sees(op, '#panel-audit', /contact unlocked|contact_unlocked/); need(!/invalid/i.test(await op.innerText('#panel-audit')), 'dates unreadable'); });
  await step('the original /admin still works: sees leads, adds an opening', async () => {
    const p = await person(); await p.goto(S.BASE + '/admin'); const f = p.locator('#login-form input'); await f.nth(0).fill('admin'); await f.nth(1).fill('operator-pass'); await p.click('#login-btn'); await p.waitForSelector('#f-company'); await p.click('.atab[data-tab="leads"]'); await sees(p, '#lead-list', /Lead One/); await p.click('.lsw[data-leads="company"]'); await sees(p, '#lead-list', /Form Co/); await p.click('.atab[data-tab="offers"]');
    await p.fill('#f-company', 'New Opening LLC'); await p.fill('#f-location', 'Ohio'); await p.click('#offer-submit'); await p.waitForFunction(() => /New Opening LLC/.test(document.querySelector('#offer-list').textContent)).catch(async () => { throw new Error('form says: ' + await p.innerText('#offer-msg') + ' / list: ' + (await p.innerText('#offer-list')).slice(0, 200)); }); await p.context().close(); await guest.goto(S.BASE + '/offers'); await sees(guest, 'body', /New Opening LLC/);
  });

  console.log('\n— Afterwards —');
  await step('driver withdraws permission; the licence can no longer be read', async () => { await drv.goto(S.BASE + '/app/driver'); await tab(drv, 'requests'); await drv.click('[data-revoke]'); await drv.click('#ask-yes'); await drv.waitForFunction(() => !document.querySelector('[data-revoke]')); await sees(drv, '#req-list', /revoked|withdrew/); const r = await car.evaluate(async (id) => window.USR.rpc('get_driver_cdl', { p_driver: id }).then((x) => 'got ' + JSON.stringify(x), (e) => 'no'), (await S.sql(`select id from driver_profiles where first_name = 'Dan'`))[0].id); need(r === 'no' || r === 'got []', r); });
  await step('settings: a driver connects another email; wrong code refused; alerts then go there', async () => {
    await drv2.goto(S.BASE + '/app/driver#settings'); await sees(drv2, '#s-to', /eve@d\.com/);
    await drv2.click('#s-change'); await drv2.fill('#s-mail', 'not an email'); await drv2.click('#s-send'); await sees(drv2, '#s-mail-msg', /enter an email address/);
    await drv2.fill('#s-mail', 'Eve.Alerts@d.com'); await drv2.click('#s-send'); await sees(drv2, '#s-mail-msg', /sent a code to eve\.alerts@d\.com/);
    const m = lastMail('eve.alerts@d.com', /code/); need(m && !/eve@d\.com/.test(m.text), 'mail names the account: ' + JSON.stringify(m)); const code = m.subject.slice(0, 6);
    await drv2.fill('#s-code', code === '000000' ? '111111' : '000000'); await drv2.click('#s-confirm'); await sees(drv2, '#s-mail-msg', /not right/);
    need((await drv2.innerText('#s-to')) === 'eve@d.com', 'moved before it was confirmed');
    await drv2.fill('#s-code', code); await drv2.click('#s-confirm'); await sees(drv2, '#s-mail-msg', /connected/); await sees(drv2, '#s-to', /eve\.alerts@d\.com/); await sees(drv2, '#s-login', /^eve@d\.com$/);
    await S.sql(`select notify_enqueue('contact_unlocked', id, email, gen_random_uuid(), '{"carrier":"Test Co"}'::jsonb) from auth.users where email = 'eve@d.com'`); await mailRun();
    need(lastMail('eve.alerts@d.com', /Test Co/) && !lastMail('eve@d.com', /Test Co/), 'the alert went to the wrong place');
    await drv2.click('#s-clear'); await sees(drv2, '#s-mail-msg', /now go to eve@d\.com/);
  });
  await step('settings: change password; the old one stops working', async () => {
    const go = async (o, n, n2) => { await drv2.fill('#s-old', o); await drv2.fill('#s-new', n); await drv2.fill('#s-new2', n2); await drv2.click('#s-pass-go'); };
    await go('wrong-password', 'third-pass-333', 'third-pass-333'); await sees(drv2, '#s-pass-msg', /current password is not right/);
    await go('brand-new-pass-2', 'third-pass-333', 'something-else-4'); await sees(drv2, '#s-pass-msg', /do not match/);
    await go('brand-new-pass-2', 'third-pass-333', 'third-pass-333'); await sees(drv2, '#s-pass-msg', /password changed/);
    const p = await person(); await signIn(p, 'eve@d.com', 'brand-new-pass-2'); await sees(p, '#a-msg', /wrong email or password/); await signIn(p, 'eve@d.com', 'third-pass-333'); await p.waitForURL('**/app/driver'); await p.context().close();
    await drv2.reload(); await sees(drv2, '#s-login', /eve@d\.com/);
  });
  await step('settings: a carrier turns off answer emails', async () => {
    await car2.goto(S.BASE + '/app/carrier'); await tab(car2, 'settings'); await sees(car2, '#s-to', /bo@beta\.com/); need(await car2.isHidden('#verify-banner'), 'banner on settings');
    await car2.uncheck('#s-alerts'); await sees(car2, '#s-alerts-msg', /alerts are off/); await car2.reload(); await sees(car2, '#s-login', /bo@beta/); need(!(await car2.isChecked('#s-alerts')), 'not remembered');
  });
  await step('a declined request is final', async () => { await car2.goto(S.BASE + '/app/carrier'); await tab(car2, 'find'); await sees(car2, '#results', /Dallas/); await car2.locator('.dcard', { hasText: 'Dallas' }).locator('[data-ask]').click(); await sees(car2, '#results', /requested/); await drv2.goto(S.BASE + '/app/driver'); await tab(drv2, 'requests'); await sees(drv2, '#req-list', /BETA/); await drv2.locator('.card', { hasText: 'BETA' }).locator('[data-decline]').click(); await sees(drv2, '#req-list', /declined/); await car2.goto(S.BASE + '/app/carrier'); await tab(car2, 'hiring'); await car2.click('#board summary'); await car2.locator('#board .closed .bcard', { hasText: 'Dallas' }).click(); await sees(car2, '#sheet-b', /the driver declined/); await mailRun(); need(!lastMail('bo@beta.com', /declined your CDL/), 'answer emailed although switched off'); });
  await step('driver turns alerts off, and unpublishes', async () => { await tab(drv2, 'profile'); await drv2.uncheck('#p-alerts', { force: true }); await sees(drv2, '#profile-msg', /alerts off/); need(!(await drv2.isChecked('#s-alerts')), 'settings disagrees'); await drv2.click('#p-publish'); await sees(drv2, '#profile-msg', /hidden/); await car2.goto(S.BASE + '/app/carrier'); await tab(car2, 'find'); await car2.waitForTimeout(800); need(!/Dallas/.test(await car2.innerText('#results')), 'still listed'); });
  await step('a Stripe refund takes the credits back', async () => { const b = await credits(1111); await hook('charge.refunded', { payment_intent: 'pi_2' }); need(await credits(1111) === Math.max(0, b - 200), `${b} -> ${await credits(1111)}`); });
  await step('signed-in users cannot read leads, other people\'s rows, secrets or the FMCSA emails', async () => {
    const r = await car.evaluate(async () => { const o = {}; for (const t of ['driver_leads', 'company_leads', 'driver_profiles', 'driver_cdl', 'app_secrets', 'fmcsa_census', 'notifications', 'audit_log', 'support_tickets', 'carrier_verifications']) { const x = await window.USR.sb.from(t).select('*'); o[t] = (x.data || []).length; } o.carriers = (await window.USR.sb.from('carriers').select('*')).data.length;
      for (const [t, v] of [['carriers', { credits: 9999 }], ['profiles', { role: 'admin' }]]) await window.USR.sb.from(t).update(v).neq('id', '00000000-0000-0000-0000-000000000000'); return o; });
    need(r.carriers === 1, 'sees other carriers'); delete r.carriers; need(Object.values(r).every((n) => n === 0), JSON.stringify(r)); need((await S.sql('select 1 from carriers where credits = 9999')).length === 0, 'gave itself credits'); need((await S.sql(`select 1 from profiles where role='admin'`)).length === 1, 'made itself operator');
  });
  await step('nobody can write through a view, or to a row that is not theirs', async () => {
    const [before] = await S.sql(`select (select count(*) from driver_leads) l, (select count(*) from driver_profiles) d, (select string_agg(city, ',' order by id) from driver_profiles) c`);
    for (const p of [guest, car]) await p.evaluate(async () => { const sb = window.usrSupabase, no = '00000000-0000-0000-0000-000000000000';
      for (const v of ['driver_search', 'my_cdl_requests', 'company_cards', 'carrier_offers', 'messages', 'offer_interest', 'driver_views', 'driver_profiles', 'driver_leads', 'offers', 'contact_unlocks', 'credit_ledger']) { await sb.from(v).update({ city: 'X', location: 'X', status: 'X' }).neq('id', no); await sb.from(v).update({ city: 'X' }).neq('id', no); await sb.from(v).delete().neq('id', no); } });
    const [after] = await S.sql(`select (select count(*) from driver_leads) l, (select count(*) from driver_profiles) d, (select string_agg(city, ',' order by id) from driver_profiles) c`);
    need(JSON.stringify(before) === JSON.stringify(after), JSON.stringify([before, after]));
  });
  await step('someone signed in can still use the public application form', async () => {
    const r = await drv2.evaluate(async () => (await window.usrSupabase.from('driver_leads').insert({ ref: 'USR-9', name: 'Eve', phone: '5550009999', email: 'eve@d.com' })).error); need(!r, JSON.stringify(r));
  });
  await step('"Nobody called me": support is told, and puts the driver back on the board', async () => {
    await S.sql(`insert into contact_unlocks (carrier_id, driver_id, credits_spent, category, unlocked_at, prompt_due_at, contact_confirmed_at, lock_expires_at, status)
      select c.id, d.id, 60, 'company_driver', now() - interval '26 hours', now() + interval '22 hours', now(), now() + interval '4 days', 'confirmed' from carriers c, driver_profiles d where c.usdot = 2222 and d.first_name = 'Dan'`);
    const b = await credits(2222); await drv.goto(S.BASE + '/app/driver'); await sees(drv, '#st-next', /did BETA HAULING INC call you/); await drv.click('#st-next [data-go]');
    await drv.click('[data-nocall]'); await drv.fill('#ask-note', 'No missed calls'); await drv.click('#ask-yes'); await says(drv, /1-2 work days/); await sees(drv, '#status-strip', /you told us nobody called/);
    await mailRun(); const m = lastMail('admin@us-unitedservices.com', /BETA HAULING INC never called/); need(m && /5553334444/.test(m.text) && /No missed calls/.test(m.text) && !/Dan|777-8888/.test(m.text), JSON.stringify(m));
    await op.goto(S.BASE + '/app/admin'); await sees(op, '#dispute-list', /raised by the driver[\s\S]*No missed calls/); await op.locator('#dispute-list .note-in').first().fill('They admit it'); await op.click('[data-dispute][data-ok="1"]'); await sees(op, '#dispute-list', /no open disputes/);
    need((await S.sql(`select released_at from contact_unlocks where driver_disputed_at is not null`))[0].released_at && await credits(2222) === b, 'not released, or credits moved'); await drv.reload(); await tab(drv, 'profile'); await sees(drv, '#status-strip', /you are on the board/);
  });
  await step('a company registered before the terms were asked agrees once', async () => {
    await S.sql(`update carriers set terms_version = null where usdot = 2222`); await car2.goto(S.BASE + '/app/carrier'); await sees(car2, '#terms-ask', /agree to the terms/); await car2.click('#t-go'); await says(car2, /tick the box/);
    await car2.check('#o-terms'); await car2.click('#t-go'); await says(car2, /all set/); await car2.reload(); await sees(car2, '#st-door', /BETA/); need(!await car2.innerText('#terms-ask'), 'asked again');
  });
  await step('delete my account, driver: wrong password refused, then everything personal is gone', async () => {
    await S.sql(`update contact_unlocks set released_at = null, status = 'active' where driver_id = (select id from driver_profiles where first_name = 'Eve')`);
    await drv2.goto(S.BASE + '/app/driver#settings'); await drv2.reload(); await sees(drv2, '#s-login', /eve@d\.com/); await drv2.click('#s-gone'); await drv2.fill('#s-gone-pass', 'not-it-123'); await drv2.click('#s-gone-go'); await sees(drv2, '#s-gone-msg', /tick the box/);
    await drv2.check('#s-gone-sure'); await drv2.click('#s-gone-go'); await sees(drv2, '#s-gone-msg', /current password is not right/); need((await S.sql(`select 1 from auth.users where email = 'eve@d.com'`)).length, 'deleted with a wrong password');
    await drv2.fill('#s-gone-pass', 'third-pass-333'); await drv2.click('#s-gone-go'); await drv2.waitForURL('**/app/login?deleted=1'); await sees(drv2, '#a-msg', /has been deleted/);
    await signIn(drv2, 'eve@d.com', 'third-pass-333'); await sees(drv2, '#a-msg', /wrong email or password/);
    need(!(await S.sql(`select 1 from driver_profiles d where to_jsonb(d)::text ~ 'Eve|Sapp|eve@d'`)).length && !(await S.sql(`select 1 from notifications n where to_jsonb(n)::text ~ 'Sapp'`)).length, 'something of theirs is still here');
    await car.goto(S.BASE + '/app/carrier'); await tab(car, 'hiring'); await car.waitForSelector('#board .bcard'); { const t = await car.innerText('#panel-hiring'); need(!/\bEve\b|Sapp/.test(t), 'name still on the board: ' + t); }
    await car.locator('#board .bcard', { hasText: 'No longer listed' }).first().click(); await sees(car, '#sheet-b', /deleted their account/); await tab(car, 'start');
  });
  await step('delete my account, company: told about the credits first; the number can register again', async () => {
    const n = await credits(2222); need(n > 0, 'no credits to lose'); await car2.goto(S.BASE + '/app/carrier#settings'); await car2.reload(); await sees(car2, '#s-login', /bo@beta/); await car2.click('#s-gone'); await sees(car2, '#s-gone-say', new RegExp('give up my ' + n + ' credits'));
    await car2.fill('#s-gone-pass', PASS); await car2.check('#s-gone-sure'); await car2.click('#s-gone-go'); await car2.waitForURL('**/app/login?deleted=1');
    const [c] = await S.sql('select credits, closed_at, contact_email from carriers where usdot = 2222'); need(c.credits === 0 && c.closed_at && !c.contact_email, JSON.stringify(c));
    const p = await person(); await signUp(p, 'new@beta.com', 'carrier'); await register(p, '2222'); await sees(p, '#st-door', /BETA HAULING INC/); await tab(p, 'hiring'); need(!await p.locator('.bcard').count(), 'sees the old account'); await p.context().close();
  });
  await step('a deleted account does not trap the browser; the same email can sign up again', async () => {
    const p = await person(); await signUp(p, 'gone@c.com', 'carrier'); await p.waitForSelector('#o-usdot');
    await S.sql(`delete from auth.users where email = 'gone@c.com'`); S.world.users.delete('gone@c.com'); wait60('gone@c.com');
    await p.goto(S.BASE + '/app/carrier'); await p.waitForURL((u) => u.pathname === '/app/login' && !u.search); await sees(p, '#a-title', /welcome back/);
    await signUp(p, 'gone@c.com', 'carrier'); await p.waitForSelector('#o-usdot'); await p.context().close();
  });
  await step('sign out', async () => { await tab(car, 'start'); await car.click('#app-signout'); await car.waitForURL('**/app/login'); await car.goto(S.BASE + '/app/carrier'); await car.waitForURL('**/app/login**'); });
  await step('no script errors or blocked content on any page', async () => { const e = [guest, drv, drv2, car, car2, op].flatMap((p) => p.errs); need(!e.length, [...new Set(e)].join(' || ')); });

  await browser.close(); await S.stop();
  if (S.world.refused.length && process.env.VERBOSE) console.log('\nRefused by the database:\n' + [...new Set(S.world.refused)].join('\n'));
  console.log(`\n${passed} passed, ${failed.length} failed`); process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
