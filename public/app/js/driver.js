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
  // The date on /terms, with a number after it for a second change that day.
  // driver_search shows a name only from '2026-12-28.2' on.
  var TERMS     = '2026-12-28.2';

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
    A.one('#meter i').style.width = pct + '%';
    A.one('#meter').setAttribute('aria-valuenow', pct);
    A.one('#meter-n').textContent = left ? 'Profile ' + pct + '% ready' : 'Ready for carriers';
    A.one('#meter-of').textContent = left ? left + ' to go' : '';
    var first = A.one('#p-first').value.trim(), last = A.one('#p-last').value.trim();
    A.one('#hero-name').textContent = first ? first + '’s driver profile' : 'Build your driver profile';
    A.one('#preview').innerHTML = '<div class="dcard">' +
      A.driverCard(Object.assign(collect(), {
        last_active_at: new Date().toISOString(),
        // One letter, as driver_search sends it to carriers.
        last_name: last ? last.charAt(0).toUpperCase() + '.' : ''
      }), labels) + '</div>';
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
      available_from: A.one('#p-available').value || null,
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
      publishButton();
      terms();
      strip();
      return me;
    });
  }

  // SAP is a category and a box of its own. They are one fact, so ticking
  // either ticks the other.
  A.one('#f-profile').addEventListener('change', function (e) {
    var chip = A.one('#p-category input[value="sap"]'), box = A.one('#p-sap');
    if (chip && e.target === box) chip.checked = box.checked;
    if (e.target === chip) box.checked = chip.checked;
    live();
  });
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
    var btn = A.one('#p-save');
    A.busy(btn, true, 'Saving');
    A.say('#profile-msg', '');
    save().then(function () {
      A.busy(btn, false);
      var gaps = missing();
      if (gaps.length) {
        A.say('#profile-msg', 'Saved. Still needed before you can publish: ' + gaps.join(', ') + '.', 'warn');
      } else {
        A.say('#profile-msg', 'Saved.', 'ok');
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

  /* ── status strip ───────────────────────────────────────────── */

  function strip() {
    var host = A.one('#status-strip');
    if (!me) {
      host.innerHTML = '';
      return;
    }
    if (!me.is_published || me.is_paused) {
      host.innerHTML = '<div class="note warn"><b>Not published.</b> ' +
        'Carriers cannot see you yet.</div>';
      return;
    }
    sb.from('contact_unlocks')
      .select('id, unlocked_at, status, lock_expires_at')
      .eq('driver_id', me.id).eq('status', 'active')
      .order('unlocked_at', { ascending: false }).limit(1)
      .then(function (r) {
        var u = r.data && r.data[0];
        host.innerHTML = u
          ? '<div class="note ok"><b>A carrier has paid to reach you.</b> ' +
            'They got your number ' + A.ago(u.unlocked_at) + ' and should be calling. ' +
            'While that is live you are marked “in contact”, so other carriers hold off. ' +
            'If nobody calls, it is released automatically and you go back on the board.</div>'
          : '<div class="note ok"><b>You are on the board.</b> ' +
            'Carriers can see your first name, experience and equipment — not your phone, email or CDL.</div>';
      });
  }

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
        A.pip('requests', pending.length);

        var host = A.one('#req-list');
        if (!rows.length) {
          host.innerHTML = '<div class="empty"><h3>No requests yet</h3>' +
            '<p>When a carrier likes what it sees, it asks here. Nothing is shared until you say yes.</p></div>';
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
        .then(requests)
        .catch(function (err) {
          A.busy(btn, false);
          alert(A.clean(err));
        });
    };
  }

  function revoke() {
    if (!confirm('Withdraw permission? This carrier will no longer be able to read your licence details.')) return;
    var btn = this;
    A.busy(btn, true);
    A.rpc('revoke_cdl_consent', { p_request: btn.dataset.revoke })
      .then(requests)
      .catch(function (err) { A.busy(btn, false); alert(A.clean(err)); });
  }

  /* ── boot ───────────────────────────────────────────────────── */

  A.guard('driver').then(function (ok) {
    if (!ok) return;
    A.bar('Driver');
    A.settings('driver');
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
      return loadCdl().then(requests);
    }).then(function () {
      // Carriers only see drivers active in the last 60 days, so opening the
      // portal counts as being active.
      if (me) A.rpc('touch_last_active').catch(function () {});
    }).catch(function (err) {
      A.say('#profile-msg', A.clean(err), 'bad');
    });
  }).catch(function (err) {
    // guard() itself failed. Say so rather than leaving a blank page.
    A.tabs();
    A.say('#profile-msg', A.clean(err), 'bad');
  });
})();
