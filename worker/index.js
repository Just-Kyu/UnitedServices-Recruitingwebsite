/* United Services — everything under /api/.
 *
 * The site is static files on Cloudflare Pages. This is the part a browser
 * must not do itself: mint the carrier verification code, look a carrier up,
 * take money and send email. functions/api/[[path]].js is what Pages runs; it
 * calls api() below.
 *
 * Secrets, set in the Pages dashboard (Settings > Variables and Secrets):
 *   SUPABASE_SERVICE_KEY   service_role key
 *   RESEND_API_KEY         Resend API key
 *   STRIPE_SECRET_KEY      sk_live_... / sk_test_...
 *   STRIPE_WEBHOOK_SECRET  whsec_...
 *   CRON_SECRET            lets the database's timer trigger the email send
 *   FMCSA_APP_TOKEN        optional; raises the census API's rate limit
 * Public settings are in functions/api/[[path]].js.
 */

import { makeKeys, push } from './push.js';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function need(env, keys) {
  const missing = keys.filter((k) => !env[k]);
  return missing.length ? missing : null;
}

// Two headers, two jobs. `apikey` says which project is calling and must be a
// project key; `Authorization` says who, and must be a JWT. So a signed-in
// user's token never goes in `apikey`, and a new-style sb_secret_ key, which
// is not a JWT, never goes in `Authorization`.
function dbHeaders(env, token) {
  const service = token === env.SUPABASE_SERVICE_KEY;
  const h = {
    'Content-Type': 'application/json',
    apikey: service ? token : env.SUPABASE_ANON_KEY
  };
  if (!(service && token.startsWith('sb_'))) h.Authorization = `Bearer ${token}`;
  return h;
}

async function pg(env, fn, args, token) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: dbHeaders(env, token),
    body: JSON.stringify(args || {})
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = (data && (data.message || data.error || data.hint)) || text || 'database error';
    throw new Error(msg);
  }
  return data;
}

const one = (r) => (Array.isArray(r) ? r[0] : r);

