# Deploying the marketplace

A runbook, in order. Each step says how to tell it worked. Nothing here is
reversible by guessing, so do not skip the checks.

Three accounts are involved: **Supabase** (database, auth), **Cloudflare**
(the site and the Worker), **Stripe** (card payments). Plus **Resend** for
email.

---

## 0. Rotate the Supabase secret key — do this first

A service-role key was pasted into a chat transcript during development. A
service-role key bypasses every row-level security policy in the project: it
can read every driver's phone number, every CDL record and every carrier's
balance, and it can change any of them.

**Supabase → Settings → API Keys → rotate the `service_role` / secret key.**

Rotating invalidates the old one. Until you do, everything below is being
built on a key that is written down somewhere outside your control.

Nothing in this repository contains that key, and nothing should: it goes
into the Worker as a secret in step 6.

---

## 1. The database

Supabase → SQL Editor. Run these **in this order**, one at a time. Each is
safe to re-run, and the whole sequence has been tested end to end on a clean
database and then again over itself.

| # | File | What it adds |
|---|---|---|
| 1 | `supabase/schema.sql` | the public Apply / Partner forms |
| 2 | `supabase/published-views.sql` | the public board views |
| 3 | `supabase/security-fix.sql` | supersedes part of the above; closes anon reads |
| 4 | `supabase/admin-schema.sql` | offers and driver cards |
| 5 | `supabase/offer-details.sql` | richer offer fields |
| 6 | `supabase/leads-extras.sql` | extra lead columns |
| 7 | `supabase/marketplace-schema.sql` | the three-tier model, 16 tables, RLS |
| 8 | `supabase/marketplace-carriers.sql` | USDOT lookup, registration, verification |
| 9 | `supabase/marketplace-billing.sql` | credit packs, the starter pack, refunds |
| 10 | `supabase/marketplace-notifications.sql` | the email outbox |
| 11 | `supabase/marketplace-refunds.sql` | the no-contact refund |
| 12 | `supabase/admin-rebuild.sql` | **last** — tightens the admin policies |

**Step 12 prints a warning** that no admin exists. That is expected; step 2
below fixes it. It needs `is_admin()` from file 7, which is why it is last.

**Check it worked.** This should return `4`:

```sql
select count(*) from pg_policies
 where tablename in ('driver_leads','company_leads');
```

Two of those four must have `is_admin()` as their condition. If they say
`true` instead, file 12 did not run.

---

## 2. Give yourself the operator role

Until now, offers and leads were writable by any signed-in Supabase user.
File 12 changed that to "only an account whose profile says admin". Your
existing admin login has no profile row, so **`/admin` will not work until
you run this**:

```sql
insert into public.profiles (id, role)
select id, 'admin' from auth.users where email = 'you@example.com'
on conflict (id) do update set role = 'admin';
```

**Check:** sign in at `/admin` and at `/app/admin.html`. Both should load.
If the operations console shows "not an operator account", the profile row
is missing or the email did not match.

See `supabase/ADMIN-SETUP.md` for moving off the old
`admin@unitedservices.app` account, which is on a domain nobody here owns.

---

## 3. The CDL encryption key

CDL numbers and dates of birth are encrypted at rest. The key is **not** in
this repository and must never be committed.

```sql
insert into public.app_secrets (key, value)
values ('cdl_key', '<a long random string you generate>')
on conflict (key) do nothing;
```

> **Keep a copy somewhere safe.** If this key is lost, every stored CDL
> becomes unreadable permanently. There is no recovery path — that is the
> point of encrypting them.

**Check:** `select count(*) from app_secrets where key = 'cdl_key';` → `1`.

---

## 4. Stripe

1. **Products are not needed** — prices are decided server-side from
   `price_table`, so a carrier cannot send their own amount. (The browser
   sends only a pack id; `tests/portal-check.js` asserts that.)
2. Get your **secret key** from Stripe → Developers → API keys.
3. Add a **webhook endpoint**: `https://us-unitedservices.com/api/stripe-webhook`
   Subscribe to all four of these — the Worker handles each, and leaving one
   out means that case silently never credits or never reverses:
   - `checkout.session.completed`
   - `checkout.session.async_payment_succeeded` (delayed payment methods)
   - `charge.refunded`
   - `charge.dispute.created`
4. Copy the webhook's **signing secret** (`whsec_…`).

Use **test mode** first. Everything below works identically with test keys.

---

## 5. Resend, and Supabase SMTP

Two separate things send email, and **both** need setting up. Missing the
second one is silent and fatal.

### 5a. Resend — for the Worker's mail

This covers carrier verification codes, CDL request alerts and the
exclusivity prompts.

1. Create an account, add the domain `us-unitedservices.com`.
2. Add the DKIM and SPF records Resend gives you to Cloudflare DNS.
3. Wait for Resend to show the domain **verified** — until it does, mail is
   silently dropped or lands in spam.
4. Create an API key (used in step 6).

Free tier is 3,000 a month / 100 a day, which is ample at this volume.

### 5b. Supabase custom SMTP — for sign-up confirmation

**Sign-up confirmation email is sent by Supabase, not by the Worker.** On a
project with no custom SMTP configured, Supabase:

