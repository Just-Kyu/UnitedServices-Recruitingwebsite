/* Renders every notification template. A template that throws, or that drops
 * a required sentence, would otherwise only show up in a real inbox. */
import { readFileSync } from 'node:fs';

// render() is internal to the worker module; pull it out rather than export
// a function that exists only for tests.
const src = readFileSync(new URL('./index.js', import.meta.url), 'utf8');
const start = src.indexOf('const SIGNOFF');
const end = src.indexOf('async function sendMail');
const mod = await import('data:text/javascript,' + encodeURIComponent(
  src.slice(start, end) + '\nexport { render, PHONE_FIRST };'));
const { render, PHONE_FIRST } = mod;

const env = { SITE_URL: 'https://us-unitedservices.com' };
let pass = 0, fail = 0;
const check = (name, ok) => { ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); };

const CASES = {
  cdl_requested: { driver_name: 'Marcus Webb', carrier: 'Premier Trucking Group',
                   carrier_at: 'Columbus, OH', verified: true },
  cdl_approved:  { carrier: 'Premier Trucking Group', status: 'approved' },
  cdl_declined:  { carrier: 'Premier Trucking Group', status: 'declined' },
  contact_unlocked: { driver_name: 'Marcus Webb', carrier: 'Premier Trucking Group',
                      carrier_at: 'Columbus, OH', carrier_phone: '614-555-0100' },
  no_contact_refunded: { driver_name: 'Marcus Webb', carrier: 'Premier Trucking Group' },
  contact_prompt:      { carrier: 'Premier Trucking Group' },
  contact_prompt_last: { carrier: 'Premier Trucking Group' }
};

for (const [kind, payload] of Object.entries(CASES)) {
  const m = render(kind, payload, env);
  check(`${kind} renders`, !!m && !!m.subject && !!m.text);
  if (!m) continue;
  check(`${kind} has no undefined/[object Object]`,
    !/undefined|\[object Object\]|null/.test(m.subject + m.text));
  check(`${kind} links to the site`, /https:\/\/us-unitedservices\.com/.test(m.text));
}

// Every template must survive an empty payload — a trigger that failed to
// populate one must not take the whole drain down.
for (const kind of Object.keys(CASES)) {
  let ok = true;
  try { render(kind, {}, env); } catch { ok = false; }
  check(`${kind} survives an empty payload`, ok);
}

// The wording the exclusivity design requires, verbatim.
const REQUIRED = 'Not contacting the driver within 48 hours may release their "in contact" flag,\n' +
  'and the driver will then be able to apply for other jobs.';
for (const k of ['contact_prompt', 'contact_prompt_last']) {
  check(`${k} carries the required 48-hour wording verbatim`,
    render(k, CASES[k], env).text.includes(REQUIRED));
}

// Tier boundaries, stated to the driver before they decide.
const req = render('cdl_requested', CASES.cdl_requested, env).text;
check('CDL request says what is shared', /CDL number, date of birth/.test(req));
check('CDL request says what is NOT shared',
  /do NOT get your name,\s*\n?phone number or email/.test(req.replace(/\s+/g, ' ')) ||
  /NOT get your name, phone number or email/.test(req.replace(/\s+/g, ' ')));
check('CDL request names the verified status',
  /This company is verified/.test(req));
const unver = render('cdl_requested',
  { ...CASES.cdl_requested, verified: false }, env).text;
check('an unverified carrier is called out in capitals',
  /This company is NOT verified/.test(unver));

// The user's instruction: both sides are rarely on the site, so push phone.
for (const k of ['contact_unlocked', 'contact_prompt', 'contact_prompt_last']) {
  check(`${k} puts phone contact first`, render(k, CASES[k], env).text.includes(PHONE_FIRST));
}
// The driver is told why, without being blamed for it.
const nc = render('no_contact_refunded', CASES.no_contact_refunded, env).text;
check('the no-contact notice tells the driver to check their number',
  /phone number or email on your profile is\s*\n?out of date/.test(nc));
check('and does not treat it as the driver\'s fault',
  /not a mark against you/.test(nc));

const unlocked = render('contact_unlocked', CASES.contact_unlocked, env).text;
check('the driver is given the carrier number to call', /614-555-0100/.test(unlocked));
check('contact_unlocked works without a carrier phone',
  !/Their number/.test(render('contact_unlocked',
    { ...CASES.contact_unlocked, carrier_phone: null }, env).text));

check('an unknown kind returns null rather than throwing', render('nope', {}, env) === null);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
