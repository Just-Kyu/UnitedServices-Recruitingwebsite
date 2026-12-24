# Browser tests

Two headless-Chromium checks. Neither touches the live Supabase project: the
portal test replaces `window.supabase` with a stub, so every screen renders
from fixed data.

```bash
cd public && python3 -m http.server 8912 &
node ../tests/page-check.js      # every page loads, guards redirect when signed out
node ../tests/portal-check.js    # the driver and carrier portals render and behave
node ../tests/admin-check.js     # the operations portal
```

`portal-check.js` covers, among others:

- tier 1 contains no name, phone or email anywhere on the page
- tier 2 reveals the name alongside the licence, which is what PSP needs
- tier 3 shows the phone, with the 48-hour prompt and its exact wording
- Approve stays disabled until the driver ticks the consent box
- the consent sentence names the carrier that actually asked
- an unverified carrier is flagged to the driver before they decide
- the starter pack hides itself once used
- **checkout sends a pack id and nothing else** — no price, no amount, no
  credit count. A browser that can name its own price can buy 500 credits
  for a penny.

`admin-check.js` covers:

- the portal opens on **Today**, with no data-entry form on the landing tab —
  the old one opened on "Add a carrier offer" while verification, tickets and
  disputes had no screen at all
- the SAFER phone number to call is on the verification row
- marking a carrier verified sends the note the operator actually typed
- a dispute shows what was paid and the carrier's current balance
- **no driver name, phone or email appears on the driver roster**
- unlawful tags are named, highlighted and strippable in one click, and the
  add-offer form refuses them before the round trip
- a signed-in non-admin gets a plain refusal and **no admin query is attempted**

Three Node suites need no server:

```bash
node worker/usdot.test.mjs       # keys, FMCSA lookup, the Cloudflare Pages entry point
node worker/verify.test.mjs      # Stripe webhook signature verification
node worker/mail.test.mjs        # every notification email template
```

`mail.test.mjs` renders all six templates, including with an empty payload, and
asserts the exclusivity email carries the required 48-hour wording verbatim,
that an unverified carrier is called out to the driver, and that the emails
push phone contact rather than the site.

It checks a genuine signature passes and that a tampered body, a foreign
secret, a stale or future timestamp, a truncated digest and a malformed
header are all refused.

`supabase/tests/07-schedule-test.sql` needs its stand-ins first, because plain
Postgres has no `pg_cron` or `pg_net`: load the schema, then
`07-schedule-shim.sql`, then `marketplace-schedule.sql` without its two
`create extension` lines, then the test.

## Everything at once

`end-to-end.js` goes through every function in turn — public forms, sign-up,
codes, password reset, both portals, payments, refunds, the operator screens —
with a real browser, the real server code and a real Postgres. Only Supabase
Auth and its REST layer, Stripe, Resend and FMCSA are stand-ins
(`local-stack.js`). Run it before anything that touches a page and the database
together: the other browser tests use canned data, and passed for weeks while a
missing column kept every portal page blank.

```bash
npm i --no-save pg @supabase/supabase-js@2
PGHOST=/tmp PGPORT=5435 node tests/end-to-end.js   # any local Postgres 15+
supabase/build-setup.sh --check                    # setup-all.sql is current
```

