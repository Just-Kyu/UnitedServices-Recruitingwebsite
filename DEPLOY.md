# Deploying the marketplace

A runbook, in order. Each step says how to tell it worked. Nothing here is
reversible by guessing, so do not skip the checks.

Three accounts are involved: **Supabase** (database, auth), **Cloudflare**
(the site and the code behind it), **Stripe** (card payments). Plus **Resend** for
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
into Cloudflare as a secret in step 6.

---

## 1. The database — before email

> **Do this before step 5.** Until this file has run, any signed-in account can
> read every driver application you have received. Nobody outside can confirm an
> account while email is off, which is what is protecting them today.

1. Open `supabase/setup-all.sql` on GitHub and copy all of it (the copy button
   at the top right of the file).
2. Supabase → **SQL Editor** → **New query** → paste → **Run**.
3. Supabase warns about destructive operations. That is the access rules being
   rebuilt; no rows are deleted. Confirm.

It either finishes completely or changes nothing, and it is safe to run again.
It is the twelve separate files joined in order by `build-setup.sh`.

**Check:** the result underneath shows:

| check | result |
|---|---|
| Operator accounts | the email you use for `/admin` |
| Timed jobs (should be 2) | 2 |
| Credit packs (should be 6) | 6 |
| CRON_SECRET for Cloudflare | copy this for step 6 |
| CDL key | copy this somewhere safe — see step 3 |

---

## 2. If "Operator accounts" says NONE

Your `/admin` login uses a different email. Put it in and run:

```sql
insert into public.profiles (id, role)
select id, 'admin' from auth.users where email = 'you@example.com'
on conflict (id) do update set role = 'admin';
```

**Check:** `/admin` and `/app/admin` both open. See `supabase/ADMIN-SETUP.md`
for moving off `admin@unitedservices.app`, a domain nobody here owns.

---

## 3. Keep a copy of the CDL key

Licence numbers and dates of birth are encrypted with the key from step 1. It
was made inside your database and is not in this repository. **If it is lost,
every stored CDL is unreadable for good.** Keep a copy in a password manager.

---

## 4. Stripe

**Optional at first.** While `STRIPE_SECRET_KEY` is not set, a carrier who picks
a pack sends you a payment request instead. It appears in `/app/admin` under
Support. Email them your payment details, and when the money arrives, type the
payment reference and press **received, add credits**. Add the Stripe keys later
and the same buttons take cards; nothing else changes.

1. **Products are not needed** — prices are decided server-side from
   `price_table`, so a carrier cannot send their own amount. (The browser
   sends only a pack id; `tests/portal-check.js` asserts that.)
2. Get your **secret key** from Stripe → Developers → API keys.
3. Add a **webhook endpoint**: `https://us-unitedservices.com/api/stripe-webhook`
   Subscribe to all four of these — the site handles each, and leaving one
   out means that case silently never credits or never reverses:
   - `checkout.session.completed`
   - `checkout.session.async_payment_succeeded` (delayed payment methods)
   - `charge.refunded`
   - `charge.dispute.created`
4. Copy the webhook's **signing secret** (`whsec_…`).

Use **test mode** first. Everything below works identically with test keys.

---

## 5. Email

Two things send email, and both need Resend.

### 5a. Resend

1. Create an account at resend.com and add the domain `us-unitedservices.com`.
2. Add the DNS records it shows you in Cloudflare → your domain → DNS. They are
   new records. **Leave the existing GoDaddy ones alone** — those run your
   mailbox.
3. Wait until Resend shows the domain as **Verified**.
4. Create an API key. You need it twice: below, and in step 6.

### 5b. Sign-up and password codes (Supabase sends these)

Without this, Supabase only emails members of your own Supabase team, two an
hour. Everyone else signs up and never gets a code.

**Supabase → Authentication → Emails → SMTP Settings** → turn on custom SMTP:

| Field | Value |
|---|---|
| Sender email | `verify@us-unitedservices.com` |
| Sender name | `United Services` |
| Host | `smtp.resend.com` |
| Port | `465` |
| Username | `resend` |
| Password | your Resend API key |

Then **Authentication → Emails → Templates**. The standard emails contain a link
and no code, and the sign-in page asks for a code. Replace the body of two:

*Confirm sign up* — subject `Your United Services code`:

```html
<p>Your code is:</p>
<p style="font-size:28px;letter-spacing:4px"><b>{{ .Token }}</b></p>
<p>Enter it on the sign-up page to finish creating your account.</p>
<p>If you did not sign up at us-unitedservices.com, ignore this email.</p>
```

*Reset password* — subject `Reset your United Services password`:

