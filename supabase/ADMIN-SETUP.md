# Admin — one-time setup

There are two admin screens, and they do different jobs.

| | What it is for |
|---|---|
| **`/admin`** | The marketing site's content: carrier offers, available-driver cards, and the inbound Apply / Partner forms. |
| **`/app/admin.html`** | Marketplace operations: carrier verification, support tickets, disputes, credits, the audit log. |

Both are gated on the same thing — a Supabase account whose profile row says
`role = 'admin'`.

---

## 1. Run the SQL

In the Supabase SQL editor, in this order:

1. `schema.sql` — the public forms
2. `admin-schema.sql` — offers and drivers
3. `marketplace-schema.sql`, `marketplace-carriers.sql`, `marketplace-billing.sql`
4. `marketplace-notifications.sql` — email alerts
5. `marketplace-refunds.sql` — the no-contact refund
6. **`admin-rebuild.sql`** — run this last; it needs `is_admin()` from step 3

## 2. Make your account an operator

> **Read this before running `admin-rebuild.sql`, or `/admin` will stop working
> for you.**

Until step 1, offers and leads were writable by **any** signed-in Supabase
user. `admin-rebuild.sql` changes that to "only an account whose profile says
admin" — see *Why that changed* below. Your existing admin login has no profile
row, so it needs one:

```sql
-- whichever address you sign in with
update public.profiles set role = 'admin'
 where id = (select id from auth.users where email = 'you@example.com');
```

If that updates **0 rows**, the account has no profile row yet. Create one:

```sql
insert into public.profiles (id, role)
select id, 'admin' from auth.users where email = 'you@example.com'
on conflict (id) do update set role = 'admin';
```

`admin-rebuild.sql` prints a warning if it finds no admin at all.

Signing in to `/app/admin.html` with a non-operator account shows a plain
"not an operator account" screen rather than an empty console.

---

## Why that changed

`admin-schema.sql` protected offers, drivers and the inbound leads like this:

```sql
create policy driver_leads_admin_all on public.driver_leads
  for all to authenticated using (true) with check (true);
```

An earlier version of this file said that exposing the `/admin` link was safe
because writes need an auth session. **That reasoning held only while every
account was yours.** `authenticated` is not "the admin" — it is every signed-in
user. Supabase accepts self-signup with the public anon key, and the
marketplace now hands out driver and carrier accounts deliberately.

So as it stood, anyone who registered as a driver could read every inbound
application — real names, phone numbers and email addresses — and delete the
job board.

The policies now test `public.is_admin()`. `tests/04-admin-test.sql` signs in
as a carrier and as a driver and asserts that both see zero leads.

---

## `/admin` — the content screens

- **Offers** — carrier job offers (company, location, route, equipment, pay,
  tags, badge, logo). They appear on the homepage "offers today" strip and the
  **Available offers** board. Editable; toggle Live/Draft, or delete.
- **Drivers** — available-driver cards, shown on **For Companies**.
- **Inbound leads** — the work queue of everyone who submitted the Apply or
  Partner forms, with their contact details.

### Tags that cannot lawfully screen applicants

Live offers once carried `Men only` and `age: 25-60`. Title VII and the ADEA do
not permit a job ad to screen on sex or age.

`admin-rebuild.sql` adds a trigger that **rejects such tags on insert and
update**, so saving one from either admin screen now fails with an explanation
rather than going live. Rows saved before the trigger existed are counted on
the operations dashboard, which offers a one-click strip.

---

## `/app/admin.html` — operations

**Today** is the landing tab and holds the work that stalls if nobody looks:

- **Waiting on verification** — carriers whose FMCSA email never confirmed. The
  number SAFER lists is printed on the row. Anyone marked *asked for help*
  could not reach that mailbox. Call, satisfy yourself the company is real and
  did register here, then record who you spoke to — the note is required and
  goes to the audit log.
- **Support** — a duplicate USDOT means someone tried to register a number that
  already has an account. The row carries their email and the number on file.
- **Disputes** — including no-contact refund claims that need a human. The row
  shows what was paid and the carrier's current balance.

**Carriers** — search by USDOT, MC, name or email. Adjust credits (reason
required, balance cannot go below zero), block or unblock, verify. Shows spend,
unlocks and starter-pack claims against the cap of 3.

**Drivers** — the roster. **Names, phone numbers and email addresses are
deliberately not returned.** Contact details are released by the driver's own
consent and a carrier's payment; an operator browsing them freely would undo
that.

**Audit** — every verification, refund, block and credit adjustment, with who
did it.

---

## Security notes

- Both screens require a Supabase auth session **and** `role = 'admin'`. The
  anon key the public site uses can read published listings and nothing else.
- Change the password any time in Supabase → Authentication → Users.
- Each operator should have their own login. The audit log records who acted,
  which is worth nothing if everyone shares one account.

> **Never commit a password.** One was previously written into this file and
> into `admin-schema.sql`, so it still exists in this repository's git history.
> Rotating it in Supabase → Authentication → Users is what actually protects
> the account — editing these files does not.

## Moving the admin account to an address you control

The original account was `admin@unitedservices.app` — a domain nobody on the
team owns. That matters: Supabase sends password-recovery mail to the account's
address, so whoever controls that domain can take the account over.

1. **Supabase → Authentication → Users → Add user → Create new user.**
   Use an email you actually receive mail at, set a long random password, and
   tick **Auto Confirm User** so no verification email is needed.
2. **Give it the operator role** with the SQL in step 2 above. Without that it
   can sign in and see nothing.
3. **Sign in at `/admin`** with that full email address to confirm it works.
   The login field accepts either a full email or a bare username (a username
   gets `@us-unitedservices.com` appended — see `ADMIN_DOMAIN` in
   `js/admin.js`).
4. **Delete the old `admin@unitedservices.app` user** from the same screen.

There is no need for access to the old mailbox to do any of this — creating and
deleting users from the dashboard doesn't send mail when Auto Confirm is on.
