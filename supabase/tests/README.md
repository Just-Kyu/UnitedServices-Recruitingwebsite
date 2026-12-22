# Schema tests

`marketplace-schema.sql` enforces the three-tier disclosure model in the
database itself, not in the browser, so the rules are worth testing before the
file is run against production.

These run against a throwaway local Postgres 16 — never against Supabase.

```bash
initdb -D /tmp/pgtest -A trust
pg_ctl -D /tmp/pgtest -o '-p 5433 -k /tmp' start
createdb -p 5433 -h /tmp usr_test

psql -p 5433 -h /tmp -d usr_test -v ON_ERROR_STOP=1 \
  -f supabase/tests/00-local-shim.sql \
  -f supabase/marketplace-schema.sql \
  -f supabase/tests/01-marketplace-test.sql
```

`00-local-shim.sql` stands in for the pieces of Supabase the schema leans on:
the `auth.users` table, `auth.uid()` (here reading a GUC instead of a JWT), and
the `anon` / `authenticated` / `service_role` roles.

## What is covered

| # | Check |
|---|---|
| 1 | `lookup_usdot` masks the registered email — typing DOT numbers can't harvest carrier contacts |
| 2 | CDL number is ciphertext at rest |
| 3 | Tier 1: a carrier browsing `driver_search` sees no identifying column |
| 4 | A carrier gets **zero rows** from `driver_profiles` directly |
| 5 | Tier 2 read fails with no consent |
| 6 | Harvesting guard: CDL request refused when credits < reveal price |
| 7–8 | With credits, request → driver consents → carrier reads the licence **including the name**, which PSP requires |
| 9 | A *different* carrier still cannot read it |
| 10 | Tier 3: contact hidden before payment |
| 11 | Unlock debits exactly the category price and writes the ledger |
| 12 | Exclusivity: a second carrier is refused while the driver is in contact |
| 13 | Re-unlocking the same driver does not charge twice |
| 14 | 48h silence releases the driver |
| 15 | A released driver can then be unlocked by someone else |
| 16 | The first carrier **keeps** the contact details after release |
| 17 | anon is denied `driver_profiles`, `driver_search` and `cdl_key()` |
| 18 | Every tier crossing lands in `audit_log` |
| 19 | An **unverified** carrier may request — the driver decides |
| 20 | The driver sees who is asking, their USDOT, and whether they're verified |
| 21 | The consent sentence names the real carrier, not client-supplied text |
| 22 | An unverified carrier is capped at 5 CDL requests a day |

Re-running `marketplace-schema.sql` over a populated database is also checked:
it must not error, drop data, or duplicate the seeded price rows.
