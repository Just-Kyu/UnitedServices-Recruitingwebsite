/* United Services — Worker entry point.
 *
 * Serves the static site from /public and handles the things a browser must
 * not do: mint the carrier verification code, and take money.
 *
 * Secrets, set with `wrangler secret put`:
 *   SUPABASE_SERVICE_KEY   service_role key
 *   RESEND_API_KEY         Resend API key
 *   STRIPE_SECRET_KEY      sk_live_... / sk_test_...
 *   STRIPE_WEBHOOK_SECRET  whsec_...
 * Plain vars (wrangler.jsonc):
 *   SUPABASE_URL, MAIL_FROM, SITE_URL
 */

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function need(env, keys) {
  const missing = keys.filter((k) => !env[k]);
  return missing.length ? missing : null;
}

async function pg(env, fn, args, token) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: token,
      Authorization: `Bearer ${token}`
    },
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

/* ─────────────────── POST /api/send-verification ─────────────────── */

async function sendVerification(request, env) {
  if (request.method !== 'POST') return json({ error: 'POST only' }, 405);

  const missing = need(env, ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'RESEND_API_KEY', 'MAIL_FROM']);
  if (missing) return json({ error: `Server is missing ${missing.join(', ')}. Verification email is not configured yet.` }, 503);

  // The caller's own token, so the database decides whether they are a carrier
  // and which one. A carrier id in the body is not trusted.
  const userToken = bearer(request);
  if (!userToken) return json({ error: 'Sign in first' }, 401);

  let mine;
  try { mine = await pg(env, 'my_carrier_id', {}, userToken); }
  catch (e) { return json({ error: e.message }, 401); }
  if (!mine) return json({ error: 'This account is not attached to a carrier' }, 403);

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
    return json({ error: 'Could not send the email. Try the phone option.', detail: detail.slice(0, 200) }, 502);
  }

  const at = String(row.send_to).split('@');
  const masked = at[0].slice(0, 1) + '***@' + at[1].slice(0, 1) + '***.' + at[1].split('.').pop();
  return json({ ok: true, masked });
}

/* ─────────────────── POST /api/checkout ─────────────────── */

function form(obj) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) if (v != null) p.append(k, String(v));
  return p;
}

async function checkout(request, env) {
  if (request.method !== 'POST') return json({ error: 'POST only' }, 405);

  const missing = need(env, ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'STRIPE_SECRET_KEY']);
  if (missing) return json({ error: `Payments are not configured yet (missing ${missing.join(', ')}).` }, 503);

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

/* ─────────────────── router ─────────────────── */

const ROUTES = {
  '/api/send-verification': sendVerification,
  '/api/checkout': checkout,
  '/api/stripe-webhook': stripeWebhook
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const handler = ROUTES[url.pathname];

    if (handler) {
      try { return await handler(request, env); }
      catch (e) { return json({ error: e.message || 'Unexpected error' }, 500); }
    }
    if (url.pathname.startsWith('/api/')) return json({ error: 'Not found' }, 404);

    return env.ASSETS.fetch(request);
  }
};

// Exported for the signature tests in worker/verify.test.mjs.
export { verifyStripe };