function bearer(request) {
  return (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
}

/* ─────────────────── POST /api/usdot ───────────────────
 *
 * Fetches one carrier's record from FMCSA's own Company Census File and keeps
 * a copy, so nobody has to load all 4.4 million rows into the database. Runs
 * when a carrier types a USDOT into their profile -- never at sign-up.
 *
 * It says only whether a record was found. The page then calls lookup_usdot,
 * which masks the email address; nothing here returns it. */

const CENSUS_URL = 'https://data.transportation.gov/resource/az4n-8mr2.json';
const CENSUS_FIELDS = 'dot_number,legal_name,dba_name,email_address,phone,' +
                      'phy_city,phy_state,status_code,mcs150_date';
// The same agency's safety census. It has no status, leaves out inactive and
// brand-new carriers and is refreshed monthly, so it is only the backup: the
// main file goes through spells of refusing every caller with a 429.
const BACKUP_URL = 'https://data.transportation.gov/resource/kjg3-diqy.json';
const BACKUP_FIELDS = 'dot_number,legal_name,dba_name,email_address,telephone,' +
                      'phy_city,phy_state,mcs150_date';
const CENSUS_FRESH_MS = 24 * 60 * 60 * 1000;
const CENSUS_STATUS = { A: 'Active', I: 'Inactive', P: 'Pending' };

// The main file writes 20260303, the backup 03-MAR-26.
function censusDate(v) {
  let d = /^(\d{4})(\d{2})(\d{2})/.exec(v || '');
  if (d) return `${d[1]}-${d[2]}-${d[3]}`;
  d = /^(\d{2})-([A-Z]{3})-(\d{2})$/i.exec(v || '');
  const m = d ? 'JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC'.indexOf(d[2].toUpperCase()) / 3 : -1;
  if (!Number.isInteger(m) || m < 0) return null;
  const year = Number(d[3]) + (Number(d[3]) > new Date().getUTCFullYear() % 100 ? 1900 : 2000);
  return `${year}-${String(m + 1).padStart(2, '0')}-${d[1]}`;
}

function censusRow(r) {
  const text = (v) => (String(v == null ? '' : v).trim() || null);
  const email = (text(r.email_address) || '').toLowerCase();
  return {
    usdot: Number(r.dot_number),
    legal_name: text(r.legal_name),
    dba_name: text(r.dba_name),
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null,
    phone: text(r.phone || r.telephone),
    city: text(r.phy_city),
    state: text(r.phy_state),
    status: CENSUS_STATUS[text(r.status_code)] || text(r.status_code),
    mcs150_date: censusDate(text(r.mcs150_date)),
    synced_at: new Date().toISOString()
  };
}

async function askFmcsa(env, url, fields, n, ms) {
  const res = await fetch(`${url}?dot_number=${n}&$select=${fields}&$limit=1`, {
    headers: env.FMCSA_APP_TOKEN ? { 'X-App-Token': env.FMCSA_APP_TOKEN } : {},
    signal: AbortSignal.timeout(ms)
  });
  if (!res.ok) throw new Error(`FMCSA answered ${res.status}`);
  return res.json();
}

/* Both files refuse callers for seconds at a time and then answer, and the
 * backup has been seen taking 15 seconds over it. So a refusal is asked again
 * until time runs out. Resolves to the rows, or null if there was no answer. */
const CENSUS_WAIT_MS = 25000;

async function keepAsking(ask, until, over) {
  for (let pause = 700; ; pause = Math.min(pause * 1.6, 3000)) {
    try { return await ask(Math.max(until - Date.now(), 1)); }
    catch (e) { console.log('census lookup failed', e.message); }
    if (over() || Date.now() + pause >= until) return null;
    await new Promise((r) => setTimeout(r, pause));
  }
}

async function readCensus(env, n, spare) {
  const until = Date.now() + (Number(env.FMCSA_WAIT_MS) || CENSUS_WAIT_MS);
  let done = false;
  const main = (ms) => askFmcsa(env, CENSUS_URL, CENSUS_FIELDS, n, ms);
  // Both at once, so a refusal from the main file costs no extra waiting.
  const backup = !spare ? null
    : keepAsking((ms) => askFmcsa(env, BACKUP_URL, BACKUP_FIELDS, n, ms), until, () => done);

  try {
    // The main file knows more, so it gets the first say.
    try { return await main(6000); } catch (e) { console.log('census lookup failed', e.message); }
    if (!spare) return null;
    const again = keepAsking(main, until, () => done);
    // Missing from the backup proves nothing: only the main file can say "no".
    const some = (rows) => (rows && rows.length ? rows : null);
    return await Promise.race([
      again.then((rows) => rows || backup.then(some)),
      backup.then((rows) => some(rows) || again)
    ]);
  } finally { done = true; }
}

/* Gets one carrier's record into fmcsa_census. A trigger there completes any
 * company that was registered while FMCSA was not answering. */
async function syncCensus(env, n) {
  const table = `${env.SUPABASE_URL}/rest/v1/fmcsa_census`;
  const headers = dbHeaders(env, env.SUPABASE_SERVICE_KEY);

  const have = await fetch(`${table}?usdot=eq.${n}&select=synced_at,status`, { headers });
  const kept = have.ok ? (await have.json())[0] : null;
  // An inactive company is turned away, so ask again: it may have just fixed that.
  if (kept && !/^inactive$/i.test(kept.status || '') &&
      Date.now() - Date.parse(kept.synced_at) < CENSUS_FRESH_MS) return { found: true };

  // With an older copy in hand the backup is not needed: that copy may be newer.
  const rows = await readCensus(env, n, !kept);
  if (!rows) {
    // An older copy beats sending a real carrier away.
    return kept ? { found: true, stale: true } : { status: 503, error: 'FMCSA is not answering right now' };
  }
  if (!rows.length) return { found: false };

  const saved = await fetch(`${table}?on_conflict=usdot`, {
    method: 'POST',
    headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(censusRow(rows[0]))
  });
  if (!saved.ok) {
    console.log('census save failed', saved.status, (await saved.text()).slice(0, 200));
    return { status: 502, error: 'Could not save the FMCSA record' };
  }
  return { found: true };
}

async function usdot(request, env) {
  if (request.method !== 'POST') return json({ error: 'POST only' }, 405);

  const missing = need(env, ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_KEY']);
  if (missing) return json({ error: `USDOT lookup is not configured yet (missing ${missing.join(', ')}).` }, 503);

  const userToken = bearer(request);
  if (!userToken) return json({ error: 'Sign in first' }, 401);
  let role;
  try { role = one(await pg(env, 'my_role', {}, userToken)); }
  catch (e) { return json({ error: e.message }, 401); }
  if (role !== 'carrier') return json({ error: 'Carrier accounts only' }, 403);

  let body = {};
  try { body = await request.json(); } catch { /* empty */ }
  const n = Number(body.usdot);
  if (!Number.isInteger(n) || n <= 0 || n > 99999999) return json({ error: 'Enter a valid USDOT number' }, 400);

  const { status, ...answer } = await syncCensus(env, n);
  return json(answer, status || 200);
}

/* ─────────────────── POST /api/send-verification ─────────────────── */

async function sendVerification(request, env) {
  if (request.method !== 'POST') return json({ error: 'POST only' }, 405);

  const missing = need(env, ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_KEY', 'RESEND_API_KEY', 'MAIL_FROM']);
  if (missing) return json({ error: `Server is missing ${missing.join(', ')}. Verification email is not configured yet.` }, 503);

  // The caller's own token, so the database decides whether they are a carrier
  // and which one. A carrier id in the body is not trusted.
  const userToken = bearer(request);
  if (!userToken) return json({ error: 'Sign in first' }, 401);

  let mine;
  try { mine = await pg(env, 'my_carrier_id', {}, userToken); }
  catch (e) { return json({ error: e.message }, 401); }
  if (!mine) return json({ error: 'This account is not attached to a carrier' }, 403);

  // Registered while FMCSA was not answering? Then there is no address yet.
  const own = `${env.SUPABASE_URL}/rest/v1/carriers?id=eq.${mine}&select=usdot,contact_email`;
  const read = async () => {
    const r = await fetch(own, { headers: dbHeaders(env, env.SUPABASE_SERVICE_KEY) });
    return r.ok ? (await r.json())[0] : null;
  };
  let company = await read();
  if (company && !company.contact_email) {
    const got = await syncCensus(env, Number(company.usdot));
    if (got.error) return json({ error: 'FMCSA is not answering right now, so we cannot look up your address. ' +
      'Try again in a few minutes, or send a request to our admin.' }, 503);
    company = await read();
    if (company && !company.contact_email) return json({ call: true, error: (got.found
      ? 'FMCSA has no email address on file for USDOT ' : 'FMCSA has no company with USDOT ') + company.usdot +
      ', so we cannot send a code. Send a request to our admin instead.' }, 409);
  }

  let issued;
  try { issued = await pg(env, 'issue_verification_code', { p_carrier: mine }, env.SUPABASE_SERVICE_KEY); }
  catch (e) { return json({ error: e.message }, 400); }

  const row = one(issued);
  if (!row || !row.code) return json({ error: 'Could not create a code' }, 500);

  const mail = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.RESEND_API_KEY}` },
    body: JSON.stringify({
      from: env.MAIL_FROM,
      to: [row.send_to],
      subject: `${row.code} is your United Services verification code`,
      text:
`${row.code}

Someone registered ${row.legal_name} on United Services Recruiting and asked us
to confirm this address, which is the contact address FMCSA holds for your
USDOT number.

Enter the code above to finish. It expires in 30 minutes.

If this was not you, ignore this email. Nobody can use your USDOT number on our
platform without this code, and we will never ask you for a PIN, an EIN or a
social security number.

United Services Recruiting
https://us-unitedservices.com`
    })
  });

  if (!mail.ok) {
    const detail = await mail.text();
    return json({ error: 'We could not send the email. Try again later, or send a request to our admin.', detail: detail.slice(0, 200) }, 502);
  }
  // Remembered so that mailEvents can say if this very email comes back.
  const { id } = await mail.json().catch(() => ({}));
  if (UUID.test(id)) await pg(env, 'code_mailed', { p_carrier: mine, p_mail: id }, env.SUPABASE_SERVICE_KEY).catch(() => null);

  const at = String(row.send_to).split('@');
  const masked = at[0].slice(0, 1) + '***@' + at[1].slice(0, 1) + '***.' + at[1].split('.').pop();
  return json({ ok: true, masked });
}

