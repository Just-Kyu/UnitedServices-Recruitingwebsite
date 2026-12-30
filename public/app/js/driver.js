/* Driver portal.
 *
 * Three jobs: keep the free-to-browse profile current, hold the licence
 * details encrypted, and answer carriers one at a time. The driver is the only
 * one who can release tier 2, so every consent screen names the carrier it is
 * actually about — built server-side, never from anything this file sends.
 */
(function () {
  'use strict';
  var A = window.USR, sb = A.sb;

  var EQUIPMENT = ['Dry Van', 'Reefer', 'Flatbed', 'Step Deck', 'Power Only',
                   'Tanker', 'Car Hauler'];
  var ROUTES    = ['OTR', 'Regional', 'Local', 'Dedicated'];
  var ENDORSE   = ['Hazmat'];
  var TERMS     = A.TERMS;

  var me = null;      // driver_profiles row
  var labels = {};     // category -> its name
  var hasCdl = false;  // a yes to a carrier is worth nothing without one

  /* ── chips ──────────────────────────────────────────────────── */

  function chips(host, list, name, text) {
    A.one(host).innerHTML = list.map(function (v, i) {
      var id = name + '-' + i;
      return '<label class="chip"><input type="checkbox" id="' + id + '" value="' + A.esc(v) + '">' +
             '<span>' + A.esc(text ? text[v] : v) + '</span></label>';
    }).join('');
  }
  function chipsGet(host) {
    return A.all(host + ' input:checked').map(function (i) { return i.value; });
  }
  function chipsSet(host, vals) {
    var want = (vals || []).map(String);
    A.all(host + ' input').forEach(function (i) { i.checked = want.indexOf(i.value) !== -1; });
  }

  /* ── profile ────────────────────────────────────────────────── */

  function paint() {
    if (!me) return;
    A.one('#p-first').value     = me.first_name || '';
    A.one('#p-last').value      = me.last_name || '';
    A.one('#p-phone').value     = me.phone || '';
    A.one('#p-email').value     = me.email || A.user.email || '';
    A.one('#p-city').value      = me.city || '';
    A.one('#p-state').value     = me.state || '';
    A.one('#p-exp-y').value     = me.exp_months == null ? '' : Math.floor(me.exp_months / 12);
    A.one('#p-exp-m').value     = me.exp_months == null ? '' : me.exp_months % 12;
    A.one('#p-pay').value       = me.desired_pay || '';
    A.one('#p-available').value = me.available_from || '';
    avail(me.availability || (me.available_from ? 'soon' : null));
    A.one('#p-sap').checked     = !!me.sap_status;
    // Defaults to on for a profile saved before the column existed.
    A.one('#p-alerts').checked  = me.email_alerts !== false;
    chipsSet('#p-category', me.categories);
    chipsSet('#p-equipment', me.equipment);
    chipsSet('#p-routes', me.routes);
    chipsSet('#p-endorsements', me.endorsements);
    publishButton();
    terms();
    strip();
  }

  // The same answer in two places: the form, and one tap on the start screen.
  function avail(v) {
    if (v !== undefined) A.all('#p-avail input, #st-avail input').forEach(function (i) { i.checked = i.value === v; });
    var on = A.one('#p-avail input:checked');
    A.one('#av-date').hidden = !on || on.value !== 'soon';
    return on ? on.value : null;
  }
  // Left alone, "in 2 weeks" becomes a real date, so it does not stay two
  // weeks away for ever.
  function from() {
    if (avail() !== 'soon') return null;
    return A.one('#p-available').value || new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
  }

  // Agreed once is agreed: the box stays ticked until the terms change.
  function agreed() { return !!me && me.terms_version === TERMS; }
  function terms() {
    var box = A.one('#p-terms');
    if (!agreed()) return;
    box.checked = box.disabled = true;
    A.one('#terms-when').textContent = 'You agreed on ' + A.date(String(me.terms_accepted_at || TERMS).slice(0, 10)) + '.';
  }

  // Years and months as typed. null means nothing was typed, or not a number.
  function months() {
    var y = A.one('#p-exp-y').value.trim(), m = A.one('#p-exp-m').value.trim();
    if (!y && !m) return chipsGet('#p-category').indexOf('no_experience') !== -1 ? 0 : null;
    if (!/^\d*$/.test(y) || !/^\d*$/.test(m)) return null;
    return Math.min(720, Number(y) * 12 + Number(m));
  }

  function publishButton() {
    var b = A.one('#p-publish');
    var on = me && me.is_published && !me.is_paused;
    b.textContent = on ? 'Unpublish' : 'Publish my profile';
    b.classList.toggle('danger', !!on);
    b.classList.toggle('go', !on);
  }

  // Published with nothing in it is worse than unpublished — carriers waste a
  // request and the driver looks unserious. Name what is missing instead.
  function missing() {
    var gaps = [];
    if (!A.one('#p-first').value.trim() || !A.one('#p-last').value.trim()) gaps.push('your name');
    if (!A.one('#p-phone').value.trim()) gaps.push('a phone number');
    if (!chipsGet('#p-category').length) gaps.push('your category');
    if (months() == null) gaps.push('your experience');
    if (!A.one('#p-city').value.trim() || !A.one('#p-state').value.trim()) gaps.push('city and state');
    if (!chipsGet('#p-equipment').length) gaps.push('at least one equipment type');
    if (!A.one('#p-terms').checked) gaps.push('your agreement to the Terms of use');
    return gaps;
  }
  var STEPS = 7;   // how many things missing() can name

  // The top of the page and the preview follow the form as it is filled in.
  function live() {
    var left = missing().length, pct = Math.round((STEPS - left) / STEPS * 100);
    var kind = chipsGet('#p-equipment')[0] || 'Dry Van';
    A.road(A.one('#meter'), pct, kind);
    A.road(A.one('#st-road'), pct, kind);
    A.one('#st-pct').textContent = left ? 'Profile ' + pct + '% ready' : 'Profile ready';
    A.one('#st-left').textContent = left ? left + ' to go' : '';
    A.one('#meter').setAttribute('aria-valuenow', pct);
    A.one('#meter-n').textContent = left ? 'Profile ' + pct + '% ready' : 'Ready for carriers';
    A.one('#meter-of').textContent = left ? left + ' to go' : '';
    var first = A.one('#p-first').value.trim(), last = A.one('#p-last').value.trim();
    A.one('#hero-name').textContent = first ? first + '’s driver profile' : 'Build your driver profile';
    // Turned over, the preview stays turned over while the form changes.
    var back = !!A.one('#preview .turned');
    A.one('#preview').innerHTML = '<div class="dcard">' +
      A.driverCard(Object.assign(A.free(collect()), {
        last_active_at: new Date().toISOString(),
        // One letter, as driver_search sends it to carriers.
        last_name: /^[^0-9@:\/]/.test(last) ? last.charAt(0).toUpperCase() + '.' : ''
      }), labels) + '</div>';
    if (back) A.one('#preview .lic').classList.add('turned');
    A.all('#preview .face').forEach(function (f, i) { f.inert = back ? i === 0 : i === 1; });
  }

  function collect() {
    return {
      user_id:        A.user.id,
      first_name:     A.one('#p-first').value.trim() || null,
      last_name:      A.one('#p-last').value.trim() || null,
      full_name:      [A.one('#p-first').value.trim(), A.one('#p-last').value.trim()]
                        .filter(Boolean).join(' ') || null,
      phone:          A.one('#p-phone').value.trim() || null,
      email:          A.one('#p-email').value.trim() || null,
      city:           A.one('#p-city').value.trim() || null,
      state:          A.one('#p-state').value.trim().toUpperCase() || null,
      exp_months:     months(),
      categories:     chipsGet('#p-category'),
      desired_pay:    A.one('#p-pay').value.trim() || null,
      availability:   avail(),
      available_from: from(),
      sap_status:     A.one('#p-sap').checked,
      equipment:      chipsGet('#p-equipment'),
      routes:         chipsGet('#p-routes'),
      endorsements:   chipsGet('#p-endorsements'),
      email_alerts:   A.one('#p-alerts').checked,
      terms_version:  A.one('#p-terms').checked ? TERMS : (me && me.terms_version) || null
    };
  }

  function save(extra) {
    var row = collect();
    if (extra) Object.keys(extra).forEach(function (k) { row[k] = extra[k]; });
    var q = me
      ? sb.from('driver_profiles').update(row).eq('id', me.id).select().single()
      : sb.from('driver_profiles').insert(row).select().single();
    return q.then(function (r) {
      if (r.error) throw r.error;
      me = r.data;
      A.one('#p-available').value = me.available_from || '';
      publishButton();
      terms();
      strip();
      loadOffers();       // the scores follow the profile
      return me;
    });
  }

  A.one('#st-avail').addEventListener('change', function (e) {
    var v = e.target.value;
    avail(v);
    A.one('#p-available').value = '';
    live();
    sb.from('driver_profiles').update({ availability: v, available_from: from() }).eq('id', me.id).select().single().then(function (r) {
      if (r.error) throw r.error;
      me = r.data;
      A.one('#p-available').value = me.available_from || '';
      A.toast(v === 'now' ? 'Companies now see “Ready now”.' : v === 'soon' ? 'Companies now see ' + A.date(me.available_from) + '.' : 'Companies now see “Just looking”.');
    }).catch(function (err) { avail(me.availability); A.toast(A.clean(err), true); });
  });

  // SAP is a category and a box of its own. They are one fact, so ticking
  // either ticks the other.
  A.one('#f-profile').addEventListener('change', function (e) {
    var chip = A.one('#p-category input[value="sap"]'), box = A.one('#p-sap');
    if (chip && e.target === box) chip.checked = box.checked;
    if (e.target === chip) box.checked = chip.checked;
    if (e.target.name === 'pa') avail(e.target.value);
    live();
  });
  var badProfile = A.watch({ '#p-first': 'Letters only, as on your CDL.', '#p-last': 'Letters only, as on your CDL.', '#p-city': 'Only the name of the city.',
    '#p-pay': 'Leave out phone numbers, emails and links. Companies get your number only after you say yes to them.' }, ['#p-first', '#p-last', '#p-city']);
  A.one('#f-profile').addEventListener('input', live);
  // 14 months is a fair thing to type. Show it as 1 year 2 months.
  A.one('#p-exp-m').addEventListener('blur', function () {
    var t = months();
    if (t == null || Number(this.value) < 12) return;
    A.one('#p-exp-y').value = Math.floor(t / 12);
    this.value = t % 12;
    live();
  });

  A.one('#f-profile').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = A.one('#p-save'), bad = badProfile();
    if (bad) { A.say('#profile-msg', bad.why, 'warn'); bad.el.focus(); return; }
    A.busy(btn, true, 'Saving');
    A.say('#profile-msg', '');
    save().then(function () {
      A.busy(btn, false);
      var gaps = missing();
      if (gaps.length) {
        A.say('#profile-msg', 'Saved. Still needed before you can publish: ' + gaps.join(', ') + '.', 'warn');
      } else {
        A.say('#profile-msg', onBoard() ? 'Saved.' : 'Saved. Publish when you are ready.', 'ok');
      }
    }).catch(function (err) {
      A.busy(btn, false);
      A.say('#profile-msg', A.clean(err), 'bad');
    });
  });

  // The alert toggle saves on its own: it is a preference, not part of the
  // profile the carrier sees, and making someone press Save for it is a way
  // to lose the setting.
  A.one('#p-alerts').addEventListener('change', function () {
    var on = this.checked;
    if (!me) return;                      // nothing to save against yet
    sb.from('driver_profiles').update({ email_alerts: on }).eq('id', me.id)
      .then(function (r) {
        if (r.error) { A.say('#profile-msg', A.clean(r.error), 'bad'); return; }
        me.email_alerts = on;
        A.one('#s-alerts').checked = on;
        A.say('#profile-msg', on
          ? 'We will email you about new CDL requests.'
          : 'Email alerts off. You will still be told when a carrier pays for your details.',
          'ok');
      });
  });

  // The same switch lives in Settings. Keep the two in step.
  document.addEventListener('usr:alerts', function (e) {
    A.one('#p-alerts').checked = e.detail;
    if (me) me.email_alerts = e.detail;
  });

  A.one('#p-publish').addEventListener('click', function () {
    var btn = this;
    var on = me && me.is_published && !me.is_paused;

    if (!on) {
      var gaps = missing();
      if (gaps.length) {
        A.say('#profile-msg', 'Add ' + gaps.join(', ') + ' before publishing.', 'warn');
        return;
      }
    }
    A.busy(btn, true);
    A.say('#profile-msg', '');
    save({ is_published: !on, is_paused: false }).then(function () {
      A.busy(btn, false);
      A.say('#profile-msg', on
        ? 'Your profile is hidden. Carriers can no longer find you.'
        : 'You are on the board. Carriers can now find you.',
        on ? 'warn' : 'ok');
    }).catch(function (err) {
      A.busy(btn, false);
      A.say('#profile-msg', A.clean(err), 'bad');
    });
  });

  /* ── start screen ───────────────────────────────────────────── */

  var offers = [], asks = [], chats = [], reached = [], views = {};
  var GOOD = 8;       // a job that fits this well is worth a look

  function onBoard() { return !!me && me.is_published && !me.is_paused; }

  function next() {
    var gaps = missing(), wait = asks.filter(function (r) { return r.status === 'pending'; })[0];
    var hired = reached.filter(function (u) { return u.outcome === 'hired'; })[0], c = chats.filter(function (x) { return x.unread; })[0];
    var quiet = reached.filter(waiting).map(function (u) { var x = chats.filter(function (y) { return y.id === u.id; })[0] || {}; return { name: x.name || 'the company', at: u.unlocked_at, wrote: x.last && !x.mine }; }).filter(function (x) { return !x.wrote; })[0];
    var good = offers.filter(function (o) { return !o.interested && o.fit && o.fit.score >= GOOD; })[0];
    return wait ? { icon: 'requests', title: wait.carrier_name + ' is asking for your CDL', text: 'You decide. Nothing is shared until you say yes.', label: 'Answer', go: 'requests' }
      : hired && onBoard() ? { icon: 'start', title: 'Congratulations on the new job', text: 'A company marked you as hired. Take your profile off the board so others stop asking.', label: 'Open profile', go: 'profile' }
      : c ? { icon: 'chat', title: c.name + ' wrote to you', text: c.last, label: 'Read it', go: 'chat' }
      : quiet ? { icon: 'phone', title: 'Did ' + quiet.name + ' call you?', text: 'They got your number ' + A.ago(quiet.at) + '. If nobody called, tell us and we will ask them.', label: 'Answer', go: 'profile' }
      : gaps.length ? { icon: 'profile', title: 'Finish your profile', text: 'Still needed: ' + gaps.join(', ') + '.', label: 'Continue', go: 'profile' }
      : !hasCdl ? { icon: 'cdl', title: 'Add your licence details', text: 'Stored encrypted. Without them you cannot say yes to a company.', label: 'Add my CDL', go: 'cdl' }
      : !onBoard() ? { icon: 'find', title: 'Publish your profile', text: 'Companies cannot find you until you do.', label: 'Open profile', go: 'profile' }
      : good ? { icon: 'offers', title: good.title + ', ' + good.fit.score + ' of 10', text: good.company + (good.pay ? ' · ' + good.pay : ''), label: 'See offers', go: 'offers' }
      : { icon: 'offers', title: 'You are on the board', text: 'Companies can find you now. See who is hiring while you wait.', label: 'See offers', go: 'offers' };
  }

  function start() {
    var first = me && me.first_name;
    A.one('#st-hello').textContent = A.hello() + (first ? ', ' + first : '');
    A.one('#st-sub').textContent = onBoard() ? 'You are on the board. Your phone, email and CDL stay hidden until you say yes.' : 'You are not on the board yet, so companies cannot see you.';
    A.one('#st-avail').hidden = !me;
    A.one('#st-next').innerHTML = A.next(next());
    var n = views.week || 0, days = views.days || [], top = Math.max.apply(null, [1].concat(days));
    A.count(A.one('#n-views'), n);
    A.one('#n-views-l').textContent = (n === 1 ? 'company' : 'companies') + ' viewed you this week';
    if (days.length && !A.one('#week i')) A.one('#week').innerHTML = days.map(function (d) { return '<i' + (d ? ' class="on"' : '') + ' style="--h:' + d / top + '"></i>'; }).join('');
    A.count(A.one('#n-req'), asks.filter(function (r) { return r.status === 'pending'; }).length);
    A.count(A.one('#n-fit'), offers.filter(function (o) { return o.fit && o.fit.score >= GOOD; }).length);
    A.count(A.one('#n-chat'), chats.reduce(function (s, c) { return s + c.unread; }, 0));

    var l = asks.map(function (r) { return { at: r.requested_at, icon: 'requests', text: r.carrier_name + ' asked for your CDL', go: 'requests' }; })
      .concat(reached.map(function (u) { var c = chats.filter(function (x) { return x.id === u.id; })[0] || {}; return { at: u.hired_at || u.unlocked_at, icon: 'phone', text: (c.name || 'A company') + (u.hired_at ? ' marked you as hired' : ' paid to reach you'), go: 'chat' }; }))
      .concat(chats.filter(function (c) { return c.last && !c.mine; }).map(function (c) { return { at: c.at, icon: 'chat', text: c.name + ': ' + c.last, go: 'chat' }; }))
      .concat(offers.filter(function (o) { return o.fit && o.fit.score >= GOOD; }).slice(0, 3).map(function (o) { return { at: o.created_at, icon: 'offers', text: o.company + ': ' + o.title, go: 'offers' }; }));
    A.one('#st-news').innerHTML = A.news(l);
  }

  /* ── offers ─────────────────────────────────────────────────── */

  function loadOffers() {
    return A.rpc('offers_for_me').then(function (l) { offers = l || []; drawOffers(); start(); }).catch(function (e) {
      A.one('#offer-list').innerHTML = '<div class="note bad">' + A.esc(A.clean(e)) + '</div>';
    });
  }

  function drawOffers() {
    var host = A.one('#offer-list'), only = A.one('#of-verified').checked;
    var l = offers.filter(function (o) { return !only || o.verified; });
    if (!l.length) {
      host.innerHTML = offers.length ? A.empty('offer', 'None from verified companies yet', 'Untick the box above to see the others.')
        : A.empty('offer', 'No offers yet', 'Companies post jobs here. Keep your profile complete and the best fits come first.', 'Open my profile', 'profile');
      return;
    }
    host.innerHTML = l.map(function (o) {
      return '<div class="card offer" data-offer="' + A.esc(o.id) + '"><div class="top"><div><h3>' + A.esc(o.title) + '</h3>' +
          '<button class="co" type="button" data-co="' + A.esc(o.carrier_id) + '">' + A.esc(o.company) + '</button> ' +
          (o.verified ? '<span class="tag ok">Verified</span>' : '<span class="tag warn">Not verified</span>') + '</div>' + (o.fit ? A.fit(o.fit) : '') + '</div>' +
        A.offerTags(o, o.category_label) + A.offerFacts(o) +
        (o.details ? '<p class="about" style="margin-top:0">' + A.esc(o.details) + '</p>' : '') +
        (o.fit && o.fit.no.length ? '<div class="tags"><span class="hint" style="margin:0;align-self:center">Does not match:</span>' + o.fit.no.map(function (n) { return '<span class="tag miss">' + A.esc(n) + '</span>'; }).join('') + '</div>' : '') +
        '<div class="btn-row"><button class="b' + (o.interested ? ' ghost' : '') + '" type="button" data-want="' + A.esc(o.id) + '">' + (o.interested ? 'Interested. Take it back' : 'I\'m interested') + '</button></div></div>';
    }).join('');
  }

  function company(id) {
    return sb.from('company_cards').select('*').eq('carrier_id', id).limit(1).then(function (r) {
      if (r.error) throw r.error;
      var c = (r.data || [])[0];
      if (!c) { A.toast('This company is no longer here.', true); return; }
      A.sheet('About this company', A.companyCard(c, labels) +
        '<div class="btn-row"><a class="b ghost" target="_blank" rel="noopener" href="https://safer.fmcsa.dot.gov/query.asp?searchtype=ANY&query_type=queryCarrierSnapshot&query_param=USDOT&query_string=' + A.esc(c.usdot) + '">Look it up on SAFER</a></div>');
    }).catch(function (e) { A.toast(A.clean(e), true); });
  }

  A.one('#of-verified').addEventListener('change', drawOffers);
  document.addEventListener('click', function (e) {
    var co = e.target.closest('[data-co]'), want = e.target.closest('[data-want]');
    if (co) company(co.dataset.co);
    if (!want || want.disabled) return;
    var o = offers.filter(function (x) { return x.id === want.dataset.want; })[0], on = !o.interested;
    A.busy(want, true);
    A.rpc('set_interest', { p_offer: o.id, p_on: on }).then(function () {
      o.interested = on;
      A.toast(on ? 'We told ' + o.company + '. If you fit, they ask for your CDL here.' : 'Taken back.');
      if (on) A.nudge();
      drawOffers();
    }).catch(function (err) { A.busy(want, false); A.toast(A.clean(err), true); });
  });

  /* ── status strip ───────────────────────────────────────────── */

  function strip() {
    var host = A.one('#status-strip');
    start();
    if (!me) {
      host.innerHTML = '';
      return;
    }
    if (!onBoard()) {
      host.innerHTML = '<div class="note warn"><b>Not published.</b> ' +
        'Carriers cannot see you yet.</div>';
      return;
    }
    sb.from('contact_unlocks').select('id, unlocked_at, status, outcome, hired_at, released_at, driver_disputed_at')
      .eq('driver_id', me.id)
      .order('unlocked_at', { ascending: false }).limit(20)
      .then(function (r) {
        reached = r.data || [];
        start();
        var h = reached.filter(function (u) { return u.outcome === 'hired'; })[0];
        var live = reached.filter(holding);
        host.innerHTML = h
          ? '<div class="note ok"><b>A company marked you as hired.</b> If that is right, press Unpublish at the ' +
            'bottom of this page so other companies stop asking. You can publish again any time.</div>'
          : live.length
          ? live.map(called).join('')
          : '<div class="note ok"><b>You are on the board.</b> ' +
            'Carriers can see your first name, experience and equipment — not your phone, email or CDL.</div>';
      });
  }

  function holding(u) { return !u.released_at && !u.outcome && (u.status === 'active' || u.status === 'confirmed'); }
  function waiting(u) { return holding(u) && !u.driver_disputed_at && Date.now() - new Date(u.unlocked_at) > 864e5; }

  // Somebody paid for the number. A day later the driver can say it was for
  // nothing: that goes to a person here, and does not free them by itself.
  function called(u) {
    var c = chats.filter(function (x) { return x.id === u.id; })[0];
    return '<div class="note ok"><b>' + A.esc(c ? c.name : 'A company') + ' paid to reach you.</b> ' +
      'They got your number ' + A.ago(u.unlocked_at) + ' and should be calling. ' +
      'Until then you are marked “in contact”, so other companies hold off.' +
      (u.driver_disputed_at
        ? '<p>You told us nobody called. Expect a response in 1-2 work days while we check with the company.</p>'
        : waiting(u)
        ? '<div class="btn-row"><button class="b ghost sm" type="button" data-nocall="' + A.esc(u.id) + '">Nobody called me</button></div>'
        : '') + '</div>';
  }

  A.one('#status-strip').addEventListener('click', function (e) {
    var b = e.target.closest('[data-nocall]');
    if (!b) return;
    A.ask({ title: 'Nobody called you?', yes: 'Tell support', note: 'Anything we should know? (optional)',
      text: ['Check your missed calls, voicemail and texts first. We will ask the company what happened, then put you back on the board if they did not try.'] })
    .then(function (yes) {
      if (yes === false) return null;
      A.busy(b, true);
      return A.rpc('dispute_contact', { p_unlock: b.dataset.nocall, p_reason: yes }).then(function () {
        A.nudge();
        A.toast('Sent. Expect a response in 1-2 work days.');
        strip();
      });
    }).catch(function (err) { A.busy(b, false); A.toast(A.clean(err), true); });
  });

  /* ── CDL ────────────────────────────────────────────────────── */

  function loadCdl() {
    return A.rpc('get_my_cdl').then(function (rows) {
      var c = rows && rows[0];
      if (!c) return;
      hasCdl = !!c.cdl_number;
      A.one('#c-number').value      = c.cdl_number || '';
      A.one('#c-dob').value         = c.dob || '';
      A.one('#c-issued').value      = c.issue_date || '';
      A.one('#c-expiry').value      = c.expiry_date || '';
      A.one('#c-issue-state').value = c.issue_state || '';
    }).catch(function () { /* no profile yet: the form is simply empty */ });
  }

  A.one('#f-cdl').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = A.one('#c-save');
    var num = A.one('#c-number').value.trim();
    var dob = A.one('#c-dob').value;
    if (!num || !dob) {
      A.say('#cdl-msg', 'Licence number and date of birth are both needed — a carrier cannot run a check without them.', 'warn');
      return;
    }
    A.busy(btn, true, 'Saving');
    A.say('#cdl-msg', '');
    A.rpc('set_my_cdl', {
      p_number: num,
      p_dob:    dob,
      p_issue:  A.one('#c-issued').value || null,
      p_expiry: A.one('#c-expiry').value || null,
      p_state:  A.one('#c-issue-state').value.trim().toUpperCase() || null
    }).then(function () {
      A.busy(btn, false);
      hasCdl = true;
      A.say('#cdl-msg', 'Saved and encrypted. Still invisible to every carrier until you approve one.', 'ok');
      return requests();
    }).catch(function (err) {
      A.busy(btn, false);
      var m = A.clean(err);
      if (/no driver profile/i.test(m)) m = 'Save your profile first — your licence attaches to it.';
      if (/cdl_key/i.test(m)) m = 'Licence storage is not configured yet. Contact support.';
      A.say('#cdl-msg', m, 'bad');
    });
  });

  /* ── requests ───────────────────────────────────────────────── */

  function requests() {
    return sb.from('my_cdl_requests').select('*').order('requested_at', { ascending: false })
      .then(function (r) {
        if (r.error) throw r.error;
        var rows = r.data || [];
        var pending = rows.filter(function (x) { return x.status === 'pending'; });
        asks = rows;
        start();
        A.pip('requests', pending.length);

        var host = A.one('#req-list');
        if (!rows.length) {
          host.innerHTML = A.empty('ask', 'No requests yet',
            'When a carrier likes what it sees, it asks here. Nothing is shared until you say yes.', 'See job offers', 'offers');
          return;
        }
        host.innerHTML = rows.map(card).join('');
        A.all('[data-approve]').forEach(function (b) { b.addEventListener('click', decide(true)); });
        A.all('[data-decline]').forEach(function (b) { b.addEventListener('click', decide(false)); });
        A.all('[data-revoke]').forEach(function (b) { b.addEventListener('click', revoke); });
        A.all('[data-consent]').forEach(function (c) {
          c.addEventListener('change', function () {
            var btn = A.one('[data-approve="' + c.dataset.consent + '"]');
            if (btn) btn.disabled = !c.checked || !hasCdl;
          });
        });
      });
  }

  function card(r) {
    var name = r.carrier_dba && r.carrier_dba !== r.carrier_name
      ? r.carrier_name + ' (' + r.carrier_dba + ')' : r.carrier_name;
    var where = [r.carrier_city, r.carrier_state].filter(Boolean).join(', ');

    var badge = r.carrier_verified
      ? '<span class="tag ok">Verified carrier</span>'
      : '<span class="tag warn">Not verified</span>';

    var head =
      '<div class="card-h"><div>' +
        '<h3>' + A.esc(name) + '</h3>' +
        '<p class="lede" style="font-size:13px">USDOT ' + A.esc(r.carrier_usdot) +
          (where ? ' · ' + A.esc(where) : '') + ' · asked ' + A.ago(r.requested_at) + '</p>' +
      '</div><div class="spacer"></div>' + badge + '</div>';
    var job = r.offer_id && offers.filter(function (o) { return o.id === r.offer_id; })[0];
    head += '<div class="tags" style="margin-top:12px;align-items:center">' + (job ? '<span class="tag eq">For “' + A.esc(job.title) + '”</span>' : '') +
      (r.carrier_id ? '<button class="b ghost sm" type="button" data-co="' + A.esc(r.carrier_id) + '">About this company</button>' : '') + '</div>';

    if (r.status === 'pending') {
      var warn = r.carrier_verified ? '' :
        '<div class="note warn"><b>We could not confirm this company.</b> ' +
        'They gave a USDOT number but have not proved they control the address FMCSA has on file. ' +
        'They may well be real — but you are deciding whether to hand your licence details to a ' +
        'company we cannot vouch for. Look them up on SAFER before you answer.</div>';

      if (!hasCdl) {
        warn += '<div class="note warn"><b>Add your licence first.</b> There is nothing to share ' +
          'yet, so approving would leave this carrier unable to check you. Fill in the ' +
          '<b>My CDL</b> tab, then come back here.</div>';
      }

      return '<div class="card">' + head + warn +
        '<label class="check"><input type="checkbox" data-consent="' + A.esc(r.id) + '">' +
          '<span>' + A.esc(r.consent_text) + '</span></label>' +
        '<p class="hint">Approving shares your full name, licence number, date of birth and ' +
          'licence dates with this carrier only, so they can run your MVR and PSP. ' +
          'It does not share your phone or email, and it expires after 30 days. ' +
          'You can withdraw it at any time.</p>' +
        '<div class="btn-row">' +
          '<button class="b" data-approve="' + A.esc(r.id) + '" disabled>Approve</button>' +
          '<button class="b ghost" data-decline="' + A.esc(r.id) + '">Decline</button>' +
        '</div></div>';
    }

    if (r.status === 'approved') {
      var live = !r.expires_at || new Date(r.expires_at) > new Date();
      return '<div class="card">' + head +
        '<div class="note ' + (live ? 'ok' : '') + '">' +
          (live
            ? '<b>Approved.</b> They can read your licence details until ' +
              A.date((r.expires_at || '').slice(0, 10)) + '.'
            : '<b>Expired.</b> They can no longer read your licence details.') +
        '</div>' +
        (live ? '<div class="btn-row"><button class="b danger sm" data-revoke="' + A.esc(r.id) +
                '">Withdraw permission</button></div>' : '') +
        '</div>';
    }

    return '<div class="card">' + head +
      '<div class="note">' + A.esc(A.title(r.status)) + '</div></div>';
  }

  function decide(approve) {
    return function () {
      var id = this.dataset.approve || this.dataset.decline;
      var btn = this;
      A.busy(btn, true);
      A.rpc('respond_cdl_request', { p_request: id, p_approve: approve })
        .then(function () {
          A.nudge();
          A.toast(approve ? 'Approved. They can now check your record.' : 'Declined. They see only that you said no.');
          return requests();
        })
        .catch(function (err) { A.busy(btn, false); A.toast(A.clean(err), true); });
    };
  }

  function revoke() {
    var btn = this;
    A.ask({ title: 'Withdraw permission?', yes: 'Withdraw', text: ['This carrier will no longer be able to read your licence details.'] }).then(function (yes) {
      if (!yes) return null;
      A.busy(btn, true);
      return A.rpc('revoke_cdl_consent', { p_request: btn.dataset.revoke }).then(requests);
    }).catch(function (err) { A.busy(btn, false); A.toast(A.clean(err), true); });
  }

  /* ── boot ───────────────────────────────────────────────────── */

  A.guard('driver').then(function (ok) {
    if (!ok) return;
    A.bar('Driver');
    A.nav([['start', 'Start', 'start', 1], ['offers', 'Offers', 'offers', 4], ['requests', 'Requests', 'requests', 5], ['chat', 'Chat', 'chat', 6]],
          [['profile', 'My profile', 'profile', 2], ['cdl', 'My CDL', 'cdl', 3], ['settings', 'Settings', 'settings', 7]]);
    A.all('.tile .i-w').forEach(function (s) { s.outerHTML = A.art.icon(s.parentNode.dataset.go); });
    A.settings('driver');
    A.chat.init('driver', function (l) { chats = l; start(); });
    A.tabs();

    chips('#p-equipment', EQUIPMENT, 'eq');
    chips('#p-routes', ROUTES, 'rt');
    chips('#p-endorsements', ENDORSE, 'en');

    return Promise.all([
      sb.from('driver_profiles').select('*').eq('user_id', A.user.id).maybeSingle(),
      sb.from('price_table').select('category, label').order('sort')
    ]).then(function (res) {
      if (res[0].error) throw res[0].error;
      me = res[0].data;
      var cats = res[1].data || [];
      cats.forEach(function (c) { labels[c.category] = c.label; });
      chips('#p-category', cats.map(function (c) { return c.category; }), 'cat', labels);

      paint();
      live();
      return Promise.all([loadCdl().then(requests), loadOffers(), A.chat.load(),
        A.rpc('my_views').then(function (v) { views = v || {}; })]);
    }).then(function () {
      strip();      // again: only now are the companies' names here
      // Carriers only see drivers active in the last 60 days, so opening the
      // portal counts as being active.
      if (me) A.rpc('touch_last_active').catch(function () {});
    }).catch(function (err) {
      A.say('#st-next', A.clean(err), 'bad');
    });
  }).catch(function (err) {
    // guard() itself failed. Say so rather than leaving a blank page.
    A.one('#panel-start').classList.add('is-on');
    A.say('#st-next', A.clean(err), 'bad');
  });
})();
