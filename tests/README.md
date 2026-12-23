# Browser tests

Two headless-Chromium checks. Neither touches the live Supabase project: the
portal test replaces `window.supabase` with a stub, so every screen renders
from fixed data.

```bash
cd public && python3 -m http.server 8912 &
node ../tests/page-check.js      # every page loads, guards redirect when signed out
node ../tests/portal-check.js    # the portals render and behave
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

`worker/verify.test.mjs` is separate and needs no server:

```bash
node worker/verify.test.mjs      # Stripe webhook signature verification
```

It checks a genuine signature passes and that a tampered body, a foreign
secret, a stale or future timestamp, a truncated digest and a malformed
header are all refused.