/* ─────────────────── POST /api/mail-events ───────────────────
 *
 * Resend calls this when an email could not be delivered. Only codes matter
 * here: a dead FMCSA address means the company has to ask the admin instead.
 * The email's id is the proof. It is random, and only Resend and this server
 * ever see it, so a made-up call matches nothing. */
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const UNDELIVERED = ['email.bounced', 'email.suppressed', 'email.failed'];

async function mailEvents(request, env) {
  if (request.method !== 'POST') return json({ error: 'POST only' }, 405);
  if (need(env, ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY'])) return json({ error: 'Not set up yet' }, 503);
  const event = (await request.json().catch(() => null)) || {}, data = event.data || {};
  // A full mailbox or an auto-reply is "transient": the address itself is fine.
  if (!UNDELIVERED.includes(event.type) || !UUID.test(data.email_id) ||
      (data.bounce && data.bounce.type === 'Transient')) return json({ ok: true });
  const mark = () => pg(env, 'code_bounced', { p_mail: data.email_id }, env.SUPABASE_SERVICE_KEY);
  if (!(await mark())) {
    // It can come back before we have written down which email it was.
    await new Promise((r) => setTimeout(r, 2000));
    await mark();
  }
  return json({ ok: true });
}

/* ─────────────────── POST /api/checkout ─────────────────── */

function form(obj) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) if (v != null) p.append(k, String(v));
  return p;
}

