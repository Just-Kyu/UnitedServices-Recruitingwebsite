/* Everything the site talks to, on one local port, for tests/end-to-end.js.
 *
 *   the site        public/, with Cloudflare Pages' clean URLs, and the real
 *                   functions/api/ code
 *   the database    a real Postgres with supabase/setup-all.sql run on it. The
 *                   REST layer is a small stand-in for Supabase's, and runs
 *                   each request as the caller's role, so access rules apply
 *   sign-in         a small stand-in for Supabase Auth, including its habits:
 *                   no session until the email is confirmed, a silent "ok" for
 *                   an address that already exists, 60 seconds between emails
 *   Stripe, Resend, FMCSA, Google's push service   fakes that record what they were sent
 */
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { Client, Pool, types } = require('pg');
types.setTypeParser(1082, (v) => v);

const ROOT = path.join(__dirname, '..');
const PORT = 8913, BASE = `http://127.0.0.1:${PORT}`;
const CONN = { host: process.env.PGHOST || '/tmp', port: +(process.env.PGPORT || 5435), user: 'postgres' };
const SERVICE = 'sb_secret_test', SECRET = 'local-jwt-secret';
const ANON = /SUPABASE_ANON_KEY: '([^']+)'/.exec(fs.readFileSync(ROOT + '/public/js/config.js', 'utf8'))[1];
const WHSEC = 'whsec_test';

const world = { emails: [], pushes: [], pushGone: false, stripe: [], fmcsa: {}, fmcsaDown: false, users: new Map(), lastSend: new Map(), refused: [] };
let db;

/* ── database ── */
async function build() {
  const admin = new Client({ ...CONN, database: 'postgres' });
  await admin.connect();
  await admin.query('drop database if exists e2e with (force)');
  await admin.query('create database e2e');
  await admin.end();
  db = new Pool({ ...CONN, database: 'e2e', max: 8 });
  const read = (f) => fs.readFileSync(path.join(ROOT, 'supabase', f), 'utf8');
  await db.query(read('tests/00-local-shim.sql'));
  await db.query(read('tests/07-schedule-shim.sql'));
  await db.query('alter role service_role bypassrls');
  // The live project as it stands: the older files only, with real rows in it.
  for (const f of ['schema.sql', 'admin-schema.sql', 'offer-details.sql', 'leads-extras.sql']) await db.query(read(f));
  await db.query(`insert into auth.users (id, email) values ('aaaaaaaa-0000-0000-0000-000000000001', 'admin@us-unitedservices.com')`);
  await db.query(`insert into offers (company, location, route, equipment, pay) values ('Old Offer Inc','Ohio','OTR','Dry Van','$1')`);
  await db.query(`insert into driver_leads (ref, name, phone, email) values ('USR-1','Lead One','5550001111','lead@x.com')`);
  // One query, exactly as the SQL Editor sends it. Then again.
  const all = read('setup-all.sql').replace(/^create extension.*(pg_cron|pg_net).*$/gm, '');
  const first = await db.query(all);
  const key = (await db.query(`select value from app_secrets where key='cdl_key'`)).rows[0].value;
  await db.query(all);
  const again = (await db.query(`select value from app_secrets where key='cdl_key'`)).rows[0].value;
  world.setup = { rows: first[first.length - 1].rows, keyKept: key === again };
  world.cron = (await db.query(`select value from app_secrets where key='cron_secret'`)).rows[0].value;
  world.users.set('admin@us-unitedservices.com',
    { id: 'aaaaaaaa-0000-0000-0000-000000000001', pass: 'operator-pass', meta: {}, confirmed: true });
}

/* ── tokens ── */
const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
const sign = (h) => crypto.createHmac('sha256', SECRET).update(h).digest('base64url');
function token(u, email) {
  const h = b64({ alg: 'HS256', typ: 'JWT' }) + '.' +
    b64({ sub: u.id, email, role: 'authenticated', amr: [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) }], exp: Math.floor(Date.now() / 1000) + 3600 });
  return h + '.' + sign(h);
}
function who(req) {
  const key = req.headers.apikey, auth = (req.headers.authorization || '').replace(/^Bearer /, '');
  if (key !== ANON && key !== SERVICE) return { error: 'Invalid API key' };
  if (auth.startsWith('sb_')) return { error: 'An API key is not a JWT' };
  if (key === SERVICE && !auth) return { role: 'service_role' };
  if (!auth || auth === ANON) return { role: 'anon' };
  const [h, p, s] = auth.split('.');
  if (sign(h + '.' + p) !== s) return { error: 'Invalid JWT' };
  const c = JSON.parse(Buffer.from(p, 'base64url'));
  return { role: 'authenticated', uid: c.sub, email: c.email, claims: c };
}
// Errors as Supabase words them: a number in code, the name in error_code.
const oops = (n, code, msg) => [n, { code: n, error_code: code, msg }];
const session = (u, email) => ({ access_token: token(u, email), token_type: 'bearer', expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'r-' + u.id, user: userOf(u, email) });
const userOf = (u, email) => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email,
  user_metadata: u.meta, app_metadata: {}, identities: [{ id: u.id }], created_at: new Date().toISOString() });