> "will refuse to deliver messages to addresses that are not part of the
> project's team"

and caps sending at **2 messages per hour** on every plan. Supabase says the
built-in sender "is not meant for production use".

So until this is configured, **nobody outside your own team can complete
sign-up.** They get an account they can never confirm, and therefore never
sign in to. No error is shown — the email simply never arrives.

**Supabase → Authentication → Emails → SMTP Settings → enable custom SMTP**,
pointed at the Resend account from 5a:

| Field | Value |
|---|---|
| Host | `smtp.resend.com` |
| Port | `465` |
| Username | `resend` |
| Password | your Resend API key |
| Sender email | `verify@us-unitedservices.com` |
| Sender name | `United Services` |

Enabling custom SMTP raises the limit to 30/hour; raise it further under
**Rate Limits** if sign-ups need it.

**Check:** sign up with an address that is *not* a Supabase team member and
that you can actually read. The confirmation mail should arrive within a
minute. If it does not, this step is not done, whatever the dashboard says.

> Supabase sends a confirmation **link** by default. That is fine and is what
> the sign-in page tells people to expect. Only switch the template to a
> numeric code if you specifically want one.

## 6. Worker secrets

These never go in `wrangler.jsonc` — that file is committed. Run each and
paste the value when prompted:

```bash
npx wrangler secret put SUPABASE_SERVICE_KEY    # the NEW key from step 0
npx wrangler secret put STRIPE_SECRET_KEY
npx wrangler secret put STRIPE_WEBHOOK_SECRET
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put CRON_SECRET             # any long random string
```

The non-secret settings (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `MAIL_FROM`,
`SITE_URL`) are already in `wrangler.jsonc`. The anon key is public by design;
if you ever change it in Supabase, change it there and in `public/js/config.js`.

**Check:** `npx wrangler secret list` shows all five.

---

## 7. Deploy

```bash
npx wrangler deploy
```

This publishes the static site **and** the Worker in front of it. The cron
trigger (`*/5 * * * *`, which releases drivers whose 48 hours ran out and
sends queued email) is in
`wrangler.jsonc` and goes live with the deploy.

**Check:** `npx wrangler tail` in one terminal, then load the site. You
should see requests. Unknown URLs must return a real 404, not the homepage.

---

## 8. FMCSA lookups

Nothing to load. When a carrier enters a USDOT in their profile, the Worker
asks FMCSA's own Company Census File for that one number and keeps a copy for
a day. Sign-up never touches FMCSA. About 65% of carriers have an email on
file; the rest go through the support path, where you call the SAFER phone
number yourself and mark them verified in the operations console.

FMCSA limits how often an anonymous caller may ask. A free app token raises
that limit: create one at <https://data.transportation.gov> (sign in →
Developer Settings → App Tokens), then

```bash
npx wrangler secret put FMCSA_APP_TOKEN
```

It works without one, but a busy hour may show carriers "We could not reach
FMCSA just now", so set it before you launch.

**Check:** as a test carrier, enter a real USDOT. The company name should
appear, with the email masked.

---

## 9. Smoke test it, in test mode

In order, as a real carrier would:

1. **Sign up** at `/app/login` → Create account → Carrier. Email and
   password only; no USDOT is asked for here. Confirm the email, then sign
   in. (If no mail arrives, step 5b is not done.)
2. **Create the carrier profile** — this is where the USDOT goes in. The
   masked census email should appear. Verify with the emailed code.
3. **Buy the starter pack** — 60 credits for $30. Use Stripe test card
   `4242 4242 4242 4242`. Balance should go to 60.
4. **Request a CDL** from a test driver account. The driver should get an
   email (check the outbox: `select kind, status from notifications`).
5. **Approve** it as the driver, with the consent box ticked.
6. **Unlock** the contact. 60 credits spent, phone and email revealed.
7. **Refund** in Stripe. The credits should come back off the balance —
   never below zero.

If step 4 produces no email, the cron has not fired yet (up to 5 minutes),
or Resend's domain is not verified.

---

## What this does *not* do

Worth knowing before you launch:

- **No automated MVR or PSP checks.** The carrier runs those themselves with
  the CDL details the driver consented to share. That is deliberate — the
  obligations under the DPPA and the FCRA sit with the carrier, not with us.
- **No SMS.** Email only. SMS would need a Twilio account and A2P
  registration, and is not free.
- **No background check on carriers** beyond the FMCSA census and, where
  that fails, your own phone call.
- **Verification does not prove good faith.** It proves the person controls
  the email FMCSA has on file. A verified carrier can still behave badly;
  that is what blocking, disputes and the refund ratio are for.
- **Unverified carriers can still request a CDL.** The driver decides. They
  cannot buy credits or unlock contacts.

## Running cost

| | |
|---|---|
| Supabase free tier | $0 |
| Cloudflare Workers free tier (incl. cron) | $0 |
| Resend free tier | $0 |
| Stripe | 2.9% + 30¢ per charge |
| Domain | ~$12/year |

Free tiers cover the early volume. The first thing likely to need paying for
is Supabase, if the database passes 500 MB or the project is paused for
inactivity.
