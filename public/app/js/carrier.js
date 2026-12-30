/* Carrier portal.
 *
 * Walks the three steps in order: browse what is free, ask for the licence and
 * wait for the driver, then pay only once your own checks have come back. The
 * hiring board follows each driver through them.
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
  var stamped = false;  // just verified: the stamp should be seen to land

  var BENEFITS = ['Health insurance', '401(k)', 'Paid vacation', 'Sign-on bonus', 'Weekly pay',
                  'Paid orientation', 'Detention pay', 'No-touch freight', 'Pets allowed', 'Riders allowed'];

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

  var AGREE = '<label class="check box"><input type="checkbox" id="o-terms"><span>I agree to the ' +
    '<a href="../terms.html" target="_blank" rel="noopener">Terms of use</a>, and I am allowed to act for this company</span></label>';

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
              'Check the number. If it is right and brand new, you can still register, then send ' +
              'a request to our admin to verify you. Expect a response in 1-2 work days.'
            : '<b>We could not reach FMCSA just now.</b> Try again in a minute, or register ' +
              'now: we will ask FMCSA again for your company name and the address for your code.') +
          '</div>' + AGREE +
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
      var off = /^inactive$/i.test(f.status || '') && !f.already_registered;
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
          (off
            ? '<div class="note warn"><b>FMCSA lists this USDOT as inactive.</b> Only active companies can ' +
              'register. Update your record with FMCSA (form MCS-150), then look it up here again.</div>'
            : f.has_email
            ? '<p class="hint">This is the address FMCSA has on file for this USDOT, and we cannot ' +
              'change it. Registering sends nothing: you choose when we email the code to it.</p>' +
              '<p class="hint">No access to that inbox? Register, then send a request to our admin. Expect a response in 1-2 work days.</p>'
            : '<div class="note warn"><b>FMCSA has no email for this company,</b> so we cannot send a code. ' +
              'Register, then send a request to our admin to verify you. Expect a response in 1-2 work days.</div>') +
          (f.already_registered || off ? '' : AGREE) +
          (off ? '' : '<div class="btn-row"><button class="b" id="o-reg">' +
            (f.already_registered ? 'Contact support' : 'This is us — register') + '</button></div>') +
        '</div>';
      if (!off) A.one('#o-reg').addEventListener('click', function () { register(n, this); });
    }).catch(function (err) {
      A.busy(btn, false);
      A.say('#usdot-msg', A.clean(err), 'bad');
    });
  });

  function register(usdot, btn) {
    var box = A.one('#o-terms');
    if (box && !box.checked) { A.toast('Tick the box to agree to the Terms of use first.', true); box.focus(); return; }
    A.busy(btn, true, 'Registering');
    A.rpc('register_carrier', { p_usdot: usdot, p_terms: box ? A.TERMS : null }).then(function (rows) {
      A.busy(btn, false);
      var c = rows && rows[0];

      // Taken. The function filed a ticket rather than raising, so the message
      // it promises actually exists.
      if (c && c.status === 'duplicate') {
        A.one('#o-found').innerHTML =
          '<div class="card" style="margin-top:14px"><div class="note bad">' +
          '<b>USDOT ' + A.esc(usdot) + ' is already registered.</b><br>' +
          'We have opened a support ticket with your email address and someone will ' +
          'contact you to sort out access. Expect a response in 1-2 work days. If another office at your company signed up ' +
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

  // Registered before we asked, or the terms have changed since.
  function askTerms() {
    var host = A.one('#terms-ask');
    if (carrier.terms_version === A.TERMS) { host.innerHTML = ''; return; }
    if (host.innerHTML) return;
    host.innerHTML = '<div class="card alert"><h2>Agree to the Terms of use</h2>' +
      '<p class="lede">Needed before you ask drivers for their CDL or buy credits.</p>' + AGREE +
      '<div class="btn-row"><button class="b" id="t-go" type="button">I agree</button></div></div>';
    A.one('#t-go').addEventListener('click', function () {
      var btn = this;
      if (!A.one('#o-terms').checked) { A.toast('Tick the box first.', true); return; }
      A.busy(btn, true);
      A.rpc('accept_terms', { p_version: A.TERMS }).then(function () {
        carrier.terms_version = A.TERMS;
        askTerms();
        A.toast('Thank you. You are all set.');
      }).catch(function (err) { A.busy(btn, false); A.toast(A.clean(err), true); });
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
          'on that basis alone. With the emailed code it takes a minute.</div>' +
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
          '<div class="note"><b>Ask our admin to verify you.</b> We call the phone number FMCSA lists for USDOT ' +
            A.esc(carrier.usdot) + ', so tell us who to ask for. Expect a response in 1-2 work days.</div>' +
          '<div class="row c2">' +
            '<label class="field"><span>Your name</span><input id="h-name" placeholder="Sean"></label>' +
            '<label class="field"><span>Best number</span><input id="h-phone" type="tel" placeholder="(555) 555-0100"></label>' +
          '</div>' +
          '<label class="field"><span>Anything we should know</span>' +
            '<textarea id="h-msg" rows="2" placeholder="Previous owner set up the DOT email and we cannot access it."></textarea></label>' +
          '<div class="btn-row"><button class="b" id="h-send">Send request</button></div>' +
        '</div>' +
        '<div class="note" id="v-asked" role="status" hidden></div>' +
      '</div>';

    A.one('#v-send').addEventListener('click', sendCode);
    A.one('#v-help').addEventListener('click', function () {
      var f = A.one('#v-help-form'); f.hidden = !f.hidden;
    });
    A.one('#f-code').addEventListener('submit', checkCode);
    A.one('#h-send').addEventListener('click', helpRequest);
    where();
    state(true);
  }

  // Where this company stands: a code waiting, a code that came back, or a
  // request already with the admin. Kept in the database, so it is still true
  // after they close the page to look for the code.
  var ver = {};
  function state(first) {
    return A.rpc('my_verification').then(function (r) {
      ver = (r && r[0]) || {};
      if (!A.one('#v-asked') || verified()) return;
      if (ver.asked_at) {
        A.one('#v-asked').innerHTML = '<b>Your request is with our admin.</b> Sent ' + A.ago(ver.asked_at) + '. Expect a response in 1-2 work days.';
        A.one('#v-asked').hidden = false;
        A.one('#v-help').hidden = A.one('#v-help-form').hidden = true;
      }
      if (ver.bounced) {
        A.one('#f-code').hidden = true;
        A.one('#v-where').hidden = true;
        A.say('#v-msg', 'The code could not be delivered. ' + (carrier.contact_email || 'That address') +
                        ' does not accept email any more.' + (ver.asked_at ? '' : ' Send a request to our admin instead.'), 'warn');
        byPhone();
      } else if (first && ver.code_waiting) {
        A.one('#f-code').hidden = false;
        A.say('#v-msg', 'We already sent a code. Enter it here, or send a new one.', 'ok');
      }
    }).catch(function () { /* the buttons still work without it */ });
  }
  // An address that does not exist answers within a minute or so.
  function follow(times) {
    if (!times) return;
    setTimeout(function () {
      if (verified() || !A.one('#v-asked')) return;
      state().then(function () { if (!ver.bounced) follow(times - 1); });
    }, 5000);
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
            ? 'FMCSA has no company with USDOT ' + dot + ', so our admin has to verify you.'
            : 'FMCSA is not answering right now. Try again in a few minutes, or send a request to our admin.';
          if (got === 'ok') byPhone();
          return null;
        });
      });
    }).then(function (f) {
      if (!f) return;
      var to = carrier.contact_email || f.masked_email;
      el.textContent = f.has_email
        ? 'The code goes to ' + to + ', the address FMCSA has on file for this USDOT.'
        : 'FMCSA has no email address on file for this USDOT, so our admin has to verify you.';
      // Name the inbox on the button itself: it is the company's, not theirs.
      if (f.has_email) A.one('#v-send').textContent = 'Send code to ' + to;
      else byPhone();
    }).catch(function () { el.textContent = ''; });
  }

  // No address that works: asking the admin is the only way, so open that.
  function byPhone() {
    A.one('#v-send').hidden = true;
    A.one('#v-help').hidden = true;
    A.one('#v-help-form').hidden = !!ver.asked_at;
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
      follow(12);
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
        stamped = true;
        A.toast('Your company is verified.');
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
      A.nudge();
      A.say('#v-msg', '');
      A.toast('Request sent. Expect a response in 1-2 work days.');
      return state();
    }).catch(function (err) { A.busy(btn, false); A.say('#v-msg', A.clean(err), 'bad'); });
  }

  /* ════════════════════ start ════════════════════ */

  var deals = [], offers = [], interest = [], people = {}, chats = [], about = null, onBoard = 0;

  // The one thing worth doing next, most urgent first.
  function next() {
    function deal(f) { return deals.filter(f)[0]; }
    var u = deal(unanswered), a = deal(function (x) { return stage(x) === 'approved'; });
    var c = chats.filter(function (x) { return x.unread; })[0];
    var i = interest.filter(function (x) { return !dealOf(x.driver_id); })[0];
    return u ? { icon: 'bell', title: 'Did you reach ' + called(u) + '?', text: 'Answer in time, or they go back on the board for other companies.', label: 'Answer', go: 'hiring' }
      : a ? { icon: 'requests', title: called(a) + ' said yes', text: 'Run your MVR and PSP with their CDL details, then unlock the phone number.', label: 'Open', go: 'hiring' }
      : c ? { icon: 'chat', title: c.name + ' wrote to you', text: c.last, label: 'Read it', go: 'chat' }
      : i ? { icon: 'offers', title: 'A driver is interested in your offer', text: 'See how well they fit, then ask for their CDL.', label: 'See who', go: 'offers' }
      : !about ? { icon: 'company', title: 'Tell drivers who you are', text: 'Your pay, trucks and home time. Drivers read this before they say yes.', label: 'Fill it in', go: 'company' }
      : !offers.length ? { icon: 'offers', title: 'Post your first offer', text: 'Drivers see how well they fit it, and every driver gets a score out of ten for you.', label: 'New offer', go: 'offers' }
      : { icon: 'find', title: 'Find your next driver', text: onBoard + (onBoard === 1 ? ' driver is' : ' drivers are') + ' on the board now. Asking for a CDL is free.', label: 'Find drivers', go: 'find' };
  }

  function start() {
    if (!carrier) return;
    A.one('#st-hello').textContent = A.hello();
    A.one('#st-sub').textContent = verified() ? 'Here is where your hiring stands today.' : 'Look around freely. Confirm your company to buy credits and call drivers.';
    var door = A.one('#st-door'), key = carrier.id + carrier.status;
    if (door.dataset.key !== key) {
      door.dataset.key = key;
      door.innerHTML = A.door(Object.assign({}, carrier, { verified: verified() }), stamped);
      stamped = false;
    }
    var steps = [['your company is registered', true], ['confirm your company', verified()], ['fill in your profile', !!about],
                 ['post an offer', offers.length > 0], ['ask for a CDL', deals.length > 0], ['reach a driver', deals.some(function (x) { return x.u; })]];
    var left = steps.filter(function (s) { return !s[1]; });
    A.one('#st-setup').textContent = left.length ? 'Next on the road: ' + left[0][0] : 'You are up and running';
    A.one('#st-left').textContent = left.length ? (steps.length - left.length) + ' of ' + steps.length : '';
    A.road(A.one('#st-road'), Math.round((steps.length - left.length) / steps.length * 100), (about && about.equipment[0]) || (offers[0] || {}).equipment || 'Dry Van');

    A.one('#st-next').innerHTML = A.next(next());
    A.count(A.one('#n-drivers'), onBoard);
    A.count(A.one('#n-answer'), deals.filter(function (x) { return unanswered(x) || stage(x) === 'approved'; }).length);
    A.count(A.one('#n-interest'), interest.length);
    A.count(A.one('#n-chat'), chats.reduce(function (n, c) { return n + c.unread; }, 0));

    var n = [];
    deals.forEach(function (x) {
      if (x.u) n.push({ at: x.u.hired_at || x.u.unlocked_at, icon: 'phone', text: x.u.hired_at ? 'You hired ' + called(x) : 'You unlocked ' + called(x), go: 'hiring' });
      if (x.r && x.r.decided_at) n.push({ at: x.r.decided_at, icon: 'requests', text: called(x) + (x.r.status === 'declined' ? ' declined your request' : ' approved your request'), go: 'hiring' });
    });
    interest.forEach(function (i) { n.push({ at: i.created_at, icon: 'offers', text: 'Interest in “' + (offerOf(i.offer_id) || {}).title + '”', go: 'offers' }); });
    chats.forEach(function (c) { if (c.last && !c.mine) n.push({ at: c.at, icon: 'chat', text: c.name + ': ' + c.last, go: 'chat' }); });
    A.one('#st-news').innerHTML = A.news(n);
  }

  /* ════════════════════ find ════════════════════ */

  var found = [], fits = null, looked = {};

  function supply() {
    return Promise.all([A.rpc('category_supply'), A.rpc('drivers_by_state').catch(function () { return {}; })]).then(function (res) {
      var rows = res[0] || [], states = Array.isArray(res[1]) ? {} : res[1] || {}, f = A.one('#f-category'), was = f.value;
      prices = {};
      rows.forEach(function (r) { prices[r.category] = r; labels[r.category] = r.label; });
      onBoard = Object.keys(states).reduce(function (n, k) { return n + states[k]; }, 0);

      A.one('#map').innerHTML = A.art.map(states);
      A.one('#map-say').textContent = onBoard ? 'Tap a state to see its drivers.' : 'States light up as drivers join.';
      A.one('#supply').innerHTML = rows.map(function (r) {
        var hot = r.category === 'sap' && r.available > 0;
        return '<button type="button" class="pack' + (hot ? ' star' : '') + '" data-cat="' + A.esc(r.category) + '" aria-pressed="false">' +
          '<span class="pc">' + A.esc(r.available) + '</span>' +
          '<span class="pp">' + A.esc(r.label || A.title(r.category)) + '</span>' +
          '<span class="pp" style="color:var(--fg-faint)">from ' + A.esc(r.credits) + ' credits</span>' +
          (hot ? '<span class="ps tag ok">High demand</span>' : '') + '</button>';
      }).join('');
      f.innerHTML = '<option value="">Any</option>' + rows.map(function (r) {
        return '<option value="' + A.esc(r.category) + '">' + A.esc(r.label || A.title(r.category)) + ' · from ' + r.credits + ' credits</option>';
      }).join('');
      f.value = was;
      chips('#c-categories', rows.map(function (r) { return r.category; }), labels);
      drawCompany();
    });
  }

  function filters() {
    return { category: A.one('#f-category').value, state: A.one('#f-state').value.trim().toUpperCase(), exp: A.one('#f-exp').value,
             equipment: A.one('#f-equipment').value, route: A.one('#f-route').value, sap: A.one('#f-sap').checked ? '1' : '' };
  }

  function search() {
    var btn = A.one('#f-search'), f = filters(), ready = A.one('#f-ready').value;
    A.busy(btn, true, 'Searching');

    var q = sb.from('driver_search').select('*').order('last_active_at', { ascending: false }).limit(60);
    if (f.category)  q = q.contains('categories', [f.category]);
    if (f.state)     q = q.eq('state', f.state);
    if (f.exp)       q = q.gte('years_exp', Number(f.exp));
    if (f.equipment) q = q.contains('equipment', [f.equipment]);
    if (f.route)     q = q.contains('routes', [f.route]);
    if (f.sap)       q = q.eq('sap_status', true);
    if (ready)       q = q.lte('ready_on', new Date(Date.now() + ready * 864e5).toISOString().slice(0, 10));
    if (A.one('#f-free').checked) q = q.eq('in_contact', false);

    A.all('#map .has').forEach(function (g) { var on = g.dataset.st === f.state; g.classList.toggle('on', on); g.setAttribute('aria-pressed', on); });
    A.all('#supply [data-cat]').forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.cat === f.category); });

    var offer = A.one('#f-offer').value;
    return Promise.all([q, offer ? A.rpc('fit_for_offer', { p_offer: offer }) : null]).then(function (res) {
      A.busy(btn, false);
      if (res[0].error) throw res[0].error;
      found = res[0].data || [];
      fits = res[1];
      show();
    }).catch(function (err) {
      A.busy(btn, false);
      A.one('#results').innerHTML = '<div class="note bad">' + A.esc(A.clean(err)) + '</div>';
    });
  }

  function show() {
    var host = A.one('#results');
    if (!found.length) {
      host.innerHTML = A.empty('road', 'Nothing matches that yet', 'Try fewer filters, or press “Save and alert me” and we will tell you when a driver like this joins.');
      return;
    }
    var rows = found.slice();
    if (fits) rows.sort(function (a, b) { return ((fits[b.id] || {}).score || 0) - ((fits[a.id] || {}).score || 0); });
    host.innerHTML = '<p class="hint" style="margin:0 0 14px">' + rows.length +
      (rows.length === 1 ? ' driver matches. ' : ' drivers match. ') + (verified() ? '' : 'First names appear once your company is confirmed. ') +
      'Phone numbers and emails stay hidden until you have checked the driver and paid.</p>' +
      '<div class="deck">' + rows.map(dcard).join('') + '</div>';
  }

  function dcard(d) {
    var p = prices[d.category] || {}, x = dealOf(d.id), at = x && stage(x);
    return '<div class="dcard" data-driver="' + A.esc(d.id) + '">' + A.driverCard(d, labels, fits && fits[d.id]) +
      '<div class="foot">' +
        (at && at !== 'closed'
          ? '<span class="tag ok">' + (at === 'asked' ? 'Requested, waiting on the driver' : COLS[at][0]) + '</span><button class="b sm ghost" type="button" data-deal="' + A.esc(d.id) + '">Open</button>'
        : d.in_contact ? '<span class="tag warn">In contact with another carrier</span>'
        : '<p class="hint">Asking is free. You need ' + A.esc(p.credits || '?') + ' credits on account, spent only if you decide to call.</p>' +
          '<button class="b sm" type="button" data-ask="' + A.esc(d.id) + '">Request CDL · free</button>') +
      '</div></div>';
  }

  // The driver is told how many companies looked, never which.
  function look(id) {
    if (looked[id]) return;
    looked[id] = true;
    A.rpc('note_view', { p_driver: id }).catch(function () {});
  }

  function askCdl(btn) {
    var id = btn.dataset.ask, offer = btn.dataset.offer || A.one('#f-offer').value;
    look(id);
    A.busy(btn, true);
    return A.rpc('request_cdl', offer ? { p_driver: id, p_offer: offer } : { p_driver: id }).then(function () {
      A.toast('Asked. We will tell you when the driver answers.');
      A.nudge();
      return board();
    }).then(function () { show(); drawOffers(); }).catch(function (err) {
      A.busy(btn, false);
      var m = A.clean(err);
      if (/insufficient credits/i.test(m)) m += '. Top up under Credits. Nothing is charged until you unlock a driver.';
      A.toast(m, true);
    });
  }

  /* saved searches */

  function nameIt(f) {
    var bits = [f.category && labels[f.category], f.sap && f.category !== 'sap' && 'SAP', f.equipment, f.route,
                f.exp && f.exp + '+ years', f.state && 'in ' + ((A.art.STATES[f.state] || [f.state])[0])].filter(Boolean);
    return bits.join(', ') || 'Any driver';
  }
  function saved() {
    return sb.from('saved_searches').select('*').order('created_at').then(function (r) {
      var rows = r.data || [], host = A.one('#saved');
      host.innerHTML = rows.length ? 'Alerts on:' + rows.map(function (s) {
        return '<span><button type="button" data-use="' + A.esc(s.id) + '">' + A.esc(s.name) + '</button>' +
          '<button type="button" data-drop="' + A.esc(s.id) + '" aria-label="Remove ' + A.esc(s.name) + '">' + A.art.icon('close') + '</button></span>'; }).join('') : '';
      host.onclick = function (e) {
        var use = e.target.closest('[data-use]'), drop = e.target.closest('[data-drop]');
        if (use) {
          var f = rows.filter(function (s) { return s.id === use.dataset.use; })[0].filters;
          ['category', 'state', 'exp', 'equipment', 'route'].forEach(function (k) { A.one('#f-' + k).value = f[k] || ''; });
          A.one('#f-sap').checked = !!f.sap;
          search();
        }
        if (drop) A.rpc('drop_search', { p_id: drop.dataset.drop }).then(saved).catch(function (x) { A.toast(A.clean(x), true); });
      };
    });
  }
  function saveSearch() {
    var btn = this, f = filters();
    A.busy(btn, true);
    A.rpc('save_search', { p_name: nameIt(f), p_filters: f }).then(function () {
      A.toast('Saved. We will tell you when a new driver matches, once a day at most.');
      return saved();
    }).catch(function (e) { A.toast(A.clean(e), true); }).then(function () { A.busy(btn, false); });
  }

  /* ════════════════════ hiring board ════════════════════ */

  var COLS = {
    asked:    ['Requested', 'The driver decides. Free.'],
    approved: ['CDL approved', 'Run your MVR and PSP, then unlock.'],
    talking:  ['Unlocked', 'Call them, and tell us how it went.'],
    hired:    ['Hired', 'Welcome aboard.']
  };

  function dealOf(id) { return deals.filter(function (x) { return x.id === id; })[0]; }
  function offerOf(id) { return offers.filter(function (o) { return o.id === id; })[0]; }
  function over(r) { return r.expires_at && new Date(r.expires_at) < new Date(); }
  function stage(x) {
    if (x.u) return x.u.outcome === 'hired' ? 'hired' : x.u.outcome === 'passed' ? 'closed' : 'talking';
    if (over(x.r)) return 'closed';
    return x.r.status === 'pending' ? 'asked' : x.r.status === 'approved' ? 'approved' : 'closed';
  }
  function unanswered(x) { return !!x.u && !x.u.outcome && x.u.status === 'active' && !x.u.contact_confirmed_at; }
  function called(x) {
    var d = people[x.id];
    return x.name || (d ? [d.first_name, d.last_name].filter(Boolean).join(' ') || 'Driver in ' + (d.city || d.state) : 'A driver');
  }
  function line(d) { return d ? A.exp(d) + ' · ' + [d.city, d.state].filter(Boolean).join(', ') : 'No longer listed'; }

  // Fetch the cards of drivers we do not have yet.
  function meet(ids) {
    var want = ids.filter(function (id, i) { return !people[id] && ids.indexOf(id) === i; });
    if (!want.length) return Promise.resolve();
    return sb.from('driver_search').select('*').in('id', want).then(function (r) { (r.data || []).forEach(function (d) { people[d.id] = d; }); });
  }

  function board() {
    return Promise.all([
      sb.from('cdl_requests').select('*').order('requested_at', { ascending: false }),
      sb.from('contact_unlocks').select('*').order('unlocked_at', { ascending: false }),
      A.chat.load().catch(function () { return []; })
    ]).then(function (res) {
      if (res[0].error) throw res[0].error;
      if (res[1].error) throw res[1].error;
      var by = {};
      function at(id) { return by[id] || (by[id] = { id: id, r: null, u: null, name: '' }); }
      (res[0].data || []).forEach(function (r) { var x = at(r.driver_id); x.r = x.r || r; });
      (res[1].data || []).forEach(function (u) { var x = at(u.driver_id); x.u = x.u || u; });
      res[2].forEach(function (c) { if (by[c.driver_id]) by[c.driver_id].name = c.name; });
      deals = Object.keys(by).map(function (k) { return by[k]; });
      return meet(Object.keys(by));
    }).then(drawBoard);
  }

  function drawBoard() {
    A.pip('hiring', deals.filter(function (x) { return unanswered(x) || stage(x) === 'approved'; }).length);
    var host = A.one('#board');
    if (!deals.length) {
      host.innerHTML = A.empty('ask', 'Your hiring board starts here', 'Ask a driver for their CDL and follow them from here: requested, approved, unlocked, hired.', 'Find drivers', 'find');
      return start();
    }
    var old = deals.filter(function (x) { return stage(x) === 'closed'; });
    host.innerHTML = '<div class="board">' + Object.keys(COLS).map(function (k) {
      var l = deals.filter(function (x) { return stage(x) === k; });
      var hot = k === 'approved' ? l.length : k === 'talking' ? l.filter(unanswered).length : 0;
      return '<section class="col' + (hot ? ' busy' : '') + '" data-col="' + k + '"><h3>' + COLS[k][0] + '<span>' + l.length + '</span></h3><p>' + COLS[k][1] + '</p>' + l.map(bcard).join('') + '</section>';
    }).join('') + '</div>' +
      (old.length ? '<details class="card closed"><summary>Closed (' + old.length + ')</summary><div class="deck">' + old.map(bcard).join('') + '</div></details>' : '');
    start();
    if (A.sheetOn() && dealOf(A.sheetOn())) detail(A.sheetOn());
  }

  function bcard(x) {
    var k = stage(x), t = k === 'talking' ? talkTag(x.u) : k === 'closed' ? closedTag(x) : null;
    var o = x.r && offerOf(x.r.offer_id);
    return '<button type="button" class="bcard" data-deal="' + A.esc(x.id) + '"><b>' + A.esc(called(x)) + '</b>' +
      '<small>' + A.esc(line(people[x.id])) + '</small>' + (unanswered(x) ? hold(x.u, 'sm') : '') +
      (k === 'asked' ? '<small>Asked ' + A.esc(A.ago(x.r.requested_at)) + '</small>' : k === 'hired' ? '<small>' + A.esc(A.ago(x.u.hired_at)) + '</small>' : '') +
      (o ? '<small>For “' + A.esc(o.title) + '”</small>' : '') + (t ? '<span class="tag ' + t[0] + '">' + A.esc(t[1]) + '</span>' : '') + '</button>';
  }
  function hold(u, size) {
    var ms = new Date(u.prompt_due_at) - Date.now(), h = Math.max(0, Math.ceil(ms / 36e5));
    return A.ring(ms / (48 * 36e5), h + 'h', 'hold ' + (size || ''));
  }
  function talkTag(u) { return unanswered({ u: u }) ? ['warn', 'Answer needed'] : u.status === 'released' ? ['', 'Released'] : ['ok', 'Confirmed']; }
  function closedTag(x) {
    if (x.u) return ['', 'Not a fit'];
    if (x.r.status === 'declined') return ['', 'Declined'];
    return x.r.status === 'revoked' ? ['', 'Withdrawn'] : ['', 'Expired'];
  }

  /* one driver, in the side sheet */

  function detail(id, roll) {
    var x = dealOf(id), d = people[id];
    if (!x) return;
    look(id);
    var k = stage(x), p = d ? prices[d.category] || {} : {}, r = x.r, body = '';

    if (k === 'asked') {
      body = '<div class="note"><b>Waiting on the driver.</b> They see your legal name, USDOT and whether we could verify you, ' +
             'and they decide. Nothing is charged either way.</div>';
    } else if (k === 'approved') {
      body = '<div class="note ok"><b>Approved.</b> Run your MVR and PSP with the details below. ' +
               'You have until ' + A.esc(A.date((r.expires_at || '').slice(0, 10))) + '.</div>' +
             '<div class="btn-row"><button class="b ghost" type="button" data-cdl="' + A.esc(id) + '">Show licence details</button></div>' +
             '<div id="cdl-' + A.esc(id) + '"></div>' +
             (r.consent_text ? '<p class="hint">The driver agreed to: “' + A.esc(r.consent_text) + '”</p>' : '') +
             (d ? '<div class="btn-row"><button class="b full" type="button" data-unlock="' + A.esc(id) + '">' +
                  'Checks passed: unlock contact · ' + A.esc(p.credits || '?') + ' credits</button></div>' : '');
    } else if (x.u) {
      body = '<div id="contact-' + A.esc(id) + '"><span class="spin"></span></div>' + talk(x) + '<div id="refund-' + A.esc(x.u.id) + '"></div>';
    } else if (r.status === 'declined') {
      body = '<div class="note">The driver declined. Asking again will not change that, ' +
             'and repeatedly asking the same driver is not something we allow.</div>';
    } else if (r.status === 'revoked') {
      body = '<div class="note warn">The driver withdrew permission. You can no longer read their licence.</div>';
    } else {
      body = '<div class="note">Expired after 30 days.</div>';
    }
    var b = A.sheet(called(x), body + (d ? '<div class="dcard" style="margin-top:22px">' + A.driverCard(d, labels) + '</div>' : ''));
    A.sheetOn(id);
    if (x.u) { reveal(x, roll); refundBox(x.u); }
    return b;
  }

  function talk(x) {
    var u = x.u, out = '';
    if (unanswered(x)) {
      out = '<div class="note warn" style="display:flex;gap:14px;align-items:flex-start">' + hold(u) + '<div><b>Did you contact this driver?</b> ' + A.esc(A.until(u.prompt_due_at)) + ' to answer.<br>' +
          'Not contacting the driver within 48 hours may release their “in contact” flag, ' +
          'and the driver will then be able to apply for other jobs. You keep their ' +
          'details either way — this only decides whether other carriers may approach them.</div></div>' +
        '<div class="btn-row"><button class="b" type="button" data-confirm="' + A.esc(u.id) + '">Yes, I contacted them</button></div>';
    } else if (u.outcome === 'hired') {
      out = '<div class="note ok"><b>Hired.</b> We told the driver, so they can take their profile off the board.</div>';
    } else if (u.outcome === 'passed') {
      out = '<div class="note">Not a fit. The driver is back on the board. Their details stay yours.</div>';
    } else if (u.status === 'released') {
      out = '<div class="note">Released back to the board — you did not confirm in time. Their details stay yours.</div>';
    } else if (u.contact_confirmed_at) {
      out = '<div class="note ok">Confirmed. Held for you until ' + A.esc(A.date((u.lock_expires_at || '').slice(0, 10))) + '.</div>';
    }
    return out + '<h3>How did it go?</h3><div class="btn-row" style="margin-top:10px">' +
      (u.outcome === 'hired' ? '' : '<button class="b go" type="button" data-out="hired">We hired them</button>') +
      (u.outcome === 'passed' ? '' : '<button class="b ghost" type="button" data-out="passed">' + (u.outcome === 'hired' ? 'It did not work out' : 'Not a fit') + '</button>') + '</div>';
  }

  function showCdl(btn) {
    var id = btn.dataset.cdl;
    A.busy(btn, true);
    A.rpc('get_driver_cdl', { p_driver: id }).then(function (rows) {
      A.busy(btn, false);
      var c = rows && rows[0];
      if (!c) { A.toast('No licence details on file for this driver yet.', true); return; }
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
    }).catch(function (err) { A.busy(btn, false); A.toast(A.clean(err), true); });
  }

  function unlock(btn) {
    var id = btn.dataset.unlock, p = prices[(people[id] || {}).category] || {};
    if (!verified()) { A.toast('Verify your company before unlocking contact details.', true); return; }
    A.ask({ title: 'Unlock phone and email?', yes: 'Unlock · ' + (p.credits || '?') + ' credits', text: [
      'The credits are spent now and are not refunded if the driver turns you down.',
      'We will ask whether you reached them. If you do not answer within 48 hours the driver goes back on the board and can take other offers. You keep their details either way.'] })
    .then(function (yes) {
      if (!yes) return null;
      A.busy(btn, true);
      return A.rpc('unlock_contact', { p_driver: id }).then(function () {
        A.nudge();
        return Promise.all([reload(), board()]);
      }).then(function () { detail(id, true); });
    }).catch(function (err) {
      A.busy(btn, false);
      var m = A.clean(err);
      if (/insufficient credits/i.test(m)) m += '. Top up under Credits.';
      if (/already in contact/i.test(m)) m = 'Another carrier reached this driver first. Nothing was charged.';
      A.toast(m, true);
    });
  }

  // Whether this unlock can be claimed back is a server decision -- it depends
  // on the waiting period, on whether this carrier said they made contact, and
  // on their refund history. The page asks rather than guesses.
  function refundBox(u) {
    if (u.refunded_at) {
      A.one('#refund-' + u.id).innerHTML = '<div class="note ok">Refunded. You keep their details.</div>';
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
        '</div>';
      host.querySelector('[data-refund]').addEventListener('click', function () {
        var btn = this;
        A.busy(btn, true);
        A.rpc('claim_no_contact_refund', { p_unlock: u.id, p_detail: (A.one('#rwhy-' + u.id) || {}).value || '' }).then(function (rows) {
          A.toast(rows && rows[0] ? rows[0].message : 'Done.');
          return Promise.all([reload(), board()]);
        }).catch(function (err) { A.busy(btn, false); A.toast(A.clean(err), true); });
      });
    }).catch(function () { /* eligibility is advisory; never break the card */ });
  }

  // Paid for already, so there is nothing to gate behind another click.
  function reveal(x, roll) {
    A.rpc('get_driver_contact', { p_driver: x.id }).then(function (rows) {
      var c = rows && rows[0], host = A.one('#contact-' + x.id);
      if (!host) return;
      if (!c) { host.innerHTML = '<div class="note">Details unavailable.</div>'; return; }
      if (!c.full_name && !c.phone && !c.email) { host.innerHTML = '<div class="note"><b>This driver deleted their account.</b> Their details are no longer here.</div>'; return; }
      if (c.full_name) A.one('#sheet-h').textContent = c.full_name;
      var tel = String(c.phone || '').replace(/[^\d+]/g, '');
      host.innerHTML =
        '<div class="dl" style="margin-top:0">' +
          '<div><dt>Phone</dt><dd><a id="tel" href="tel:' + A.esc(tel) + '">' + A.esc(c.phone || '—') + '</a></dd></div>' +
          '<div><dt>Email</dt><dd><a href="mailto:' + A.esc(c.email || '') + '">' + A.esc(c.email || '—') + '</a></dd></div>' +
          (c.city ? '<div><dt>Based in</dt><dd>' + A.esc([c.city, c.state].filter(Boolean).join(', ')) + '</dd></div>' : '') +
        '</div>' +
        '<div class="btn-row"><a class="b" href="tel:' + A.esc(tel) + '" style="color:var(--page);text-decoration:none">Call</a>' +
          '<button class="b ghost" type="button" data-chat="' + A.esc(x.u.id) + '">Write in chat</button></div>' +
        '<p class="hint">Call first. Most drivers do not check this site daily, and the ' +
        'ones who answer the phone are the ones still looking.</p>';
      if (roll && c.phone) A.roll(A.one('#tel'), c.phone);
    }).catch(function () {
      var host = A.one('#contact-' + x.id);
      if (host) host.innerHTML = '<div class="note">Details unavailable.</div>';
    });
  }

  function outcome(btn) {
    var x = dealOf(A.sheetOn()), out = btn.dataset.out;
    A.ask(out === 'hired'
      ? { title: 'You hired ' + called(x) + '?', yes: 'Yes, hired', text: ['We tell the driver, so they can take their profile off the board. The credits for a driver you hired cannot be claimed back.'] }
      : { title: 'Not a fit?', yes: 'Put them back', text: ['The driver goes back on the board for other companies now. You keep their details.'] })
    .then(function (yes) {
      if (!yes) return null;
      A.busy(btn, true);
      return A.rpc('set_outcome', { p_unlock: x.u.id, p_outcome: out }).then(function () {
        A.nudge();
        A.toast(out === 'hired' ? 'Congratulations on your new driver.' : 'Done. They are back on the board.');
        return board();
      });
    }).catch(function (err) { A.busy(btn, false); A.toast(A.clean(err), true); });
  }

  function confirmContact(btn) {
    A.busy(btn, true);
    A.rpc('confirm_contact', { p_unlock: btn.dataset.confirm }).then(board)
      .catch(function (err) { A.busy(btn, false); A.toast(A.clean(err), true); });
  }

  // Cards are redrawn often, so their buttons are handled in one place.
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-ask],[data-deal],[data-cdl],[data-unlock],[data-confirm],[data-out],[data-chat],[data-peek]');
    if (!b || b.disabled) return;
    var s = b.dataset;
    if (s.ask) askCdl(b);
    else if (s.deal) detail(s.deal);
    else if (s.cdl) showCdl(b);
    else if (s.unlock) unlock(b);
    else if (s.confirm) confirmContact(b);
    else if (s.out) outcome(b);
    else if (s.chat) { A.shut(); A.chat.open(s.chat); }
    else if (s.peek) peek(s.peek, s.offer);
  });

  /* ════════════════════ offers ════════════════════ */

  var scores = {};    // offer id -> { driver id: fit }

  function loadOffers() {
    return Promise.all([
      sb.from('carrier_offers').select('*').order('created_at', { ascending: false }),
      sb.from('offer_interest').select('*').order('created_at', { ascending: false })
    ]).then(function (res) {
      if (res[0].error) throw res[0].error;
      offers = res[0].data || [];
      interest = res[1].data || [];
      var sel = A.one('#f-offer'), was = sel.value, open = offers.filter(function (o) { return o.is_open; });
      sel.innerHTML = '<option value="">No score</option>' + open.map(function (o) { return '<option value="' + A.esc(o.id) + '">' + A.esc(o.title) + '</option>'; }).join('');
      sel.value = open.some(function (o) { return o.id === was; }) ? was : '';
      A.one('#f-offer-box').hidden = !open.length;
      var ids = interest.map(function (i) { return i.offer_id; }).filter(function (id, n, l) { return l.indexOf(id) === n; });
      return Promise.all([meet(interest.map(function (i) { return i.driver_id; }))].concat(ids.map(function (id) {
        return A.rpc('fit_for_offer', { p_offer: id }).then(function (f) { scores[id] = f || {}; }, function () {});
      })));
    }).then(function () { drawOffers(); start(); });
  }

  function drawOffers() {
    A.pip('offers', interest.filter(function (i) { return !dealOf(i.driver_id); }).length);
    var host = A.one('#offer-list');
    if (!offers.length) {
      host.innerHTML = A.empty('offer', 'Post your first offer', 'Say what the job is and what you pay. Drivers see how well they fit, and you see a score on every driver.') ;
      host.firstChild.insertAdjacentHTML('beforeend', '<button class="b" type="button" data-edit="">New offer</button>');
      return;
    }
    host.innerHTML = offers.map(function (o) {
      var who = interest.filter(function (i) { return i.offer_id === o.id; });
      return '<div class="card offer"><div class="top"><div><h3>' + A.esc(o.title) + '</h3><p class="hint" style="margin-top:3px">Posted ' + A.esc(A.ago(o.created_at)) + '</p></div>' +
          (o.is_open ? '<span class="tag ok">Open</span>' : '<span class="tag">Closed</span>') + '</div>' +
        A.offerTags(o, labels[o.category] || A.title(o.category)) + A.offerFacts(o) + (o.details ? '<p class="about" style="margin-top:0">' + A.esc(o.details) + '</p>' : '') +
        (who.length ? '<ul class="who-in">' + who.map(function (i) {
          var d = people[i.driver_id], f = (scores[o.id] || {})[i.driver_id], x = dealOf(i.driver_id);
          return '<li>' + (f ? A.fit(f).replace('ring fit', 'ring fit sm') : '') + '<div><b>' + A.esc(d ? [d.first_name, d.last_name].filter(Boolean).join(' ') || 'Class A driver' : 'No longer listed') + '</b>' +
            '<small>' + A.esc(line(d)) + ' · ' + A.esc(A.ago(i.created_at)) + '</small></div>' +
            (x ? '<button class="b sm ghost" type="button" data-deal="' + A.esc(i.driver_id) + '">Open</button>'
               : d ? '<button class="b sm" type="button" data-peek="' + A.esc(i.driver_id) + '" data-offer="' + A.esc(o.id) + '">View</button>' : '') + '</li>';
        }).join('') + '</ul>' : '') +
        '<div class="btn-row">' + (o.is_open ? '<button class="b sm" type="button" data-match="' + A.esc(o.id) + '">Find drivers for it</button>' : '') +
          '<button class="b sm ghost" type="button" data-edit="' + A.esc(o.id) + '">Edit</button>' +
          '<button class="b sm ghost" type="button" data-flip="' + A.esc(o.id) + '">' + (o.is_open ? 'Close offer' : 'Open again') + '</button></div></div>';
    }).join('');
  }

  // A driver who pressed "I'm interested": their card, and one button.
  function peek(id, offer) {
    var d = people[id], p = prices[d.category] || {};
    look(id);
    A.sheet([d.first_name, d.last_name].filter(Boolean).join(' ') || 'Class A driver',
      '<div class="dcard">' + A.driverCard(d, labels, (scores[offer] || {})[id]) + '</div>' +
      (d.in_contact ? '<div class="note">In contact with another carrier for now.</div>'
        : '<div class="btn-row"><button class="b full" type="button" data-ask="' + A.esc(id) + '" data-offer="' + A.esc(offer) + '">Request CDL · free</button></div>' +
          '<p class="hint">You need ' + A.esc(p.credits || '?') + ' credits on account, spent only if you decide to call.</p>'));
    A.sheetOn(id);
  }

  function opts(list, val, text) {
    return list.map(function (v) { return '<option value="' + A.esc(v) + '"' + (String(v) === String(val) ? ' selected' : '') + '>' + A.esc(text ? text(v) : v) + '</option>'; }).join('');
  }

  function edit(id) {
    var o = offerOf(id) || { category: 'company_driver', equipment: (about && about.equipment[0]) || 'Dry Van', route: (about && about.routes[0]) || 'OTR',
      min_exp_months: 12, states: [], truck: about && about.truck, truck_year: about && about.truck_year, pay: about && about.pay, home_time: about && about.home_time };
    function box(k, label, more) { return '<label class="field"><span>' + label + '</span><input id="e-' + k + '" value="' + A.esc(o[k] || '') + '" ' + more + '></label>'; }
    A.sheet(id ? 'Edit offer' : 'New offer',
      '<form id="f-offer-edit">' + box('title', 'Title', 'maxlength="80" placeholder="Reefer OTR, home every weekend"') +
        '<label class="field"><span>Kind of driver</span><select id="e-category">' + opts(Object.keys(labels).filter(function (c) { return c !== 'sap'; }), o.category, function (c) { return labels[c]; }) + '</select></label>' +
        '<div class="row c2"><label class="field"><span>Equipment</span><select id="e-equipment">' + opts(EQUIPMENT, o.equipment) + '</select></label>' +
          '<label class="field"><span>Route</span><select id="e-route">' + opts(ROUTES, o.route) + '</select></label></div>' +
        '<div class="row c2"><label class="field"><span>Experience needed</span><select id="e-exp">' + opts([0, 6, 12, 24, 36, 60], o.min_exp_months, A.years) + '</select></label>' +
          '<label class="field"><span>States you hire in</span><input id="e-states" value="' + A.esc((o.states || []).join(', ')) + '" placeholder="Empty for all"></label></div>' +
        '<div class="row c2">' + box('pay', 'Pay', 'maxlength="60" placeholder="$0.68 a mile"') + box('home_time', 'Home time', 'maxlength="80" placeholder="Every weekend"') + '</div>' +
        '<div class="row c2">' + box('truck', 'Truck', 'maxlength="60" placeholder="Volvo VNL 860"') + box('truck_year', 'Truck year', 'inputmode="numeric" maxlength="4" placeholder="2024"') + '</div>' +
        '<label class="check"><input type="checkbox" id="e-sap"' + (o.accepts_sap ? ' checked' : '') + '><span>We take SAP drivers<i class="hint">Without this, SAP drivers see that the job is not for them.</i></span></label>' +
        '<label class="check"><input type="checkbox" id="e-hazmat"' + (o.hazmat ? ' checked' : '') + '><span>Hazmat endorsement needed</span></label>' +
        '<label class="field"><span>Anything else</span><textarea id="e-details" rows="4" maxlength="1500" placeholder="Freight, lanes, orientation, bonus.">' + A.esc(o.details || '') + '</textarea></label>' +
        '<div id="e-msg" role="status"></div><div class="btn-row"><button class="b" id="e-save" type="submit">' + (id ? 'Save' : 'Post offer') + '</button></div></form>');
    A.sheetOn('');
    var badOffer = A.watch({ '#e-title': NO_CONTACT, '#e-pay': NO_CONTACT, '#e-home_time': NO_CONTACT, '#e-truck': NO_CONTACT, '#e-details': NO_CONTACT });
    A.one('#f-offer-edit').addEventListener('submit', function (e) {
      e.preventDefault();
      var bad = badOffer();
      if (bad) { A.say('#e-msg', bad.why, 'warn'); bad.el.focus(); return; }
      var v = function (k) { return A.one('#e-' + k).value.trim() || null; }, states = A.stateList(v('states')), year = Number(v('truck_year')) || null;
      if (!v('title') || v('title').length < 3) { A.say('#e-msg', 'Give the offer a title.', 'warn'); return; }
      if (!states) { A.say('#e-msg', 'Write states as two letters, like OH, PA.', 'warn'); return; }
      if (year && (year < 1990 || year > 2040)) { A.say('#e-msg', 'Check the truck year.', 'warn'); return; }
      var row = { carrier_id: carrier.id, title: v('title'), category: v('category'), equipment: v('equipment'), route: v('route'), min_exp_months: Number(v('exp')) || 0,
        states: states, pay: v('pay'), home_time: v('home_time'), truck: v('truck'), truck_year: year, details: v('details'),
        accepts_sap: A.one('#e-sap').checked, hazmat: A.one('#e-hazmat').checked };
      var btn = A.one('#e-save');
      A.busy(btn, true);
      (id ? sb.from('carrier_offers').update(row).eq('id', id) : sb.from('carrier_offers').insert(row)).then(function (r) {
        if (r.error) throw r.error;
        A.shut();
        A.toast(id ? 'Offer saved.' : 'Offer posted. Drivers can see it now.');
        return loadOffers();
      }).catch(function (err) { A.busy(btn, false); A.say('#e-msg', A.clean(err), 'bad'); });
    });
  }

  A.one('#o-new').addEventListener('click', function () { edit(''); });
  A.one('#offer-list').addEventListener('click', function (e) {
    var b = e.target.closest('[data-edit],[data-flip],[data-match]');
    if (!b) return;
    if (b.dataset.edit != null) return edit(b.dataset.edit);
    if (b.dataset.match) { A.one('#f-offer').value = b.dataset.match; A.go('find'); return search(); }
    A.busy(b, true);
    sb.from('carrier_offers').update({ is_open: !offerOf(b.dataset.flip).is_open }).eq('id', b.dataset.flip).then(function (r) {
      if (r.error) throw r.error;
      return loadOffers();
    }).catch(function (err) { A.busy(b, false); A.toast(A.clean(err), true); });
  });

  /* ════════════════════ company profile ════════════════════ */

  function chips(host, list, text) {
    var on = A.all(host + ' input:checked').map(function (i) { return i.value; });
    A.one(host).innerHTML = list.map(function (v) {
      return '<label class="chip"><input type="checkbox" value="' + A.esc(v) + '"' + (on.indexOf(v) !== -1 ? ' checked' : '') + '><span>' + A.esc(text ? text[v] : v) + '</span></label>';
    }).join('');
  }
  function picked(host) { return A.all(host + ' input:checked').map(function (i) { return i.value; }); }

  function company() {
    var v = function (k) { return A.one('#c-' + k).value.trim() || null; };
    return { about: v('about'), categories: picked('#c-categories'), equipment: picked('#c-equipment'), routes: picked('#c-routes'),
      hiring_states: A.stateList(v('states')), truck: v('truck'), truck_year: Number(v('year')) || null, fleet_size: Number(v('fleet')) || null,
      pay: v('pay'), home_time: v('home'), benefits: picked('#c-benefits') };
  }
  function previewCompany() {
    if (carrier) A.one('#company-preview').innerHTML = A.companyCard(Object.assign({}, carrier, A.free(company()), { verified: verified() }), labels);
  }
  function drawCompany() {
    var c = about;
    if (c) {
      [['about', c.about], ['truck', c.truck], ['year', c.truck_year], ['pay', c.pay], ['home', c.home_time], ['fleet', c.fleet_size], ['states', (c.hiring_states || []).join(', ')]]
        .forEach(function (f) { A.one('#c-' + f[0]).value = f[1] == null ? '' : f[1]; });
      [['categories', c.categories], ['equipment', c.equipment], ['routes', c.routes], ['benefits', c.benefits]].forEach(function (f) {
        A.all('#c-' + f[0] + ' input').forEach(function (i) { i.checked = (f[1] || []).indexOf(i.value) !== -1; });
      });
    }
    previewCompany();
  }
  function loadCompany() {
    return sb.from('carrier_profiles').select('*').limit(1).then(function (r) { about = (r.data || [])[0] || null; drawCompany(); start(); });
  }
  var NO_CONTACT = 'Leave out phone numbers, emails, links and “call us”. Drivers answer you here on the site.';
  var badCompany = A.watch({ '#c-about': NO_CONTACT, '#c-truck': NO_CONTACT, '#c-pay': NO_CONTACT, '#c-home': NO_CONTACT });
  A.one('#f-company').addEventListener('input', previewCompany);
  A.one('#f-company').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = A.one('#c-save'), row = company(), bad = badCompany();
    if (bad) { A.say('#company-msg', bad.why, 'warn'); bad.el.focus(); return; }
    if (!row.hiring_states) { A.say('#company-msg', 'Write states as two letters, like OH, PA.', 'warn'); return; }
    if (row.truck_year && (row.truck_year < 1990 || row.truck_year > 2040)) { A.say('#company-msg', 'Check the truck year.', 'warn'); return; }
    A.busy(btn, true, 'Saving');
    (about ? sb.from('carrier_profiles').update(row).eq('carrier_id', carrier.id) : sb.from('carrier_profiles').insert(Object.assign({ carrier_id: carrier.id }, row))).then(function (r) {
      if (r.error) throw r.error;
      A.busy(btn, false);
      A.say('#company-msg', 'Saved. Drivers you ask, and drivers who read your offers, see this.', 'ok');
      return loadCompany();
    }).catch(function (err) { A.busy(btn, false); A.say('#company-msg', A.clean(err), 'bad'); });
  });

  /* ════════════════════ credits ════════════════════ */

  function credits() {
    A.count(A.one('#bal-n'), carrier ? carrier.credits : 0);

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
      A.nudge();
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
    return Promise.all([
      Promise.all([supply(), board()]).then(loadOffers).then(search).then(start),
      loadCompany(), saved()
    ]);
  }

  function reload() {
    return sb.from('carriers').select('*').limit(1).then(function (r) {
      if (r.error) throw r.error;
      carrier = (r.data || [])[0] || null;

      if (!carrier) { showOnboard(); return null; }

      A.one('#onboard').hidden = true;
      A.one('#portal').hidden = false;
      A.slide();
      A.bar(carrier.legal_name + (verified() ? '' : ' · unverified'));
      askTerms();
      banner();
      start();
      return credits();
    });
  }

  A.guard('carrier').then(function (ok) {
    if (!ok) return;
    A.bar('Carrier');
    A.nav([['start', 'Start', 'start', 1], ['find', 'Find drivers', 'find', 2], ['hiring', 'Hiring', 'hiring', 4], ['chat', 'Chat', 'chat', 5]],
          [['offers', 'Offers', 'offers', 3], ['company', 'Company profile', 'company', 6], ['credits', 'Credits', 'credits', 7], ['settings', 'Settings', 'settings', 8]]);
    A.all('.tile').forEach(function (b) { b.querySelector('.i-w').outerHTML = A.art.icon(b.dataset.go); });

    A.one('#f-equipment').innerHTML = '<option value="">Any</option>' +
      EQUIPMENT.map(function (v) { return '<option>' + A.esc(v) + '</option>'; }).join('');
    A.one('#f-route').innerHTML = '<option value="">Any</option>' +
      ROUTES.map(function (v) { return '<option>' + A.esc(v) + '</option>'; }).join('');
    chips('#c-equipment', EQUIPMENT); chips('#c-routes', ROUTES); chips('#c-benefits', BENEFITS);

    // On a phone the filters would push the drivers off the screen.
    A.one('#filters').open = innerWidth >= 900;
    A.one('#f-search').addEventListener('click', search);
    A.one('#f-save').addEventListener('click', saveSearch);
    A.one('#f-offer').addEventListener('change', search);
    A.one('#f-clear').addEventListener('click', function () {
      ['#f-category', '#f-state', '#f-exp', '#f-equipment', '#f-route', '#f-ready', '#f-offer'].forEach(function (s) {
        A.one(s).value = '';
      });
      A.one('#f-sap').checked = false;
      A.one('#f-free').checked = true;
      search();
    });
    function pick(g) { var f = A.one('#f-state'); f.value = f.value.toUpperCase() === g.dataset.st ? '' : g.dataset.st; search(); }
    A.one('#map').addEventListener('click', function (e) { var g = e.target.closest('.has'); if (g) pick(g); });
    A.one('#map').addEventListener('keydown', function (e) {
      var g = e.target.closest('.has');
      if (g && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); pick(g); }
    });
    A.one('#supply').addEventListener('click', function (e) {
      var b = e.target.closest('[data-cat]'), f = A.one('#f-category');
      if (b) { f.value = f.value === b.dataset.cat ? '' : b.dataset.cat; search(); }
    });
    document.addEventListener('usr:looked', function (e) { look(e.detail); });
    // Confirming the company belongs on the first page, and where it is needed.
    document.addEventListener('usr:tab', function (e) {
      var slot = A.one('#panel-' + e.detail + ' .slot');
      if (slot) slot.appendChild(A.one('#verify-banner'));
    });

    A.settings('carrier');
    A.chat.init('carrier', function (l) { chats = l; start(); });
    A.tabs({ requests: 'hiring', contacts: 'hiring' });

    return reload().then(function () {
      if (!carrier) return null;
      settled();
      return fill();
    });
  }).catch(function (err) {
    A.say('#usdot-msg', A.clean(err), 'bad');
  });
})();
