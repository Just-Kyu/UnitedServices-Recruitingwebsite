/* Carrier portal.
 *
 * Walks the three steps in order: browse what is free, ask for the licence and
 * wait for the driver, then pay only once your own checks have come back.
 * Every tier boundary is re-checked in Postgres, so nothing here is load
 * bearing for security — it exists to make the order obvious and the costs
 * honest.
 */
(function () {
  'use strict';
  var A = window.USR, sb = A.sb;

  var EQUIPMENT = ['Dry Van', 'Reefer', 'Flatbed', 'Step Deck', 'Power Only',
                   'Tanker', 'Car Hauler'];
  var ROUTES    = ['OTR', 'Regional', 'Local', 'Dedicated'];

  var carrier = null;
  var prices  = {};
  var labels  = {};     // category -> its name

  function verified() { return carrier && carrier.status === 'verified'; }
  function money(c) { return '$' + (c / 100).toFixed(c % 100 ? 2 : 0); }

  /* ════════════════════ onboarding ════════════════════ */

  function showOnboard() {
    A.one('#onboard').hidden = false;
    A.one('#portal').hidden = true;
  }

  // Ask the Worker to fetch this carrier from FMCSA. Never rejects: if FMCSA is
  // down, a copy we already hold still works, so the lookup goes ahead anyway.
  // Resolves to 'ok', 'fmcsa' when FMCSA did not answer, or 'offline' when this
  // browser could not reach us at all -- the database may still answer it.
  function syncCensus(usdot) {
    return sb.auth.getSession().then(function (s) {
      var tok = s.data && s.data.session && s.data.session.access_token;
      return fetch('/api/usdot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
        body: JSON.stringify({ usdot: usdot })
      });
    }).then(function (r) { return r.ok ? 'ok' : 'fmcsa'; }, function () { return 'offline'; });
  }

  A.one('#f-usdot').addEventListener('submit', function (e) {
    e.preventDefault();
    var n = parseInt(String(A.one('#o-usdot').value).replace(/\D/g, ''), 10);
    var btn = A.one('#o-look');
    A.one('#o-found').innerHTML = '';
    if (!n) { A.say('#usdot-msg', 'Enter your USDOT number.', 'warn'); return; }

    A.busy(btn, true, 'Looking up');
    A.say('#usdot-msg', 'Asking FMCSA. This can take up to 30 seconds.');
    var got = 'ok', mail = null;
    syncCensus(n).then(function (g) {
      got = g;
      return A.rpc('lookup_usdot', { p_usdot: n });
    }).then(function (rows) {
      if (!rows || !rows[0] || !rows[0].has_email) return rows;
      // Without the whole address the masked one still says enough to go on.
      return A.rpc('usdot_email', { p_usdot: n }).then(function (m) { mail = m; return rows; },
                                                       function () { return rows; });
    }).then(function (rows) {
      A.busy(btn, false);
      A.say('#usdot-msg', '');
      var f = rows && rows[0];

      // Registering now would only strand them: the code needs our server too.
      if (!f && got === 'offline') { A.say('#usdot-msg', A.OFFLINE, 'warn'); return; }

      if (!f) {
        A.one('#o-found').innerHTML =
          '<div class="card" style="margin-top:14px">' +
          '<div class="note warn">' + (got === 'ok'
            ? '<b>FMCSA has no carrier with USDOT ' + A.esc(n) + '.</b> ' +
              'Check the number. If it is right and brand new, you can still register ' +
              'and verify by phone.'
            : '<b>We could not reach FMCSA just now.</b> Try again in a minute, or register ' +
              'now: we will ask FMCSA again for your company name and the address for your code.') +
          '</div>' +
          '<div class="btn-row"><button class="b" id="o-anyway">Register anyway</button></div></div>';
        A.one('#o-anyway').addEventListener('click', function () { register(n, this); });
        return;
      }

      if (f.already_registered) {
        A.say('#usdot-msg',
          'USDOT ' + n + ' is already registered. Tap Register to open a support ticket — ' +
          'we will contact you to sort out access.', 'warn');
      }

      var where = [f.city, f.state].filter(Boolean).join(', ');
      A.one('#o-found').innerHTML =
        '<div class="card" style="margin-top:14px">' +
          '<h2>' + A.esc(f.legal_name) + '</h2>' +
          (f.dba_name ? '<p class="lede">Doing business as ' + A.esc(f.dba_name) + '</p>' : '') +
          '<div class="dl">' +
            '<div><dt>USDOT</dt><dd>' + A.esc(f.usdot) + '</dd></div>' +
            (where ? '<div><dt>Address on file</dt><dd>' + A.esc(where) + '</dd></div>' : '') +
            (f.status ? '<div><dt>FMCSA status</dt><dd>' + A.esc(f.status) + '</dd></div>' : '') +
            '<div><dt>Verification email</dt><dd>' +
              (f.has_email ? A.esc(mail || f.masked_email) : 'none on file') + '</dd></div>' +
          '</div>' +
          (f.has_email
            ? '<p class="hint">This is the address FMCSA has on file for this USDOT, and we cannot ' +
              'change it. Registering sends nothing: you choose when we email the code to it.</p>'
            : '<div class="note warn"><b>No address on file.</b> Around a third of carriers ' +
              'have none. Register and we will verify you by phone instead, on the number ' +
              'SAFER lists.</div>') +
          '<div class="btn-row"><button class="b" id="o-reg">' +
            (f.already_registered ? 'Contact support' : 'This is us — register') + '</button></div>' +
        '</div>';
      A.one('#o-reg').addEventListener('click', function () { register(n, this); });
    }).catch(function (err) {
      A.busy(btn, false);
      A.say('#usdot-msg', A.clean(err), 'bad');
    });
  });

  function register(usdot, btn) {
    A.busy(btn, true, 'Registering');
    A.rpc('register_carrier', { p_usdot: usdot }).then(function (rows) {
      A.busy(btn, false);
      var c = rows && rows[0];

      // Taken. The function filed a ticket rather than raising, so the message
      // it promises actually exists.
      if (c && c.status === 'duplicate') {
        A.one('#o-found').innerHTML =
          '<div class="card" style="margin-top:14px"><div class="note bad">' +
          '<b>USDOT ' + A.esc(usdot) + ' is already registered.</b><br>' +
          'We have opened a support ticket with your email address and someone will ' +
          'contact you to sort out access. If another office at your company signed up ' +
          'first, they can add you directly.</div></div>';
        return;
      }
      return reload().then(function () {
        A.one('#o-found').innerHTML = '';
        return fill();
      });
    }).catch(function (err) {
      A.busy(btn, false);
      A.say('#usdot-msg', A.clean(err), 'bad');
    });
  }

  /* ════════════════════ verification banner ════════════════════ */

  function banner() {
    var host = A.one('#verify-banner');
    if (!carrier || verified()) { host.innerHTML = ''; return; }

    host.innerHTML =
      '<div class="card alert">' +
        '<div class="card-h"><div>' +
          '<h2>Confirm you are ' + A.esc(carrier.legal_name) + '</h2>' +
          '<p class="lede">You can browse and ask drivers for their CDL now. ' +
          'Buying credits and unlocking contact details needs verification first.</p>' +
        '</div><div class="spacer"></div><span class="tag warn">Not verified</span></div>' +

        '<div class="note">Drivers see that we could not confirm you, and some will decline ' +
          'on that basis alone. Verifying takes a minute.</div>' +
        '<p class="hint" id="v-where" role="status"></p>' +

        '<div class="btn-row">' +
          '<button class="b" id="v-send">Send code to the company</button>' +
          '<button class="b ghost" id="v-help">I cannot use that address</button>' +
        '</div>' +
        '<div id="v-msg"></div>' +
        '<form id="f-code" hidden>' +
          '<label class="field"><span>6-digit code</span>' +
            '<input id="v-code" inputmode="numeric" maxlength="6" placeholder="000000" autocomplete="one-time-code">' +
          '</label>' +
          '<div class="btn-row"><button class="b" id="v-check" type="submit">Verify</button></div>' +
        '</form>' +
        '<div id="v-help-form" hidden>' +
          '<div class="note">We will call the number FMCSA lists for USDOT ' +
            A.esc(carrier.usdot) + ' and confirm you are who you say. Tell us who to ask for.</div>' +
          '<div class="row c2">' +
            '<label class="field"><span>Your name</span><input id="h-name" placeholder="Sean"></label>' +
            '<label class="field"><span>Best number</span><input id="h-phone" type="tel" placeholder="(555) 555-0100"></label>' +
          '</div>' +
          '<label class="field"><span>Anything we should know</span>' +
            '<textarea id="h-msg" rows="2" placeholder="Previous owner set up the DOT email and we cannot access it."></textarea></label>' +
          '<div class="btn-row"><button class="b" id="h-send">Request a call</button></div>' +
        '</div>' +
      '</div>';

    A.one('#v-send').addEventListener('click', sendCode);
    A.one('#v-help').addEventListener('click', function () {
      var f = A.one('#v-help-form'); f.hidden = !f.hidden;
    });
    A.one('#f-code').addEventListener('submit', checkCode);
    A.one('#h-send').addEventListener('click', helpRequest);
    where();
  }

  // Says where the code will go before anyone asks for one. A company that was
  // registered while FMCSA was not answering has no record yet, so this asks
  // again; the database then fills in its name and address by itself.
  var asked = false;
  function where() {
    var dot = carrier.usdot, el = A.one('#v-where');
    function record() { return A.rpc('lookup_usdot', { p_usdot: dot }).then(function (r) { return r && r[0]; }); }

    record().then(function (f) {
      if (f || asked) return f;
      asked = true;
      el.textContent = 'Looking up your company at FMCSA. This can take up to 30 seconds.';
      return syncCensus(dot).then(function (got) {
        return record().then(function (f) {
          if (f) { reload(); return null; }   // draws this card again, complete
          el.textContent = got === 'offline' ? A.OFFLINE : got === 'ok'
            ? 'FMCSA has no company with USDOT ' + dot + ', so we verify you by phone.'
            : 'FMCSA is not answering right now. Try again in a few minutes, or ask us to call you.';
          if (got === 'ok') byPhone();
          return null;
        });
      });
    }).then(function (f) {
      if (!f) return;
      var to = carrier.contact_email || f.masked_email;
      el.textContent = f.has_email
        ? 'The code goes to ' + to + ', the address FMCSA has on file for this USDOT.'
        : 'FMCSA has no email address on file for this USDOT, so we verify you by phone.';
      // Name the inbox on the button itself: it is the company's, not theirs.
      if (f.has_email) A.one('#v-send').textContent = 'Send code to ' + to;
      else byPhone();
    }).catch(function () { el.textContent = ''; });
  }

  // No address to send a code to: the call is the only way, so open it.
  function byPhone() {
    A.one('#v-send').hidden = true;
    A.one('#v-help').hidden = true;
    A.one('#v-help-form').hidden = false;
  }

  // The code is minted and mailed server-side: issue_verification_code is
  // revoked from the browser, so this is the only route to it. The access
  // token goes with the request because the Worker asks the database which
  // carrier this session owns rather than trusting an id from the page.
  function sendCode() {
    var btn = this;
    A.busy(btn, true, 'Sending');
    A.say('#v-msg', '');
    sb.auth.getSession().then(function (s) {
      var tok = s.data && s.data.session && s.data.session.access_token;
      if (!tok) throw new Error('Your session expired — sign in again.');
      return fetch('/api/send-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
        body: '{}'
      });
    }).then(function (r) {
      return r.json().then(function (j) { return { ok: r.ok, j: j }; });
    }).then(function (res) {
      A.busy(btn, false);
      if (!res.ok) {
        if (res.j.call) byPhone();
        throw new Error(res.j.error || 'Could not send the code');
      }
      A.one('#f-code').hidden = false;
      A.say('#v-msg', 'Code sent to ' + (carrier.contact_email || res.j.masked || 'the address on file') +
                      '. It expires in 30 minutes.', 'ok');
      A.one('#v-code').focus();
    }).catch(function (err) {
      A.busy(btn, false);
      A.say('#v-msg', A.clean(err), 'bad');
    });
  }

  function checkCode(e) {
    e.preventDefault();
    var btn = A.one('#v-check');
    A.busy(btn, true);
    A.rpc('verify_carrier_code', { p_code: A.one('#v-code').value.trim() })
      .then(function (ok) {
        if (ok === false) throw new Error('That code is not right. After 5 wrong tries you will need a new one.');
        return reload().then(fill);   // names appear now
      })
      .catch(function (err) { A.busy(btn, false); A.say('#v-msg', A.clean(err), 'bad'); });
  }

  function helpRequest() {
    var btn = this;
    A.busy(btn, true);
    A.rpc('request_verify_help', {
      p_name:    A.one('#h-name').value.trim() || null,
      p_phone:   A.one('#h-phone').value.trim() || null,
      p_message: A.one('#h-msg').value.trim() || null
    }).then(function () {
      A.busy(btn, false);
      A.one('#v-help-form').hidden = true;
      A.say('#v-msg', 'Request received. Expect a call in 1–2 working days.', 'ok');
    }).catch(function (err) { A.busy(btn, false); A.say('#v-msg', A.clean(err), 'bad'); });
  }

  /* ════════════════════ find ════════════════════ */

  function supply() {
    return A.rpc('category_supply').then(function (rows) {
      prices = {};
      (rows || []).forEach(function (r) { prices[r.category] = r; labels[r.category] = r.label; });

      A.one('#supply').innerHTML = (rows || []).map(function (r) {
        var sap = r.category === 'sap';
        return '<div class="pack' + (sap && r.available > 0 ? ' star' : '') + '">' +
          '<div class="pc">' + A.esc(r.available) + '</div>' +
          '<div class="pp">' + A.esc(r.label || A.title(r.category)) + '</div>' +
          '<div class="pp" style="margin-top:6px;color:var(--fg-faint)">' +
            'from ' + A.esc(r.credits) + ' credits to reveal</div>' +
          (sap && r.available > 0 ? '<span class="ps tag ok">High demand</span>' : '') +
        '</div>';
      }).join('');

      var sel = '<option value="">Any</option>' + (rows || []).map(function (r) {
        return '<option value="' + A.esc(r.category) + '">' +
               A.esc(r.label || A.title(r.category)) + ' · from ' + r.credits + ' credits</option>';
      }).join('');
      A.one('#f-category').innerHTML = sel;
    });
  }

  function search() {
    var btn = A.one('#f-search');
    A.busy(btn, true, 'Searching');

    var q = sb.from('driver_search').select('*').order('last_active_at', { ascending: false }).limit(60);
    var cat = A.one('#f-category').value;
    var st  = A.one('#f-state').value.trim().toUpperCase();
    var exp = A.one('#f-exp').value;
    var eq  = A.one('#f-equipment').value;
    var rt  = A.one('#f-route').value;

    if (cat) q = q.contains('categories', [cat]);
    if (st)  q = q.eq('state', st);
    if (exp) q = q.gte('years_exp', Number(exp));
    if (eq)  q = q.contains('equipment', [eq]);
    if (rt)  q = q.contains('routes', [rt]);
    if (A.one('#f-sap').checked)  q = q.eq('sap_status', true);
    if (A.one('#f-free').checked) q = q.eq('in_contact', false);

    return q.then(function (r) {
      A.busy(btn, false);
      if (r.error) throw r.error;
      var rows = r.data || [];
      var host = A.one('#results');

      if (!rows.length) {
        host.innerHTML = '<div class="empty"><h3>Nothing matches that yet</h3>' +
          '<p>Try widening the filters. The board is new and fills as drivers join.</p></div>';
        return;
      }
      host.innerHTML = '<p class="hint" style="margin:0 0 12px">' + rows.length +
        (rows.length === 1 ? ' driver' : ' drivers') + ' match. ' + (verified() ? '' : 'First names appear ' +
        'once your company is confirmed. ') + 'Phone numbers and emails stay hidden until you ' +
        'have checked the driver and paid.</p>' + rows.map(dcard).join('');
      A.all('[data-ask]').forEach(function (b) { b.addEventListener('click', askCdl); });
    }).catch(function (err) {
      A.busy(btn, false);
      A.one('#results').innerHTML = '<div class="note bad">' + A.esc(A.clean(err)) + '</div>';
    });
  }

  function dcard(d) {
    var p = prices[d.category] || {};

    return '<div class="dcard">' + A.driverCard(d, labels) +
      '<div class="foot">' + (d.in_contact
        ? '<span class="tag warn">In contact with another carrier</span>'
        : '<p class="hint">Asking costs nothing. You need ' + A.esc(p.credits || '?') +
          ' credits on account to ask, and they are only spent later if you decide to call.</p>' +
          '<button class="b sm" data-ask="' + A.esc(d.id) + '">Request CDL · free</button>') +
      '</div>' +
    '</div>';
  }

  function askCdl() {
    var btn = this, id = btn.dataset.ask;
    A.busy(btn, true);
    A.rpc('request_cdl', { p_driver: id }).then(function () {
      btn.outerHTML = '<span class="tag ok">Requested — waiting on the driver</span>';
      return requests();
    }).catch(function (err) {
      A.busy(btn, false);
      var m = A.clean(err);
      if (/insufficient credits/i.test(m)) {
        m = m + '. Top up under Credits — nothing is charged until you unlock a driver.';
      }
      alert(m);
    });
  }

  /* ════════════════════ requests ════════════════════ */

  function requests() {
    return sb.from('cdl_requests').select('*').order('requested_at', { ascending: false })
      .then(function (r) {
        if (r.error) throw r.error;
        var rows = r.data || [];
        A.pip('requests', rows.filter(function (x) { return x.status === 'pending'; }).length);

        var host = A.one('#req-list');
        if (!rows.length) {
          host.innerHTML = '<div class="empty"><h3>No requests yet</h3>' +
            '<p>Find a driver whose experience and equipment fit, then ask for their CDL.</p></div>';
          return;
        }
        var ids = rows.map(function (x) { return x.driver_id; });
        return sb.from('driver_search').select('*').in('id', ids).then(function (d) {
          var by = {};
          (d.data || []).forEach(function (x) { by[x.id] = x; });
          host.innerHTML = rows.map(function (x) { return rcard(x, by[x.driver_id]); }).join('');
          A.all('[data-cdl]').forEach(function (b) { b.addEventListener('click', showCdl); });
          A.all('[data-unlock]').forEach(function (b) { b.addEventListener('click', unlock); });
        });
      });
  }

  function rcard(r, d) {
    var p = d ? (prices[d.category] || {}) : {};
    var name  = d ? [d.first_name, d.last_name].filter(Boolean).join(' ') : '';
    var about = d ? A.exp(d) + ' · ' + [d.city, d.state].filter(Boolean).join(', ') : '';

    var head = '<div class="card-h"><div><h3>' + A.esc(name || about || 'This driver is no longer listed') + '</h3>' +
      '<p class="lede" style="font-size:13px">' + (name ? A.esc(about) + ' · asked ' : 'Asked ') + A.esc(A.ago(r.requested_at)) + '</p></div>' +
      '<div class="spacer"></div>' + statusTag(r) + '</div>';

    var body = '';
    if (r.status === 'pending') {
      body = '<div class="note">Waiting on the driver. They see your legal name, USDOT and ' +
             'whether we could verify you, and they decide. Nothing is charged either way.</div>';
    } else if (r.status === 'approved' && (!r.expires_at || new Date(r.expires_at) > new Date())) {
      body =
        '<div class="note ok"><b>Approved.</b> Run your MVR and PSP with the details below. ' +
          'You have until ' + A.esc(A.date((r.expires_at || '').slice(0, 10))) + '.</div>' +
        '<div class="btn-row">' +
          '<button class="b ghost sm" data-cdl="' + A.esc(r.driver_id) + '">Show licence details</button>' +
          (d ? '<button class="b sm" data-unlock="' + A.esc(r.driver_id) + '">' +
               'Checks passed — unlock contact · ' + A.esc(p.credits || '?') + ' credits</button>' : '') +
        '</div>' +
        '<div id="cdl-' + A.esc(r.driver_id) + '"></div>' +
        (r.consent_text ? '<p class="hint">The driver agreed to: “' + A.esc(r.consent_text) + '”</p>' : '');
    } else if (r.status === 'declined') {
      body = '<div class="note">The driver declined. Asking again will not change that — ' +
             'and repeatedly asking the same driver is not something we allow.</div>';
    } else if (r.status === 'revoked') {
      body = '<div class="note warn">The driver withdrew permission. You can no longer read their licence.</div>';
    } else {
      body = '<div class="note">Expired after 30 days.</div>';
    }
    return '<div class="card">' + head + body + '</div>';
  }

  function statusTag(r) {
    var m = { pending: ['warn', 'Waiting on driver'], approved: ['ok', 'Approved'],
              declined: ['bad', 'Declined'], revoked: ['bad', 'Withdrawn'], expired: ['', 'Expired'] };
    var t = m[r.status] || ['', A.title(r.status)];
    return '<span class="tag ' + t[0] + '">' + A.esc(t[1]) + '</span>';
  }

  function showCdl() {
    var btn = this, id = btn.dataset.cdl;
    A.busy(btn, true);
    A.rpc('get_driver_cdl', { p_driver: id }).then(function (rows) {
      A.busy(btn, false);
      var c = rows && rows[0];
      if (!c) { alert('No licence details on file for this driver yet.'); return; }
      A.one('#cdl-' + id).innerHTML =
        '<div class="dl" style="margin-top:12px">' +
          '<div><dt>Name</dt><dd>' + A.esc([c.first_name, c.last_name].filter(Boolean).join(' ')) + '</dd></div>' +
          '<div><dt>CDL number</dt><dd>' + A.esc(c.cdl_number) + '</dd></div>' +
          '<div><dt>Date of birth</dt><dd>' + A.esc(A.date(c.dob)) + '</dd></div>' +
          '<div><dt>Issued</dt><dd>' + A.esc(A.date(c.issue_date)) + '</dd></div>' +
          '<div><dt>Expires</dt><dd>' + A.esc(A.date(c.expiry_date)) + '</dd></div>' +
          '<div><dt>State</dt><dd>' + A.esc(c.issue_state || '—') + '</dd></div>' +
        '</div>' +
        '<p class="hint">This is enough to run PSP and an MVR, and nothing more. You are ' +
        'the one pulling those reports, so the FCRA disclosure and written authorisation ' +
        'are yours to get — the driver consented to us passing these details to you, ' +
        'which is not the same thing.</p>';
    }).catch(function (err) { A.busy(btn, false); alert(A.clean(err)); });
  }

  /* ════════════════════ unlock + contacts ════════════════════ */

  function unlock() {
    var btn = this, id = btn.dataset.unlock;
    if (!verified()) { alert('Verify your company before unlocking contact details.'); return; }

    if (!confirm(
      'Unlock this driver\'s phone and email?\n\n' +
      'The credits are spent now and are not refunded if the driver turns you down.\n\n' +
      'We will ask whether you reached them. If you do not answer within 48 hours the ' +
      'driver goes back on the board and can take other offers — you keep their details ' +
      'either way.')) return;

    A.busy(btn, true);
    A.rpc('unlock_contact', { p_driver: id }).then(function () {
      return Promise.all([reload(), requests(), contacts()]);
    }).then(function () {
      A.all('.tab').filter(function (t) { return t.dataset.panel === 'contacts'; })[0].click();
    }).catch(function (err) {
      A.busy(btn, false);
      var m = A.clean(err);
      if (/insufficient credits/i.test(m)) m += '. Top up under Credits.';
      if (/already in contact/i.test(m)) m = 'Another carrier reached this driver first. Nothing was charged.';
      alert(m);
    });
  }

  function contacts() {
    return sb.from('contact_unlocks').select('*').order('unlocked_at', { ascending: false })
      .then(function (r) {
        if (r.error) throw r.error;
        var rows = r.data || [];
        var due = rows.filter(function (x) {
          return x.status === 'active' && !x.contact_confirmed_at;
        });
        A.pip('contacts', due.length);

        var host = A.one('#contact-list');
        if (!rows.length) {
          host.innerHTML = '<div class="empty"><h3>Nothing unlocked yet</h3>' +
            '<p>Unlocked drivers appear here with their phone number.</p></div>';
          return;
        }
        host.innerHTML = rows.map(ccard).join('');
        A.all('[data-reveal]').forEach(function (b) { b.addEventListener('click', reveal); });
        A.all('[data-confirm]').forEach(function (b) { b.addEventListener('click', confirmContact); });
        rows.forEach(function (x) { autoReveal(x.driver_id); refundBox(x); });
      });
  }

  function ccard(u) {
    var pending = u.status === 'active' && !u.contact_confirmed_at;
    var prompt = '';

    if (pending) {
      prompt =
        '<div class="note warn">' +
          '<b>Did you contact this driver?</b> ' + A.esc(A.until(u.prompt_due_at)) + ' to answer.<br>' +
          'Not contacting the driver within 48 hours may release their “in contact” flag, ' +
          'and the driver will then be able to apply for other jobs. You keep their ' +
          'details either way — this only decides whether other carriers may approach them.' +
        '</div>' +
        '<div class="btn-row">' +
          '<button class="b sm" data-confirm="' + A.esc(u.id) + '">Yes, I contacted them</button>' +
        '</div>';
    } else if (u.status === 'released') {
      prompt = '<div class="note">Released back to the board — you did not confirm in time. ' +
               'Their details below are still yours.</div>';
    } else if (u.contact_confirmed_at) {
      prompt = '<div class="note ok">Confirmed. Held for you until ' +
               A.esc(A.date((u.lock_expires_at || '').slice(0, 10))) + '.</div>';
    }

    return '<div class="card">' +
      '<div class="card-h"><div>' +
        '<h3 id="name-' + A.esc(u.driver_id) + '">Driver</h3>' +
        '<p class="lede" style="font-size:13px">Unlocked ' + A.esc(A.ago(u.unlocked_at)) +
          ' · ' + A.esc(u.credits_spent) + ' credits</p>' +
      '</div><div class="spacer"></div>' +
        (pending ? '<span class="tag warn">Answer needed</span>'
                 : u.status === 'released' ? '<span class="tag">Released</span>'
                 : '<span class="tag ok">Confirmed</span>') +
      '</div>' +
      '<div id="contact-' + A.esc(u.driver_id) + '"><span class="spin"></span></div>' +
      prompt +
      '<div id="refund-' + A.esc(u.id) + '"></div>' +
    '</div>';
  }

  // Whether this unlock can be claimed back is a server decision -- it depends
  // on the waiting period, on whether this carrier said they made contact, and
  // on their refund history. The page asks rather than guesses.
  function refundBox(u) {
    if (u.refunded_at) {
      A.one('#refund-' + u.id).innerHTML =
        '<div class="note ok">Refunded. You keep their details.</div>';
      return;
    }
    A.rpc('refund_eligibility', { p_unlock: u.id }).then(function (rows) {
      var e = rows && rows[0], host = A.one('#refund-' + u.id);
      if (!e || !host) return;

      if (!e.can_claim) {
        // Only worth saying while the clock is still running.
        if (e.reason && /can claim this back from|with support|Support reviewed/.test(e.reason)) {
          host.innerHTML = '<p class="hint">' + A.esc(e.reason) + '</p>';
        }
        return;
      }
      host.innerHTML =
        '<div class="note">' +
          '<b>Never heard back?</b> You can claim your ' + e.credits +
          ' credits back. You keep their details either way — we cannot un-share ' +
          'those — so this is about not paying for a dead end.' +
          (e.needs_review ? '<br><i class="hint">' + A.esc(e.reason) +
            ' Expect a response in 1-2 work days.</i>' : '') +
        '</div>' +
        '<div class="btn-row" style="gap:8px">' +
          '<input class="note-in" id="rwhy-' + u.id +
            '" placeholder="When did you call, and on what number?">' +
          '<button class="b sm ghost" data-refund="' + u.id + '">Claim ' + e.credits + ' back</button>' +
        '</div><div id="rmsg-' + u.id + '"></div>';

      host.querySelector('[data-refund]').addEventListener('click', function () {
        var btn = this;
        A.busy(btn, true);
        A.rpc('claim_no_contact_refund', {
          p_unlock: u.id,
          p_detail: (A.one('#rwhy-' + u.id) || {}).value || ''
        }).then(function (rows) {
          var r = rows && rows[0];
          A.say('#rmsg-' + u.id, r ? r.message : 'Done.', r && r.under_review ? 'warn' : 'ok');
          btn.remove();
          return Promise.all([reload(), contacts()]);
        }).catch(function (err) {
          A.busy(btn, false);
          A.say('#rmsg-' + u.id, A.clean(err), 'bad');
        });
      });
    }).catch(function () { /* eligibility is advisory; never break the card */ });
  }

  // Paid for already, so there is nothing to gate behind another click.
  function autoReveal(id) {
    A.rpc('get_driver_contact', { p_driver: id }).then(function (rows) {
      var c = rows && rows[0];
      var host = A.one('#contact-' + id);
      if (!host) return;
      if (!c) { host.innerHTML = '<div class="note">Details unavailable.</div>'; return; }
      var nm = A.one('#name-' + id);
      if (nm && c.full_name) nm.textContent = c.full_name;
      host.innerHTML =
        '<div class="dl">' +
          '<div><dt>Phone</dt><dd><a href="tel:' + A.esc(String(c.phone || '').replace(/[^\d+]/g, '')) +
            '">' + A.esc(c.phone || '—') + '</a></dd></div>' +
          '<div><dt>Email</dt><dd><a href="mailto:' + A.esc(c.email || '') + '">' +
            A.esc(c.email || '—') + '</a></dd></div>' +
          (c.city ? '<div><dt>Based in</dt><dd>' + A.esc([c.city, c.state].filter(Boolean).join(', ')) + '</dd></div>' : '') +
        '</div>' +
        '<p class="hint">Call first. Most drivers do not check this site daily, and the ' +
        'ones who answer the phone are the ones still looking.</p>';
    }).catch(function () {
      var host = A.one('#contact-' + id);
      if (host) host.innerHTML = '<div class="note">Details unavailable.</div>';
    });
  }

  function reveal() { autoReveal(this.dataset.reveal); }

  function confirmContact() {
    var btn = this;
    A.busy(btn, true);
    A.rpc('confirm_contact', { p_unlock: btn.dataset.confirm })
      .then(contacts)
      .catch(function (err) { A.busy(btn, false); alert(A.clean(err)); });
  }

  /* ════════════════════ credits ════════════════════ */

  function credits() {
    A.one('#bal-n').textContent = carrier ? carrier.credits : 0;

    return Promise.all([
      sb.from('credit_packs').select('*').eq('is_active', true).order('sort'),
      sb.from('credit_ledger').select('*').order('created_at', { ascending: false }).limit(25),
      sb.from('credit_ledger').select('id').eq('reason', 'pack_purchase').limit(1)
    ]).then(function (res) {
      var packs = res[0].data || [];
      var led   = res[1].data || [];
      var bought = (res[2].data || []).length > 0;

      A.one('#packs').innerHTML = packs.filter(function (p) {
        return !p.is_starter || !bought;     // the starter pack is once only
      }).map(function (p) {
        var face = p.credits * 100;
        var off  = Math.round((1 - p.price_cents / face) * 100);
        return '<button class="pack' + (p.is_starter ? ' star' : '') + '" data-pack="' + A.esc(p.id) + '">' +
          '<div class="pc">' + A.esc(p.credits) + '</div>' +
          '<div class="pp">credits for ' + A.esc(money(p.price_cents)) + '</div>' +
          (off > 0 ? '<span class="ps tag ' + (p.is_starter ? 'ok' : '') + '">' +
                     (p.is_starter ? 'First order · ' : '') + off + '% off</span>' : '') +
        '</button>';
      }).join('');

      A.all('[data-pack]').forEach(function (b) { b.addEventListener('click', buy); });

      A.one('#ledger').innerHTML = led.length
        ? '<div class="dl">' + led.map(function (l) {
            return '<div><dt>' + A.esc(A.ago(l.created_at)) + '</dt>' +
                   '<dd>' + (l.delta > 0 ? '+' : '') + A.esc(l.delta) + ' · ' +
                   A.esc(A.title(l.reason)) + ' · balance ' + A.esc(l.balance_after) + '</dd></div>';
          }).join('') + '</div>'
        : '<p class="hint">Nothing yet.</p>';
    });
  }

  function buy() {
    var btn = this, id = btn.dataset.pack;
    if (!verified()) {
      A.say('#pack-msg', 'Verify your company before buying credits.', 'warn');
      return;
    }
    A.busy(btn, true);
    A.say('#pack-msg', '');

    sb.auth.getSession().then(function (s) {
      var tok = s.data && s.data.session && s.data.session.access_token;
      if (!tok) throw new Error('Your session expired — sign in again.');
      // Only the pack id goes up. The server looks the price up and re-checks
      // eligibility; a price posted from here would be a price anyone could
      // choose.
      return fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
        body: JSON.stringify({ pack_id: id })
      });
    }).then(function (r) {
      return r.json().then(function (j) { return { ok: r.ok, j: j }; });
    }).then(function (res) {
      if (res.j.by_request) return ask(btn, id);
      if (!res.ok || !res.j.url) throw new Error(res.j.error || 'Could not start checkout');
      // Stripe usually tells our server before it sends the customer back, so on
      // return the balance has often already moved. Remember where it started.
      try { sessionStorage.setItem('usr-before', String(carrier.credits)); } catch (e) { /* private mode */ }
      location.href = res.j.url;      // off to Stripe
    }).catch(function (err) {
      A.busy(btn, false);
      A.say('#pack-msg', A.clean(err), 'bad');
    });
  }

  // No card payments yet: ask for the pack, and the operator sends payment
  // details. The credits are added when the money arrives.
  function ask(btn, id) {
    return A.rpc('request_credits', { p_pack: id }).then(function (r) {
      var o = r[0];
      A.busy(btn, false);
      A.say('#pack-msg', 'Request sent: ' + o.credits + ' credits for ' + money(o.price_cents) +
        '. We will email payment details to ' + o.email +
        '. Your credits are added here once the payment arrives.', 'ok');
    });
  }

  // Coming back from Stripe. The redirect is not proof of anything — the
  // webhook is what credits the account — so this waits for the balance to
  // move rather than claiming success.
  function settled() {
    var q = new URLSearchParams(location.search);
    if (!q.has('paid')) return;
    history.replaceState(null, '', location.pathname + '#credits');

    if (q.get('paid') !== '1') {
      A.say('#pack-msg', 'Checkout cancelled. Nothing was charged.', 'warn');
      return;
    }

    var before = carrier ? carrier.credits : 0;
    try {
      var kept = sessionStorage.getItem('usr-before');
      sessionStorage.removeItem('usr-before');
      if (kept !== null) before = Number(kept);
    } catch (e) { /* private mode: fall back to the balance we loaded with */ }
    A.say('#pack-msg', 'Payment received. Adding your credits…', 'ok');

    var tries = 0;
    (function poll() {
      tries++;
      reload().then(function () {
        if (carrier && carrier.credits > before) {
          A.say('#pack-msg', 'Added. Your balance is now ' + carrier.credits + ' credits.', 'ok');
        } else if (tries < 8) {
          setTimeout(poll, 1500);
        } else {
          A.say('#pack-msg',
            'Stripe took the payment but the credits have not landed yet. They usually ' +
            'arrive within a minute — reload this page shortly. If they still are not ' +
            'here, contact support and nothing will be lost.', 'warn');
        }
      });
    })();
  }

  /* ════════════════════ boot ════════════════════ */

  // Everything behind the tabs. Also needed right after registering, or a new
  // carrier sees an empty portal until they reload the page.
  function fill() {
    return Promise.all([supply().then(search), requests(), contacts()]);
  }

  function reload() {
    return sb.from('carriers').select('*').limit(1).then(function (r) {
      if (r.error) throw r.error;
      carrier = (r.data || [])[0] || null;

      if (!carrier) { showOnboard(); return null; }

      A.one('#onboard').hidden = true;
      A.one('#portal').hidden = false;
      A.bar(carrier.legal_name + (verified() ? '' : ' · unverified'));
      banner();
      return credits();
    });
  }

  A.guard('carrier').then(function (ok) {
    if (!ok) return;
    A.bar('Carrier');

    A.one('#f-equipment').innerHTML = '<option value="">Any</option>' +
      EQUIPMENT.map(function (v) { return '<option>' + A.esc(v) + '</option>'; }).join('');
    A.one('#f-route').innerHTML = '<option value="">Any</option>' +
      ROUTES.map(function (v) { return '<option>' + A.esc(v) + '</option>'; }).join('');

    A.one('#f-search').addEventListener('click', search);
    A.one('#f-clear').addEventListener('click', function () {
      ['#f-category', '#f-state', '#f-exp', '#f-equipment', '#f-route'].forEach(function (s) {
        A.one(s).value = '';
      });
      A.one('#f-sap').checked = false;
      A.one('#f-free').checked = true;
      search();
    });

    A.settings('carrier');
    A.tabs();

    return reload().then(function () {
      if (!carrier) return null;
      settled();
      return fill();
    });
  }).catch(function (err) {
    A.say('#usdot-msg', A.clean(err), 'bad');
  });
})();