/* ── REST ── */
const id = (s) => '"' + s.replace(/"/g, '') + '"';
async function rest(req, url, body, me) {
  const c = await db.connect();
  try {
    await c.query('begin');
    await c.query(`set local role ${me.role}`);
    await c.query(`select set_config('test.uid', $1, true), set_config('request.jwt.claims', $2, true)`, [me.uid || '', JSON.stringify(me.claims || {})]);
    const out = await run(c, req, url, body);
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    world.refused.push(`${req.method} ${url.pathname}: ${e.message}`);
    return [e.code === '42501' ? 403 : 400, { code: e.code, message: e.message, details: null, hint: null }];
  } finally { c.release(); }
}
async function run(c, req, url, body) {
  const name = url.pathname.replace('/rest/v1/', '');
  if (name.startsWith('rpc/')) {
    const fn = name.slice(4);
    const f = (await c.query(`select p.oid, p.proretset, p.pronargs, p.proargnames, t.typtype,
        (select array_agg(format_type(x, null) order by o) from unnest(p.proargtypes) with ordinality a(x, o)) as types
      from pg_proc p join pg_type t on t.oid = p.prorettype
      where p.pronamespace = 'public'::regnamespace and p.proname = $1`, [fn])).rows[0];
    if (!f) return [404, { code: 'PGRST202', message: `Could not find the function public.${fn}` }];
    const args = body || {}, names = Object.keys(args);
    const vals = names.map((n) => (args[n] && typeof args[n] === 'object' ? JSON.stringify(args[n]) : args[n]));
    const list = names.map((n, i) => {
      const at = (f.proargnames || []).slice(0, f.pronargs).indexOf(n);
      if (at < 0) throw Object.assign(new Error(`Could not find the function public.${fn} with argument ${n}`), { code: 'PGRST202' });
      return `${id(n)} => $${i + 1}::${f.types[at]}`;
    }).join(', ');
    const set = f.proretset || f.typtype === 'c';
    const r = await c.query(set
      ? `select coalesce(jsonb_agg(to_jsonb(r)), '[]') as v from public.${id(fn)}(${list}) r`
      : `select to_jsonb(public.${id(fn)}(${list})) as v`, vals);
    return [200, r.rows[0].v];
  }
  const p = [], where = [];
  let order = '', limit = '', cols = '*';
  for (const [k, v] of url.searchParams) {
    if (k === 'select') cols = v === '*' ? '*' : v.split(',').map(id).join(',');
    else if (k === 'order') order = ' order by ' + v.split(',').map((o) => id(o.split('.')[0]) + (/desc/.test(o) ? ' desc nulls first' : ' asc')).join(',');
    else if (k === 'limit') limit = ' limit ' + parseInt(v, 10);
    else if (k !== 'columns' && k !== 'on_conflict') {
      const [, op, x] = /^(\w+)\.([\s\S]*)$/.exec(v);
      if (op === 'in') { p.push(x.slice(1, -1).split(',').map((s) => s.replace(/^"|"$/g, ''))); where.push(`${id(k)}::text = any($${p.length})`); }
      else {
        const sql = { eq: '=', gte: '>=', lte: '<=', gt: '>', lt: '<', neq: '<>', cs: '@>' }[op];
        if (!sql) throw new Error('unsupported filter ' + op);
        p.push(x); where.push(`${id(k)} ${sql} $${p.length}`);
      }
    }
  }
  const w = where.length ? ' where ' + where.join(' and ') : '';
  const want = /return=representation/.test(req.headers.prefer || '');
  const one = /pgrst\.object/.test(req.headers.accept || '');
  const pack = (rows) => (!one ? [200, rows] : rows.length === 1 ? [200, rows[0]]
    : [406, { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' }]);
  if (req.method === 'GET') return pack((await c.query(`select ${cols} from public.${id(name)}${w}${order}${limit}`, p)).rows);
  if (req.method === 'POST') {
    const out = [], key = url.searchParams.get('on_conflict');
    const upsert = (row) => (/merge-duplicates/.test(req.headers.prefer || '') && key
      ? ` on conflict (${id(key)}) do update set ` + Object.keys(row).map((k) => `${id(k)} = excluded.${id(k)}`).join(', ') : '');
    for (const row of [].concat(body)) {
      const ks = Object.keys(row).map(id).join(',');
      const r = await c.query(`insert into public.${id(name)} (${ks}) select ${ks} from jsonb_populate_record(null::public.${id(name)}, $1)${upsert(row)}${want ? ' returning ' + cols : ''}`, [JSON.stringify(row)]);
      out.push(...r.rows);
    }
    return want ? pack(out) : [201, null];
  }
  if (req.method === 'PATCH') {
    const ks = Object.keys(body);
    p.push(JSON.stringify(body));
    const r = await c.query(`update public.${id(name)} t set ${ks.map((k) => `${id(k)} = (select ${id(k)} from jsonb_populate_record(null::public.${id(name)}, $${p.length}))`).join(', ')}${w}${want ? ' returning ' + cols : ''}`, p);
    return want ? pack(r.rows) : [204, null];
  }
  if (req.method === 'DELETE') { await c.query(`delete from public.${id(name)}${w}`, p); return [204, null]; }
  return [405, {}];
}

/* ── sign-in ── */
function mail(kind, email, u) {
  if (Date.now() - (world.lastSend.get(email) || 0) < 60000)
    return oops(429, 'over_email_send_rate_limit', 'For security purposes, you can only request this after 60 seconds.');
  world.lastSend.set(email, Date.now());
  u.otp = { kind, code: String(crypto.randomInt(100000, 1000000)) };
  world.emails.push({ from: 'supabase', to: email, kind, code: u.otp.code });
  return null;
}
async function auth(req, url, body, me) {
  const route = url.pathname.replace('/auth/v1', ''), email = String((body && body.email) || '').toLowerCase();
  // Gone from the database is gone from here too.
  const old = world.users.get(email);
  if (old && !(await db.query('select 1 from auth.users where id = $1', [old.id])).rows.length) world.users.delete(email);
  const u = world.users.get(email);
  if (route === '/signup') {
    if (u && u.confirmed) return [200, { ...userOf({ id: crypto.randomUUID(), meta: {} }, email), identities: [] }];
    const n = u || { id: crypto.randomUUID(), confirmed: false };
    n.pass = body.password; n.meta = body.data || {};
    const bad = mail('signup', email, n);
    if (bad) return bad;
    if (!u) { world.users.set(email, n); await db.query('insert into auth.users (id, email, email_confirmed_at) values ($1,$2,null)', [n.id, email]); }
    return [200, userOf(n, email)];
  }
  if (route === '/resend') return (u && !u.confirmed && mail('signup', email, u)) || [200, {}];
  if (route === '/recover') return (u && mail('recovery', email, u)) || [200, {}];
  if (route === '/verify') {
    const kind = body.type === 'email' ? 'signup' : body.type;
    if (!u || !u.otp || u.otp.code !== body.token || u.otp.kind !== kind)
      return oops(403, 'otp_expired', 'Token has expired or is invalid');
    u.otp = null; u.confirmed = true;
    await db.query('update auth.users set email_confirmed_at = now() where id = $1', [u.id]);
    return [200, session(u, email)];
  }
  if (route === '/token') {
    if (url.searchParams.get('grant_type') !== 'password') return oops(400, 'refresh_token_not_found', 'x');
    if (!u || u.pass !== body.password) return oops(400, 'invalid_credentials', 'Invalid login credentials');
    if (!u.confirmed) return oops(400, 'email_not_confirmed', 'Email not confirmed');
    return [200, session(u, email)];
  }
  if (route === '/user') {
    const mine = me.email && world.users.get(me.email);
    if (!mine) return oops(401, 'no_authorization', 'x');
    if (req.method === 'PUT' && body.password) mine.pass = body.password;
    return [200, userOf(mine, me.email)];
  }
  if (route === '/logout') return [204, null];
  return [404, {}];
}

/* ── outside services, as the server code sees them ── */
const env = { SUPABASE_URL: BASE, SUPABASE_SERVICE_KEY: SERVICE, SITE_URL: BASE,
  FMCSA_WAIT_MS: '2500', RESEND_API_KEY: 're_test', STRIPE_SECRET_KEY: 'sk_test', STRIPE_WEBHOOK_SECRET: WHSEC };
const real = globalThis.fetch;
globalThis.fetch = async (u, o = {}) => {
  const url = String(u);
  if (url.startsWith(BASE)) return real(u, o);
  const ok = (d, s = 200) => new Response(JSON.stringify(d), { status: s });
  if (url.startsWith('https://api.resend.com/emails')) {
    const m = JSON.parse(o.body); const id = require('crypto').randomUUID(); world.emails.push({ from: 'site', id, to: m.to[0], subject: m.subject, text: m.text });
    return ok({ id });
  }
  if (url.startsWith('https://fcm.googleapis.com/')) {
    if (world.pushGone) return new Response('', { status: 410 });
    world.pushes.push({ url, headers: o.headers, body: Buffer.from(o.body) });
    return new Response('', { status: 201 });
  }
  if (url.startsWith('https://api.stripe.com/')) {
    const f = Object.fromEntries(new URLSearchParams(o.body)); world.stripe.push(f);
    return ok({ url: `${BASE}/__stripe?n=${world.stripe.length - 1}` });
  }
  if (url.startsWith('https://data.transportation.gov/')) {
    if (world.fmcsaDown) return ok({ message: 'Too many requests' }, 429);
    // As on 28 December: the main file refuses, the backup refuses once, then answers.
    if (world.fmcsaShaky && (/az4n/.test(url) || world.fmcsaShaky-- > 1)) return ok({ message: 'Service unavailable' }, 503);
    const n = (/dot_number(?:=|%3D|%20%3D%20|\+?=\+?)'?(\d+)/i.exec(decodeURIComponent(url)) || [])[1];
    return ok(world.fmcsa[n] ? [world.fmcsa[n]] : []);
  }
  throw new Error('unexpected outside call: ' + url);
};

/* ── the server ── */
// The real response headers too, so the content security policy is tested.
const HEADERS = Object.fromEntries(fs.readFileSync(ROOT + '/public/_headers', 'utf8').split(/^\/\*\s*$/m)[1].split(/^\S/m)[0]
  .split('\n').map((l) => /^\s+([\w-]+):\s*(.+)$/.exec(l)).filter(Boolean)
  .filter((m) => m[1] !== 'Strict-Transport-Security').map((m) => [m[1], m[2].replace('upgrade-insecure-requests', '')]));
async function start() {
  await build();
  env.CRON_SECRET = world.cron;
  const fn = await import(path.join(ROOT, 'functions/api/[[path]].js'));
  const TYPE = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks), url = new URL(req.url, BASE);
    const json = (s, d) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(d == null && s === 204 ? '' : JSON.stringify(d)); };
    try {
      if (/^\/(rest|auth)\/v1\//.test(url.pathname)) {
        const me = who(req);
        if (me.error) return json(401, { message: me.error });
        const body = raw.length ? JSON.parse(raw) : null;
        return json(...(url.pathname.startsWith('/rest') ? await rest(req, url, body, me) : await auth(req, url, body, me)));
      }
      if (url.pathname.startsWith('/api/')) {
        const r = await fn.onRequest({ env, request: new Request(BASE + req.url, { method: req.method, headers: req.headers,
          body: raw.length ? raw : undefined }) });
        res.writeHead(r.status, Object.fromEntries(r.headers)); return res.end(await r.text());
      }
      if (url.pathname.endsWith('.html')) {        // as Cloudflare Pages does
        res.writeHead(308, { location: url.pathname.replace(/(index)?\.html$/, '') + url.search }); return res.end();
      }
      let f = path.join(ROOT, 'public', url.pathname);
      if (url.pathname.endsWith('/')) f += 'index.html'; else if (!path.extname(f)) f += '.html';
      if (!fs.existsSync(f)) { res.writeHead(404); return res.end('404'); }
      res.writeHead(200, { ...HEADERS, 'content-type': TYPE[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f));
    } catch (e) { json(500, { message: 'LOCAL STACK: ' + e.stack }); }
  });
  await new Promise((r) => server.listen(PORT, r));
  return { env, world, BASE, WHSEC, sql: (q, p) => db.query(q, p).then((r) => r.rows),
    job: async (n) => { const [j] = await db.query('select command from cron.job where jobname=$1', [n]).then((r) => r.rows); return db.query(j.command); },
    stop: async () => { server.close(); server.closeAllConnections(); await db.end(); } };
}
module.exports = { start };
