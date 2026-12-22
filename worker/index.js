/* United Services — Worker entry point.
 *
 * Serves the static site from /public and handles the few things that cannot
 * happen in a browser. Right now that is one endpoint: mailing a carrier the
 * one-time code that proves they control the address FMCSA has on file.
 *
 * The code is minted inside Postgres by issue_verification_code(), which is
 * revoked from anon and authenticated (and from PUBLIC, which is what actually
 * matters — see marketplace-schema.sql). Only the service-role key reaches it,
 * and that key lives here, never in the page.
 *
 * Secrets, set with `wrangler secret put`:
 *   SUPABASE_SERVICE_KEY   service_role key
 *   RESEND_API_KEY         Resend API key
 * Plain vars:
 *   SUPABASE_URL           https://<project>.supabase.co
 *   MAIL_FROM              e.g. "United Services <verify@us-unitedservices.com>"
 */

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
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

/* ─────────────────── POST /api/send-verification ─────────────────── */

async function sendVerification(request, env) {
  if (request.method !== 'POST') return json({ error: 'POST only' }, 405);

  for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'RESEND_API_KEY', 'MAIL_FROM']) {
    if (!env[k]) return json({ error: `Server is missing ${k}. Verification email is not configured yet.` }, 503);
  }

  // The caller's own token, so the database decides whether they are a carrier
  // and which one. A carrier_id in the body is not trusted on its own.
  const auth = request.headers.get('Authorization') || '';
  const userToken = auth.replace(/^Bearer\s+/i, '').trim();
  if (!userToken) return json({ error: 'Sign in first' }, 401);

  let mine;
  try {
    mine = await pg(env, 'my_carrier_id', {}, userToken);
  } catch (e) {
    return json({ error: e.message }, 401);
  }
  if (!mine) return json({ error: 'This account is not attached to a carrier' }, 403);

  // Mint with the service key. my_carrier_id above already established which
  // carrier the caller owns, so the body's value is never used.
  let issued;
  try {
    issued = await pg(env, 'issue_verification_code', { p_carrier: mine }, env.SUPABASE_SERVICE_KEY);
  } catch (e) {
    return json({ error: e.message }, 400);
  }

  const row = Array.isArray(issued) ? issued[0] : issued;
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
    // The code is already stored, so say it was not delivered rather than
    // leaving them staring at an input box.
    return json({ error: 'Could not send the email. Try the phone option.', detail: detail.slice(0, 200) }, 502);
  }

  // Masked only — the address itself is never returned to the browser.
  const at = String(row.send_to).split('@');
  const masked = at[0].slice(0, 1) + '***@' + at[1].slice(0, 1) + '***.' + at[1].split('.').pop();
  return json({ ok: true, masked });
}

/* ─────────────────── router ─────────────────── */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/send-verification') {
      try {
        return await sendVerification(request, env);
      } catch (e) {
        return json({ error: e.message || 'Unexpected error' }, 500);
      }
    }

    if (url.pathname.startsWith('/api/')) return json({ error: 'Not found' }, 404);

    return env.ASSETS.fetch(request);
  }
};
