# Marketplace setup (Phase 1)

Run these once, in order. Nothing here touches the live marketing site.

## 1. Run the schema

Supabase → SQL Editor → New query → run these two, in order:

1. `supabase/marketplace-schema.sql` — tables, tier rules, RLS
2. `supabase/marketplace-carriers.sql` — carrier registration and verification
3. `supabase/marketplace-billing.sql` — credit purchases and refunds
4. `supabase/marketplace-notifications.sql` — email alerts
5. `supabase/admin-rebuild.sql` — the operations portal. **Run this one last.**
   It also closes a hole in `admin-schema.sql`, whose policies let *any*
   signed-in user read the inbound driver applications. See `ADMIN-SETUP.md`.

It is safe to re-run; every statement is `if not exists` / `create or replace`,
and re-running will not duplicate the seeded prices or drop data.

## 2. Set the CDL encryption key

Driver licence numbers and dates of birth are encrypted at rest with
`pgp_sym_encrypt`. Generate a long random key and store it once:

```sql
insert into app_secrets (key, value)
values ('cdl_key', '<paste 64 random characters here>');
```

Generate one with `openssl rand -base64 48`.

**Keep a copy somewhere safe.** Lose this key and every stored CDL number and
DOB becomes unrecoverable. `app_secrets` has RLS enabled with no policies, so
only `service_role` and the schema's own `SECURITY DEFINER` functions can read
it — never the browser.

## 3. Make yourself an admin

After signing up through the app with your own email:

```sql
insert into profiles (id, role)
select id, 'admin' from auth.users where email = 'you@yourdomain.com'
on conflict (id) do update set role = 'admin';
```

Nobody can self-assign `admin` — the `profiles_self_insert` policy only accepts
`driver` or `carrier`, so this has to be done here.

## 4. Load the FMCSA census

Carrier verification emails a code to the address FMCSA has on file. That
address is **not** on the SAFER web snapshot and **not** in the QCMobile API —
it exists only in the bulk Motor Carrier Census file, and only for roughly 65%
of carriers.

Download the census from <https://data.transportation.gov> (Motor Carrier
Census Information) and load `USDOT`, `LEGAL_NAME`, `DBA_NAME`,
`EMAIL_ADDRESS`, `PHONE`, `CITY`, `STATE`, `STATUS`, `MCS150_DATE` into
`fmcsa_census`. Refresh monthly.

Two quirks worth knowing: some rows have an email sitting in the `FAX` column,
and `MCS150_DATE` can be years old, so the address on file is not always live.
That is exactly why step 5 exists.

## 5. The manual verification path

Roughly a third of carriers have no email on file, and some who do have lost
access to it (owner changed, mailbox gone). Those carriers raise a
`support_tickets` row of kind `verify_help`, you call the phone number on
SAFER, and once satisfied you mark them verified:

```sql
update carriers
   set status = 'verified', verified_at = now(),
       verified_method = 'manual_phone', verified_by = auth.uid()
 where usdot = 1234567;
```

A duplicate-USDOT signup files a `duplicate_usdot` ticket the same way, so a
carrier whose number is already registered reaches you instead of dead-ending.

## 6. Schedule the exclusivity sweep

`sweep_expired_locks()` releases drivers whose carrier went quiet for 48 hours.
It must run on a timer — if it never runs, drivers stay locked forever.

With `pg_cron` (Database → Extensions → enable `pg_cron`):

```sql
select cron.schedule('sweep-locks', '*/15 * * * *', 'select public.sweep_expired_locks();');
```

Or call it from a Cloudflare Pages Function on a cron trigger using the
service-role key. It is deliberately not callable from the browser.

## 7. Set the Worker secrets

The verification email is sent by `worker/index.js`, because the one-time code
is minted by `issue_verification_code()`, which is revoked from the browser.
Only the service-role key can reach it, and that key must never be in a page.

```bash
wrangler secret put SUPABASE_SERVICE_KEY   # Supabase → Settings → API → service_role
wrangler secret put RESEND_API_KEY         # resend.com → API Keys
wrangler secret put STRIPE_SECRET_KEY      # Stripe → Developers → API keys
wrangler secret put STRIPE_WEBHOOK_SECRET  # from the webhook you add below
wrangler secret put CRON_SECRET            # any long random string: openssl rand -hex 32
```

`SUPABASE_URL`, `MAIL_FROM` and `SITE_URL` are plain vars in `wrangler.jsonc`.
Each endpoint returns 503 naming what it is missing rather than failing
silently, so a half-configured deploy says so.