async function checkout(request, env) {
  if (request.method !== 'POST') return json({ error: 'POST only' }, 405);

  const missing = need(env, ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_KEY', 'STRIPE_SECRET_KEY']);
  // Without Stripe the page sends the operator a payment request instead.
  if (missing) return json({
    error: `Payments are not configured yet (missing ${missing.join(', ')}).`,
    by_request: missing.includes('STRIPE_SECRET_KEY')
  }, 503);

  const userToken = bearer(request);
  if (!userToken) return json({ error: 'Sign in first' }, 401);

  let body = {};
  try { body = await request.json(); } catch { /* empty */ }
  const packId = String(body.pack_id || '').slice(0, 64);
  if (!packId) return json({ error: 'Which pack?' }, 400);

  // The page sends an id, never a price. checkout_quote runs as the signed-in
  // user, so it also re-checks that this carrier is verified and that the
  // starter pack is still theirs to take — the page's own rendering of that is
  // a convenience, not the decision.
  let quote;
  try { quote = one(await pg(env, 'checkout_quote', { p_pack: packId }, userToken)); }
  catch (e) { return json({ error: e.message }, 400); }

  if (!quote) return json({ error: 'Unknown pack' }, 400);
  if (!quote.eligible) return json({ error: quote.reason || 'Not eligible for this pack' }, 403);

  const site = env.SITE_URL || new URL(request.url).origin;
  const label = `${quote.credits} credits — United Services Recruiting`;

  const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: form({
      mode: 'payment',
      'line_items[0][quantity]': 1,
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': quote.price_cents,
      'line_items[0][price_data][product_data][name]': label,
      'line_items[0][price_data][product_data][description]':
        `Credits for ${quote.legal_name}. 1 credit = $1 toward revealing a driver's contact details.`,
      client_reference_id: quote.carrier_id,
      'metadata[carrier_id]': quote.carrier_id,
      'metadata[pack_id]': quote.pack_id,
      'metadata[credits]': quote.credits,
      success_url: `${site}/app/carrier.html?paid=1#credits`,
      cancel_url: `${site}/app/carrier.html?paid=0#credits`
    })
  });

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = (data && data.error && data.error.message) || 'Stripe refused the request';
    return json({ error: msg }, 502);
  }
  return json({ ok: true, url: data.url });
}

/* ─────────────────── POST /api/stripe-webhook ─────────────────── */

