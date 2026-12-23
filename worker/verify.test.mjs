/* Stripe webhook signature checks. Getting this wrong means anyone who finds
 * the endpoint can mint credits, so each failure mode is tested, not assumed. */
import { verifyStripe } from './index.js';

const SECRET = 'whsec_test_secret_abc123';
const BODY = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed' });

async function sign(body, secret, t) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${body}`));
  return [...new Uint8Array(mac)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const now = () => Math.floor(Date.now() / 1000);
let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = got === want;
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  (accepted=${got}, expected=${want})`}`);
}

const t = now();
const good = await sign(BODY, SECRET, t);

check('a genuine signature is accepted',
  (await verifyStripe(BODY, `t=${t},v1=${good}`, SECRET)).ok, true);

check('a tampered body is rejected',
  (await verifyStripe(BODY.replace('evt_1', 'evt_2'), `t=${t},v1=${good}`, SECRET)).ok, false);

check('a signature made with another secret is rejected',
  (await verifyStripe(BODY, `t=${t},v1=${await sign(BODY, 'whsec_attacker', t)}`, SECRET)).ok, false);

check('a replayed delivery older than 5 minutes is rejected',
  (await verifyStripe(BODY, `t=${t - 400},v1=${await sign(BODY, SECRET, t - 400)}`, SECRET)).ok, false);

check('a delivery 4 minutes old is still accepted',
  (await verifyStripe(BODY, `t=${t - 240},v1=${await sign(BODY, SECRET, t - 240)}`, SECRET)).ok, true);

check('a future timestamp beyond the window is rejected',
  (await verifyStripe(BODY, `t=${t + 400},v1=${await sign(BODY, SECRET, t + 400)}`, SECRET)).ok, false);

check('a missing header is rejected',
  (await verifyStripe(BODY, null, SECRET)).ok, false);

check('a header with no v1 is rejected',
  (await verifyStripe(BODY, `t=${t}`, SECRET)).ok, false);

check('a header with no timestamp is rejected',
  (await verifyStripe(BODY, `v1=${good}`, SECRET)).ok, false);

check('garbage in the header is rejected',
  (await verifyStripe(BODY, 'not-a-signature', SECRET)).ok, false);

check('a signature that is right but one byte short is rejected',
  (await verifyStripe(BODY, `t=${t},v1=${good.slice(0, -1)}`, SECRET)).ok, false);

// Stripe sends several v1 values during a secret rotation.
check('several v1 values, one of them valid, is accepted',
  (await verifyStripe(BODY, `t=${t},v1=${await sign(BODY, 'whsec_old', t)},v1=${good}`, SECRET)).ok, true);

check('several v1 values, none valid, is rejected',
  (await verifyStripe(BODY, `t=${t},v1=deadbeef,v1=${await sign(BODY, 'whsec_old', t)}`, SECRET)).ok, false);

check('an empty body still verifies when correctly signed',
  (await verifyStripe('', `t=${t},v1=${await sign('', SECRET, t)}`, SECRET)).ok, true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