## 8. Add the Stripe webhook

Stripe → Developers → Webhooks → Add endpoint:

- URL: `https://us-unitedservices.com/api/stripe-webhook`
- Events: `checkout.session.completed`,
  `checkout.session.async_payment_succeeded`, `charge.refunded`,
  `charge.dispute.created`

Copy the signing secret into `STRIPE_WEBHOOK_SECRET`.

**The webhook is what grants credits, not the page the customer comes back
to.** A success URL is just a URL — the customer can close the tab before it
loads, and anyone can visit it without paying. If the webhook is not
configured, cards are charged and no credits appear.

Test it with the Stripe CLI before taking a real payment:

```bash
stripe listen --forward-to localhost:8788/api/stripe-webhook
stripe trigger checkout.session.completed
```

Two things the code already handles, worth knowing about:

- Stripe retries until it gets a 2xx, and will deliver the same event twice.
  Purchases are keyed on the payment intent with a unique index, so a repeat
  delivery credits nothing.
- Refunds and disputes arrive against the *charge*, which carries the payment
  intent but none of the checkout session's metadata. Purchases are filed
  under the payment intent for exactly that reason, so a refund can find its
  purchase with nothing but what Stripe sends.

## 9. Email alerts

`marketplace-notifications.sql` adds an outbox table. Triggers write to it in
the same transaction as the event, and a Cloudflare cron drains it every five
minutes — `"triggers": { "crons": ["*/5 * * * *"] }` in `wrangler.jsonc`, which
is free on Workers. Nothing extra to schedule.

Who gets what:

| Event | Goes to | When |
|---|---|---|
| A carrier asks for a driver's CDL | driver | after 10 min, **only if they have not been back since** |
| Driver approves or declines | carrier | at once |
| A carrier pays to reveal contact details | driver | at once |
| "Did you contact this driver?" | carrier | 1 hour after the unlock |
| Last call before auto-release | carrier | within 12 hours of the 48-hour deadline |

Two rules the drain applies, both at send time rather than queue time:

- **Only when they are not online.** A driver who opened the portal after the
  request landed has already seen it, so the email is dropped. This is why the
  CDL alert waits ten minutes instead of firing instantly.
- **Only if it still matters.** A request already answered, or an exclusivity
  prompt the carrier already responded to, is dropped rather than delivered
  late and wrong.

Failures retry with a growing delay and give up after four attempts. A row
stuck mid-send because the Worker died is put back by the next run.

Drivers can turn the CDL alert off in their portal. They are still told when a
carrier pays for their details — that one is about their own personal data, not
a marketing preference.

To test the pipe without waiting for the cron:

```bash
curl -X POST https://us-unitedservices.com/api/drain-notifications \
  -H "Authorization: Bearer $CRON_SECRET"
```

On Resend's free tier this is 3,000 emails a month and 100 a day, which is well
clear of what this volume needs.

## 10. Verify it works



Before trusting any of this, run both suites in `supabase/tests/` against a
local Postgres. They check all three tiers, the harvesting guard, exclusivity,
the 48-hour release, carrier registration and verification, and that anon can
reach nothing.

---

## Things this schema deliberately does not do

- **It does not let a carrier read `driver_profiles`.** They see the
  `driver_search` view and the tier-gated functions, nothing else.
- **It does not treat the driver's word as the release trigger.** A driver
  saying "they never called" is recorded as a dispute signal; only carrier
  silence releases the lock. Otherwise a driver could free themselves by lying.
- **It does not charge for a CDL request.** The gate is a credit balance
  covering the reveal price, so a harvester needs a real card and a real
  transaction before asking for a single licence number.
- **It does not send email itself.** Triggers write to the `notifications`
  outbox; a Worker on a cron sends. If that cron is not running, drivers are
  never told a carrier asked for their CDL, and carriers are never asked
  whether they made contact — which means the 48-hour auto-release is
  releasing people who were never asked the question. Check step 9.
- **It does not push or text.** Email only. Both sides of this are people who
  do not sit in a browser, which is why every message says to use the phone.
- **It does not replace the carrier's own FCRA paperwork.** The consent stored
  in `cdl_requests.consent_text` is the driver authorising *this platform* to
  pass their licence details to *that carrier*. The carrier still owes its own
  standalone FCRA disclosure and written authorisation before pulling an MVR
  or PSP, and the terms of service should say so.