// Stripe signs `${timestamp}.${rawBody}` with the endpoint secret. The raw
// bytes matter: re-serialising the JSON changes them and the check fails.
async function verifyStripe(raw, header, secret) {
  if (!header) return { ok: false, why: 'no signature header' };

  let t = null;
  const sent = [];
  for (const part of header.split(',')) {
    const [k, v] = part.split('=', 2).map((s) => (s || '').trim());
    if (k === 't') t = v;
    else if (k === 'v1') sent.push(v);
  }
  if (!t || !sent.length) return { ok: false, why: 'malformed signature header' };

  // Replay window. Without it a captured delivery stays valid forever.
  const age = Math.abs(Math.floor(Date.now() / 1000) - Number(t));
  if (!Number.isFinite(age) || age > 300) return { ok: false, why: 'timestamp outside the 5 minute window' };

  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${raw}`));
  const want = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');

  // Constant time: compare every candidate fully, so timing says nothing about
  // how much of a guess was right.
  let matched = false;
  for (const got of sent) {
    if (got.length !== want.length) continue;
    let diff = 0;
    for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ got.charCodeAt(i);
    if (diff === 0) matched = true;
  }
  return matched ? { ok: true } : { ok: false, why: 'signature mismatch' };
}

async function stripeWebhook(request, env) {
  if (request.method !== 'POST') return json({ error: 'POST only' }, 405);

  const missing = need(env, ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'STRIPE_WEBHOOK_SECRET']);
  if (missing) return json({ error: `Not configured (missing ${missing.join(', ')})` }, 503);

  const raw = await request.text();
  const check = await verifyStripe(raw, request.headers.get('Stripe-Signature'), env.STRIPE_WEBHOOK_SECRET);
  if (!check.ok) return json({ error: `Signature rejected: ${check.why}` }, 400);

  let event;
  try { event = JSON.parse(raw); } catch { return json({ error: 'Bad JSON' }, 400); }

  const obj = (event.data && event.data.object) || {};

  try {
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      // A completed session is not necessarily a paid one: bank-debit methods
      // finish the session first and settle later.
      if (obj.payment_status !== 'paid') {
        return json({ ok: true, skipped: `payment_status=${obj.payment_status}` });
      }
      const md = obj.metadata || {};
      const carrier = md.carrier_id || obj.client_reference_id;
      const pack = md.pack_id;
      if (!carrier || !pack) return json({ error: 'Session is missing carrier_id or pack_id' }, 400);

      // Key the ledger on the payment intent, not the session. A refund or a
      // dispute arrives against the charge and carries the payment intent;
      // it does not carry the session id, and Stripe does not copy session
      // metadata onto the charge. Keying on the intent means a refund can
      // find its purchase with nothing but what Stripe sends.
      const payId = obj.payment_intent || obj.id;

      const r = one(await pg(env, 'grant_pack_credits', {
        p_carrier: carrier,
        p_pack: pack,
        p_payment_id: payId,
        p_paid_cents: obj.amount_total == null ? null : obj.amount_total
      }, env.SUPABASE_SERVICE_KEY));

      return json({ ok: true, credited: r && r.credited, repeat: !!(r && r.already_done) });
    }

    // A refund or a dispute takes the credits back. The charge carries the
    // payment intent, which is what the purchase was filed under, and the
    // database finds the carrier from that row — so this needs no metadata on
    // the charge, which Stripe would not have put there anyway.
    if (event.type === 'charge.refunded' || event.type === 'charge.dispute.created') {
      const payId = obj.payment_intent;
      if (!payId) return json({ ok: true, skipped: 'charge has no payment_intent' });

      let r;
      try {
        r = one(await pg(env, 'refund_pack_credits', {
          p_payment_id: payId,
          p_reason: event.type === 'charge.refunded' ? 'refund' : 'dispute'
        }, env.SUPABASE_SERVICE_KEY));
      } catch (e) {
        // A charge we never credited (a test payment, something bought
        // outside this flow). Acknowledge it, or Stripe retries forever.
        if (/no purchase found/i.test(e.message)) {
          return json({ ok: true, skipped: 'no matching purchase' });
        }
        throw e;
      }
      return json({ ok: true, removed: r && r.removed });
    }
  } catch (e) {
    // A 5xx makes Stripe retry, which is what we want for a transient fault.
    return json({ error: e.message }, 500);
  }

  return json({ ok: true, ignored: event.type });
}


/* ─────────────────── email alerts ───────────────────
 *
 * Drained from the notifications outbox by a cron trigger. The database
 * decides what is due, who it goes to and whether it is still worth sending;
 * this file only renders and posts it.
 */

const SIGNOFF =
`United Services Recruiting
https://us-unitedservices.com`;

function link(env, path) { return (env.SITE_URL || 'https://us-unitedservices.com') + path; }

// Both sides of this marketplace are people who do not sit in a browser all
// day. Every email says so and points at the phone.
const PHONE_FIRST =
  'Neither side of this checks the site often. If you have a phone number, ' +
  'call it — do not wait for a reply here.';

// What the operator is being told, as a title and a sentence.
function opsLine(p) {
  const who = p.company || (p.usdot ? `USDOT ${p.usdot}` : 'A company');
  return {
    credit_order: [`${who} wants to buy ${p.credits} credits`,
      `They were told you will contact them. Once $${((p.cents || 0) / 100).toFixed(2)} arrives, confirm it and the credits are added.`],
    verify_help: [`${who} asks you to verify them`, 'They cannot use the FMCSA email. Call the FMCSA phone number, then press Mark verified. They were told to expect a response in 1-2 work days.'],
    duplicate_usdot: [`Second sign-up for ${who}`, 'Someone tried to register a USDOT number that already has an account.'],
    no_contact: [`${who} asks for ${p.credits} credits back`, 'They say the driver never responded. This one needs your decision. They were told 1-2 work days.'],
    nobody_called: [`A driver says ${who} never called`, 'The company paid for this driver\'s phone number. Ask them, then put the driver back on the board or keep the hold.']
  }[p.what] || [`${who} needs support`, 'A new request is waiting.'];
}

function render(kind, p, env) {
  const who = p.carrier || 'A carrier';
  const at = p.carrier_at ? ` (${p.carrier_at})` : '';

  if (kind === 'cdl_requested') {
    return {
      subject: `${who} asked for your CDL details`,
      text:
`${p.driver_name ? p.driver_name + ',' : 'Hello,'}

${who}${at} has asked to see your CDL details on United Services.
${p.verified ? 'This company is verified — we confirmed they control the contact address FMCSA holds for their USDOT number.'
             : 'This company is NOT verified. We could not confirm they control the contact address FMCSA holds for their USDOT number. It is your call whether to share anything with them.'}

If you approve, they get your full name, CDL number, date of birth, and the
issue and expiry dates — enough to run an MVR and PSP check. They do NOT get
your phone number or email. A carrier pays for those separately, and only after
their checks come back clean.

Approve or decline:
${link(env, '/app/driver.html#requests')}

Nothing is shared until you tick the consent box and approve. You can revoke
it later.

Too many of these? Turn them off here:
${link(env, '/app/driver.html#settings')}

${SIGNOFF}`
    };
  }

  if (kind === 'cdl_approved' || kind === 'cdl_declined') {
    const ok = kind === 'cdl_approved';
    return {
      subject: ok ? 'A driver approved your CDL request' : 'A driver declined your CDL request',
      text:
`${ok
  ? `A driver has approved your request. Their full name, CDL number, date of birth and licence dates are on your dashboard — enough to run MVR and PSP yourself.

Running those checks, and deciding what the results mean, is yours to do. We do not run them and we do not advise on them.

If the driver clears your checks, you can then pay to reveal their phone number and email.`
  : `A driver has declined your request. Nothing was shared and nothing was charged.

Drivers decline for all sorts of reasons — most often they have already taken a job. ${p.carrier ? '' : ''}If your company is not yet verified, verifying it tends to help: drivers can see which companies we have confirmed.`}

${link(env, '/app/carrier.html#requests')}

Choose which emails you get:
${link(env, '/app/carrier.html#settings')}

${SIGNOFF}`
    };
  }

  if (kind === 'contact_unlocked') {
    return {
      subject: `${who} now has your contact details — expect a call`,
      text:
`${p.driver_name ? p.driver_name + ',' : 'Hello,'}

${who}${at} has paid to receive your phone number and email address.
They passed the checks you consented to, and they are expected to call you.

${PHONE_FIRST}
${p.carrier_phone ? `
Their number, if you want to call first: ${p.carrier_phone}
` : ''}
You are marked "in contact" with them for a short while, so other carriers
will not approach you at the same time. If they do not reach you within
48 hours that flag is released automatically and you are back on the board.

${link(env, '/app/driver.html')}

${SIGNOFF}`
    };
  }

  if (kind === 'no_contact_refunded') {
    return {
      subject: 'A carrier could not reach you',
      text:
`${p.driver_name ? p.driver_name + ',' : 'Hello,'}

${who} paid to receive your contact details and has now told us they could
not reach you. They have been refunded, and you are back on the board.

Nothing is wrong with your account and this is not a mark against you. But it
is worth checking one thing: if the phone number or email on your profile is
out of date, every carrier who pays for it will hit the same wall, and they
will stop paying.

Check your details:
${link(env, '/app/driver.html')}

${PHONE_FIRST}

${SIGNOFF}`
    };
  }

  if (kind === 'offer_interest') {
    return {
      subject: `A driver is interested in "${p.offer}"`,
      text:
`A Class A driver${p.driver ? ` in ${p.driver}` : ''} pressed "I'm interested" on your offer
"${p.offer}".${p.fit ? ` They match ${p.fit} of the 10 points in it.` : ''}

Look at their card and ask for their CDL. Asking is free:
${link(env, '/app/carrier.html#offers')}

Choose which emails you get:
${link(env, '/app/carrier.html#settings')}

${SIGNOFF}`
    };
  }

  if (kind === 'chat_message') {
    const page = p.to === 'carrier' ? '/app/carrier.html' : '/app/driver.html';
    return {
      subject: `New message from ${p.from || 'United Services'}`,
      text:
`${p.from || 'Someone'} sent you a message on United Services.

Read it and answer:
${link(env, page + '#chat')}

You get one email like this until you have read it, not one per message.
Turn these emails off here:
${link(env, page + '#settings')}

${SIGNOFF}`
    };
  }

  // The admin verified them by hand: the response they were waiting for.
  if (kind === 'carrier_verified') {
    return {
      subject: `${who} is verified`,
      text:
`${who} is now verified on United Services.

Drivers see that we confirmed your company, and you can buy credits and unlock
their phone numbers:
${link(env, '/app/carrier.html#start')}

Choose which emails you get:
${link(env, '/app/carrier.html#settings')}

${SIGNOFF}`
    };
  }

  if (kind === 'marked_hired') {
    return {
      subject: `${who} marked you as hired`,
      text:
`${p.driver_name ? p.driver_name + ',' : 'Hello,'}

${who} told us they hired you. Congratulations.

If that is right, take your profile off the board so other companies stop
asking. You can publish it again any time:
${link(env, '/app/driver.html#profile')}

If it is not right, reply to this email and tell us.

${SIGNOFF}`
    };
  }

  if (kind === 'search_hit') {
    const n = Number(p.count) || 1;
    return {
      subject: `${n} new driver${n === 1 ? '' : 's'} for "${p.search}"`,
      text:
`${n} new driver${n === 1 ? ' matches' : 's match'} your saved search "${p.search}":

${(p.who || []).map((w) => '- ' + w).join('\n')}${n > 3 ? `\n- and ${n - 3} more` : ''}

See ${n === 1 ? 'the card' : 'the cards'}:
${link(env, '/app/carrier.html#find')}

We send at most one of these a day for each search. To stop, remove the saved
search on that page.

${SIGNOFF}`
    };
  }

  // To the operator: something is waiting for a person.
  if (kind === 'ops_ticket' || kind === 'ops_dispute') {
    const o = opsLine(p);
    const facts = [
      p.company && `Company: ${p.company}`, p.usdot && `USDOT: ${p.usdot}`, p.name && `Name: ${p.name}`,
      p.phone && `Phone: ${p.phone}`, p.email && `Email: ${p.email}`, p.place && `Driver in: ${p.place}`,
      p.message && `\n${p.message}`, p.detail && `\nThey wrote: ${p.detail}`
    ].filter(Boolean).join('\n');
    return {
      subject: o[0],
      text:
`${o[1]}

${facts}

Open it:
${link(env, '/app/admin.html#today')}

Choose which alerts you get:
${link(env, '/app/admin.html#settings')}

${SIGNOFF}`
    };
  }

  if (kind === 'contact_prompt' || kind === 'contact_prompt_last') {
    const last = kind === 'contact_prompt_last';
    return {
      subject: last ? 'Last call: did you contact this driver?'
                    : 'Did you contact this driver?',
      text:
`${last ? 'This is the last reminder before the driver is released.' : ''}

You paid to reveal a driver's contact details. Did you reach them?

Not contacting the driver within 48 hours may release their "in contact" flag,
and the driver will then be able to apply for other jobs. You keep their
details either way — this only decides whether other carriers may approach
them.

${PHONE_FIRST}

Answer here:
${link(env, '/app/carrier.html#contacts')}

${SIGNOFF}`
    };
  }

  return null;
}

async function sendMail(env, to, subject, text) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.RESEND_API_KEY}` },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text })
  });
  if (!res.ok) throw new Error((await res.text()).slice(0, 300));
}

/* ─────────────────── phone notifications ─────────────────── */

// The same events as the emails, in a line. Where it opens decides the page.
function brief(kind, p) {
  const who = p.carrier || 'A company', D = '/app/driver', C = '/app/carrier';
  return {
    cdl_requested: ['CDL request', `${who} is asking for your CDL details.`, D + '#requests'],
    cdl_approved: ['Request approved', 'A driver approved your CDL request.', C + '#hiring'],
    cdl_declined: ['Request declined', 'A driver declined your CDL request.', C + '#hiring'],
    contact_unlocked: ['Expect a call', `${who} now has your phone number.`, D + '#start'],
    no_contact_refunded: ['Check your phone number', `${who} could not reach you.`, D + '#profile'],
    contact_prompt: ['Did you reach the driver?', 'Answer within 48 hours to keep them on hold.', C + '#hiring'],
    contact_prompt_last: ['Last reminder', 'Answer now, or the driver goes back on the board.', C + '#hiring'],
    offer_interest: ['A driver is interested', `Someone wants your offer "${p.offer}".`, C + '#offers'],
    chat_message: ['New message', `${p.from || 'Someone'} wrote to you.`, (p.to === 'carrier' ? C : D) + '#chat'],
    carrier_verified: ['You are verified', `${who} is now verified.`, C + '#start'],
    marked_hired: ['Congratulations', `${who} marked you as hired.`, D + '#start'],
    search_hit: ['New driver', `${p.count} new for "${p.search}".`, C + '#find'],
    ops_ticket: [...opsLine(p), '/app/admin#today'],
    ops_dispute: [...opsLine(p), '/app/admin#today']
  }[kind];
}

// Made on first use and kept in the database, so there is no key to set up.
async function pushKeys(env) {
  const key = env.SUPABASE_SERVICE_KEY;
  return (await pg(env, 'push_keys', {}, key)) || pg(env, 'push_keys', { p_new: await makeKeys() }, key);
}

async function drainPushes(env, limit) {
  const due = (await pg(env, 'claim_pushes', { p_limit: limit }, env.SUPABASE_SERVICE_KEY)) || [];
  if (!due.length) return 0;
  const keys = await pushKeys(env), site = env.SITE_URL || 'https://us-unitedservices.com';
  let sent = 0;
  // Ten devices at most in one go: Cloudflare allows 50 calls per request.
  await Promise.all(due.slice(0, 10).map(async (d) => {
    const b = brief(d.kind, d.payload || {});
    if (!b) return;
    const r = await push(d, { title: b[0], body: b[1], url: b[2], tag: d.kind }, keys, site);
    if (r === 'ok') sent++;
    if (r === 'gone') await pg(env, 'forget_push', { p_endpoint: d.endpoint }, env.SUPABASE_SERVICE_KEY).catch(() => null);
  }));
  return sent;
}

// GET: the public key a browser needs to subscribe. POST: someone signed in just
// did something, so send what is waiting now instead of at the next timer.
async function pushEndpoint(request, env) {
  if (need(env, ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_KEY'])) return json({ error: 'Not set up yet' }, 503);
  if (request.method === 'GET') return json({ key: (await pushKeys(env)).pub });
  if (request.method !== 'POST') return json({ error: 'GET or POST only' }, 405);
  const token = bearer(request);
  if (!token) return json({ error: 'Sign in first' }, 401);
  try { if (!one(await pg(env, 'my_settings', {}, token))) return json({ error: 'Sign in first' }, 401); }
  catch (e) { return json({ error: e.message }, 401); }
  return json({ sent: await drainPushes(env, 10) });
}

async function drain(env, limit) {
  const missing = need(env, ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'RESEND_API_KEY', 'MAIL_FROM']);
  if (missing) return { error: `Not configured (missing ${missing.join(', ')})` };

  const key = env.SUPABASE_SERVICE_KEY;

  // Anything the last run left mid-flight, and the 48-hour reminders.
  await pg(env, 'requeue_stuck_notifications', {}, key).catch(() => null);
  await pg(env, 'queue_contact_reminders', {}, key).catch(() => null);
  await pg(env, 'queue_search_alerts', {}, key).catch(() => null);
  const pushed = await drainPushes(env, 6).catch(() => 0);

  const due = (await pg(env, 'claim_notifications', { p_limit: limit || 25 }, key)) || [];
  let sent = 0, failed = 0, unknown = 0;

  for (const n of due) {
    const mail = render(n.kind, n.payload || {}, env);
    if (!mail) {
      unknown++;
      await pg(env, 'finish_notification',
        { p_id: n.id, p_ok: false, p_error: `no template for ${n.kind}` }, key).catch(() => null);
      continue;
    }
    try {
      await sendMail(env, n.to_email, mail.subject, mail.text);
      sent++;
      await pg(env, 'finish_notification', { p_id: n.id, p_ok: true }, key);
    } catch (e) {
      failed++;
      // Leave it queued for the next run; the database backs it off.
      await pg(env, 'finish_notification',
        { p_id: n.id, p_ok: false, p_error: e.message }, key).catch(() => null);
    }
  }
  return { claimed: due.length, sent, failed, unknown, pushed };
}

// Called every five minutes by the database (marketplace-schedule.sql). Guarded
// by a shared secret rather than a session: a timer has no user to sign in as.
async function drainEndpoint(request, env) {
  if (request.method !== 'POST') return json({ error: 'POST only' }, 405);
  if (!env.CRON_SECRET) return json({ error: 'CRON_SECRET is not set' }, 503);
  if (bearer(request) !== env.CRON_SECRET) return json({ error: 'Not authorised' }, 401);
  // Two calls per email, up to twenty for phones, and six more. Cloudflare's
  // free plan allows 50 per request.
  const out = await drain(env, 12);
  return json(out, out.error ? 503 : 200);
}

/* ─────────────────── router ─────────────────── */

/* ─────────────────── POST /api/alert-email ───────────────────
 *
 * Settings > Email. Someone wants their alerts at another address, so that
 * address gets a code. Nothing is sent there until the code comes back. */
async function alertEmail(request, env) {
  if (request.method !== 'POST') return json({ error: 'POST only' }, 405);
  if (need(env, ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_KEY', 'RESEND_API_KEY', 'MAIL_FROM']))
    return json({ error: 'Email is not set up yet. Please try again later.' }, 503);

  const userToken = bearer(request);
  if (!userToken) return json({ error: 'Sign in first' }, 401);
  let me;
  try { me = one(await pg(env, 'my_settings', {}, userToken)); }
  catch (e) { return json({ error: e.message }, 401); }
  if (!me) return json({ error: 'Sign in first' }, 401);

  const body = await request.json().catch(() => ({}));
  const email = String((body && body.email) || '').trim().toLowerCase();
  let code;
  try { code = await pg(env, 'issue_alert_code', { p_user: me.user_id, p_email: email }, env.SUPABASE_SERVICE_KEY); }
  catch (e) { return json({ error: e.message }, 400); }

  try {
    await sendMail(env, email, `${code} is your United Services code`,
`${code}

Someone asked to receive their United Services Recruiting alerts at this
address. To confirm, enter the code above on the Settings page. It expires in
30 minutes.

If this was not you, ignore this email. Nothing will be sent here.

United Services Recruiting
https://us-unitedservices.com`);
  } catch (e) { return json({ error: 'We could not send the email. Please try again later.' }, 502); }
  return json({ ok: true });
}

const ROUTES = {
  '/api/usdot': usdot,
  '/api/send-verification': sendVerification,
  '/api/mail-events': mailEvents,
  '/api/alert-email': alertEmail,
  '/api/push': pushEndpoint,
  '/api/checkout': checkout,
  '/api/stripe-webhook': stripeWebhook,
  '/api/drain-notifications': drainEndpoint
};

export async function api(request, env) {
  const handler = ROUTES[new URL(request.url).pathname];
  if (!handler) return json({ error: 'Not found' }, 404);
  try { return await handler(request, env); }
  catch (e) { return json({ error: e.message || 'Unexpected error' }, 500); }
}

// Exported for the signature tests in worker/verify.test.mjs.
export { verifyStripe };