```html
<p>Your code is:</p>
<p style="font-size:28px;letter-spacing:4px"><b>{{ .Token }}</b></p>
<p>Enter it with your new password.</p>
<p>If you did not ask for this, ignore this email. Your password has not changed.</p>
```

Last, **Authentication → URL Configuration**: Site URL
`https://us-unitedservices.com`, and add
`https://us-unitedservices.com/app/login` under Redirect URLs.

**Check:** sign up at `/app/login` with an address that is not on your Supabase
team. The code should arrive within a minute.

The limit starts at 30 emails an hour; raise it under **Rate Limits** when you
need to.

---

## 6. Secrets, in Cloudflare

The site runs on **Cloudflare Pages**. Its `/api/` addresses are what send
verification codes, take payments and send email, and they need these keys.

**Cloudflare → Workers & Pages → unitedservices-recruitingwebsite → Settings
→ Variables and Secrets.** Choose **Production**, add each one, and pick the
encrypted / secret type:

| Name | Where to get it |
|---|---|
| `SUPABASE_SERVICE_KEY` | the NEW key from step 0 |
| `RESEND_API_KEY` | step 5a |
| `STRIPE_SECRET_KEY` | step 4 |
| `STRIPE_WEBHOOK_SECRET` | step 4 (`whsec_…`) |
| `CRON_SECRET` | the result of step 1 |

Nothing else needs setting. The public settings are already in
`functions/api/[[path]].js`; if you ever change the Supabase anon key, change
it there and in `public/js/config.js`.

---

## 7. Deploy

Every merge to `main` deploys by itself. **Secrets only reach a new deploy**,
so after adding or changing one: Deployments → the latest production one →
**Retry deployment**.

There is no command to run. Do not use `npx wrangler deploy`: it creates a
separate Worker that your domain does not point to.

**Check:** open <https://us-unitedservices.com/api/checkout>. It should show
`{"error":"POST only"}`. If you see the "page not found" page, the `functions`
folder was not deployed.

Then check the email timer, ten minutes later, in the SQL Editor:

```sql
select status_code, content, created
  from net._http_response order by created desc limit 3;
```

| `status_code` | Meaning |
|---|---|
| 200 | working |
| 401 | `CRON_SECRET` in Cloudflare is not the same as in Supabase |
| 503 | a secret is missing; `content` names it |
| 404 | the site's code is not deployed |

---

## 8. FMCSA lookups

Nothing to load. When a carrier enters a USDOT in their profile, the site
asks FMCSA's own Company Census File for that one number and keeps a copy for
a day. Sign-up never touches FMCSA. About 65% of carriers have an email on
file; the rest go through the support path, where you call the SAFER phone
number yourself and mark them verified in the operations console.

That file sometimes refuses everyone for a while ("too many requests"). When it
does, the site asks FMCSA's safety census instead, which lists active carriers
with the same email address and is refreshed about monthly.

FMCSA limits how often an anonymous caller may ask. A free app token raises
that limit: create one at <https://data.transportation.gov> (sign in →
Developer Settings → App Tokens), then add it in Cloudflare as
`FMCSA_APP_TOKEN`, the same way as step 6.

It works without one. Set it if carriers report "We could not reach FMCSA just
now".

**Check:** as a test carrier, enter a real USDOT. The company name should
appear, with the email address FMCSA has on file.

---

## 9. Smoke test it, in test mode

In order, as a real carrier would:

1. **Sign up** at `/app/login` → Create account → Carrier. Email and
   password only; no USDOT is asked for here. Finish
   with the emailed code. (No email? Step 5b is not done.)
2. **Create the carrier profile** — this is where the USDOT goes in. The
   FMCSA email should appear. Verify with the emailed code.
3. **Buy the starter pack** — 60 credits for $30. Use Stripe test card
   `4242 4242 4242 4242`. Balance should go to 60.
4. **Request a CDL** from a test driver account. The driver should get an
   email (check the outbox: `select kind, status from notifications`).
5. **Approve** it as the driver, with the consent box ticked.
6. **Unlock** the contact. 60 credits spent, phone and email revealed.
7. **Refund** in Stripe. The credits should come back off the balance —
   never below zero.

If step 4 produces no email, wait: alerts to a driver are held for 10
minutes, then go out on the next 5-minute run. Still nothing? Run the check in
step 7, and make sure Resend shows the domain as verified.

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
| Cloudflare Pages free tier | $0 |
| Resend free tier | $0 |
| Stripe | 2.9% + 30¢ per charge |
| Domain | ~$12/year |

Free tiers cover the early volume. The first thing likely to need paying for
is Supabase, if the database passes 500 MB or the project is paused for
inactivity.
