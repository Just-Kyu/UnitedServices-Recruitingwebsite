# Marketplace setup (Phase 1)

Run these once, in order. Nothing here touches the live marketing site.

## 1. Run the schema

Supabase → SQL Editor → New query → run these two, in order:

1. `supabase/marketplace-schema.sql` — tables, tier rules, RLS
2. `supabase/marketplace-carriers.sql` — carrier registration and verification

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
```

`SUPABASE_URL` and `MAIL_FROM` are plain vars in `wrangler.jsonc`. Until all
four are set, the endpoint returns 503 and the carrier is pointed at the phone
path instead of failing silently.

## 8. Verify it works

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
- **Card payment is not connected.** The credit packs render and the prices
  are real, but the buy button says so rather than pretending. Stripe is the
  last piece before launch.
- **It does not email drivers when a carrier asks for their CDL.** They have to
  open the portal to see the request. Drivers do not check this site daily, so
  this matters more than it sounds and is the next thing worth building.
- **It does not replace the carrier's own FCRA paperwork.** The consent stored
  in `cdl_requests.consent_text` is the driver authorising *this platform* to
  pass their licence details to *that carrier*. The carrier still owes its own
  standalone FCRA disclosure and written authorisation before pulling an MVR
  or PSP, and the terms of service should say so.
