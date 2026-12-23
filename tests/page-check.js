const { chromium } = require('playwright');

const BASE = 'http://127.0.0.1:8912';
const PAGES = [
  ['/app/login.html',   'login'],
  ['/app/index.html',   'router'],
  ['/app/driver.html',  'driver portal'],
  ['/app/carrier.html', 'carrier portal'],
  ['/app/admin.html',   'operations portal'],
  ['/admin.html',       'old admin (redirects)'],
  ['/index.html',       'marketing home'],
  ['/offers.html',      'offers']
];

(async () => {
  const browser = await chromium.launch();
  let bad = 0;

  for (const [path, label] of PAGES) {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const errors = [];
    const net = [];

    page.on('pageerror', e => errors.push('JS: ' + e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    page.on('requestfailed', r => {
      const u = r.url();
      // Supabase calls fail by design when signed out; we only care about our
      // own assets failing to load.
      if (!/supabase\.co|googletagmanager|google-analytics/.test(u)) {
        net.push(r.resourceType() + ' ' + u.replace(BASE, '') + ' — ' + (r.failure() || {}).errorText);
      }
    });

    await page.goto(BASE + path, { waitUntil: 'networkidle' }).catch(e => errors.push('nav: ' + e.message));
    await page.waitForTimeout(900);

    const finalUrl = page.url().replace(BASE, '');
    const title = await page.title().catch(() => '?');
    // A guarded page should end up at login when signed out.
    const redirected = finalUrl !== path;

    const hard = errors.filter(e => !/Failed to load resource.*(401|403|supabase)/i.test(e));
    const ok = hard.length === 0 && net.length === 0;
    if (!ok) bad++;

    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label.padEnd(16)} ${path}`);
    console.log(`      -> ${finalUrl}${redirected ? '  (redirected)' : ''}   "${title}"`);
    hard.forEach(e => console.log('      ! ' + e.slice(0, 160)));
    net.forEach(e => console.log('      ! ' + e.slice(0, 160)));

    await ctx.close();
  }

  await browser.close();
  console.log(bad === 0 ? '\nAll pages clean.' : `\n${bad} page(s) with problems.`);
  process.exit(bad === 0 ? 0 : 1);
})();
