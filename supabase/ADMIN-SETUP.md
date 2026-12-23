# Operations portal — setup

The portal lives at **`/app/admin.html`**. `/admin.html` redirects to it.

From it you work the three queues that stall without you — carrier
verification, support tickets, disputes — and manage carriers, drivers, the
public job board and the inbound forms.

## 1. Run the SQL

In order, in the Supabase SQL editor:

1. `schema.sql` — the public forms (if not already run)
2. `admin-schema.sql` — offers and drivers
3. `marketplace-schema.sql`, `marketplace-carriers.sql`, `marketplace-billing.sql`
4. **`admin-rebuild.sql`** — the operations portal

`admin-rebuild.sql` must run last: it needs `is_admin()` from the marketplace
schema.

## 2. Make yourself an operator

Create the account through the normal sign-up at `/app/login.html`, then:

```sql
update public.profiles set role = 'admin'
 where id = (select id from auth.users where email = 'you@example.com');
```

Do this **before or right after** running `admin-rebuild.sql`. Until a profile
has `role = 'admin'`, nobody can read offers, drivers or the inbound leads —
the script prints a warning if it finds no admin.

Signing in with an account that is not an operator shows a plain "not an
operator account" screen rather than an empty console.

---

## What `admin-rebuild.sql` changes, and why

### It closes a hole in `admin-schema.sql`

The old policies read:

```sql
create policy driver_leads_admin_all on public.driver_leads
  for all to authenticated using (true) with check (true);
```

`authenticated` is not "the admin" — it is **every signed-in user**. That was
survivable while the only account was yours, but Supabase accepts self-signup
with the public anon key by default, and the marketplace now hands out driver
and carrier accounts deliberately.

As written, anyone who registered could read every inbound application —
real names, phone numbers and email addresses — and delete the job board.

The policies now test `public.is_admin()`. `tests/04-admin-test.sql` signs in
as a carrier and as a driver and asserts both see zero leads.

### It refuses unlawful screening tags

Live offers carried `Men only` and `age: 25-60`. Title VII and the ADEA do not
permit a job ad to screen on sex or age. A trigger now rejects such tags on
insert *and* update, the add-offer form refuses them before the round trip, and
the dashboard counts rows that were saved before the trigger existed so you can
clear them — there is a one-click **Strip the tags** on each.

### It adds the operations functions

Every one is `security definer` and re-checks `is_admin()` internally:
`admin_overview`, `admin_verify_queue`, `admin_mark_verified`, `admin_tickets`,
`admin_resolve_ticket`, `admin_disputes`, `admin_resolve_dispute`,
`admin_carriers`, `admin_set_blocked`, `admin_adjust_credits`, `admin_drivers`,
`admin_audit`.

Hiding the tabs in the browser is a courtesy, not a boundary.

---

## What you can do

**Today** — the landing tab, and the whole point of the rebuild. The old portal
opened on an "Add a carrier offer" form while the work that actually stalls had
no screen at all.

- **Waiting on verification** — carriers whose FMCSA email never confirmed. The
  number SAFER lists is printed on the row. Anyone marked *asked for help*
  could not reach that mailbox. Call, satisfy yourself the company is real and
  did register here, then record who you spoke to — the note is required and
  goes in the audit log.
- **Support** — a duplicate USDOT means someone tried to register a number that
  already has an account. The row carries their email and the number on file.
- **Disputes** — a carrier paid to reveal a driver and says the driver never
  responded. The row shows what was paid and their current balance. Approving
  returns the credits. Either way the carrier keeps the details; that cannot be
  un-shown.

**Carriers** — search by USDOT, MC, name or email. Adjust credits (a reason is
required, and the balance cannot go below zero), block or unblock, or verify.
Shows spend, unlocks and starter-pack claims against the cap of 3.

**Drivers** — the roster. **Names, phone numbers and email addresses are
deliberately not returned by `admin_drivers`.** A driver's contact details are
released by their own consent and a carrier's payment; an operator browsing them
freely would undo that.

**Board** — the public job board and the inbound forms.

**Audit** — every verification, refund, block and credit adjustment, with who
did it.

---

## The old portal

`public/admin.html` was a public URL behind a password compared in JavaScript.
Anyone could read it in view-source, and the database never knew about it — the
RLS policies trusted *any* signed-in user, so the password was the only thing
standing in the way, and it was not standing anywhere. It now redirects.

If you still have the `admin@unitedservices.app` user, either give it a profile
row with `role = 'admin'` or delete it and use your own account.
