/* United Services marketplace — the Settings tab: alerts on or off, on the
 * phone and by email, the password, and deleting the account.
 *
 * The page never decides what is allowed. Alert addresses are confirmed with a
 * code the server mints, and the password change is made by Supabase. */
(function () {
  'use strict';
  var A = window.USR, sb = A.sb, now = null, wait = null, loaded = false;

  var WHAT = {
    driver: ['Email me when a carrier asks for my CDL details or writes to me',
      'Only if you have been away and would miss it. When a carrier pays for your contact details, we always tell you.'],
    carrier: ['Email me when a driver answers, writes, or fits a saved search',
      'We always ask whether you reached a driver you paid for, because your answer keeps other carriers away from them.'],
    admin: ['Email me when something is waiting for me',
      'Credit orders, calls for help and disputes. With this off, only your phone tells you, if you turn that on below.']
  };

  var GONE = {
    driver: 'Your profile, licence details and messages are removed at once, and companies can no longer see your phone or email here.',
    carrier: 'Your company profile, offers and messages are removed at once. We keep only the record of what was paid.'
  };

  function html(role) {
    return '<div class="card">' +
        '<h2>Notifications</h2>' +
        '<label class="check box"><input type="checkbox" id="s-alerts">' +
          '<span>' + WHAT[role][0] + '<i class="hint">' + WHAT[role][1] + '</i></span></label>' +
        '<div id="s-alerts-msg" role="status"></div>' +
      '</div>' +

      '<div class="card">' +
        '<h2>On this phone or computer</h2>' +
        '<p class="lede" id="s-push-say"></p>' +
        '<div class="btn-row" id="s-push-row">' +
          '<button class="b" id="s-push" type="button" hidden>Turn on notifications</button>' +
          '<button class="b ghost" id="s-install" type="button" hidden>Add to home screen</button>' +
        '</div>' +
        '<div id="s-push-msg" role="status"></div>' +
      '</div>' +

      '<div class="card">' +
        '<h2>Email</h2>' +
        '<dl class="pairs">' +
          '<div><dt>You sign in with</dt><dd id="s-login"></dd></div>' +
          '<div><dt>Alerts go to</dt><dd id="s-to"></dd></div>' +
        '</dl>' +
        '<form id="f-mail" hidden novalidate>' +
          '<label class="field"><span>Send my alerts to</span>' +
            '<input type="email" id="s-mail" autocomplete="email" placeholder="you@company.com"></label>' +
          '<div class="btn-row"><button class="b" id="s-send" type="submit">Email me a code</button>' +
            '<button class="b ghost" id="s-cancel" type="button">Cancel</button></div>' +
        '</form>' +
        '<form id="f-mailcode" hidden novalidate>' +
          '<label class="field"><span>Code from the email</span>' +
            '<input id="s-code" inputmode="numeric" maxlength="6" placeholder="000000" autocomplete="one-time-code"></label>' +
          '<div class="btn-row"><button class="b" id="s-confirm" type="submit">Confirm</button>' +
            '<button class="b ghost" id="s-again" type="button">Use a different email</button></div>' +
        '</form>' +
        '<div id="s-mail-msg" role="status"></div>' +
        '<div class="btn-row" id="s-mail-row">' +
          '<button class="b ghost" id="s-change" type="button">Connect another email</button>' +
          '<button class="b ghost" id="s-clear" type="button" hidden>Disconnect it</button>' +
        '</div>' +
      '</div>' +

      '<div class="card">' +
        '<h2>Change password</h2>' +
        '<form id="f-pass" novalidate>' +
          '<input type="email" id="s-user" autocomplete="username" hidden>' +
          '<label class="field"><span>Current password</span>' +
            '<input type="password" id="s-old" autocomplete="current-password"></label>' +
          '<div class="row c2">' +
            '<label class="field"><span>New password</span>' +
              '<input type="password" id="s-new" autocomplete="new-password" placeholder="At least 8 characters"></label>' +
            '<label class="field"><span>New password again</span>' +
              '<input type="password" id="s-new2" autocomplete="new-password"></label>' +
          '</div>' +
          '<div id="s-pass-msg" role="status"></div>' +
          '<div class="btn-row"><button class="b" id="s-pass-go" type="submit">Change password</button></div>' +
          '<p class="hint">Forgot it? Sign out, then choose “Forgot your password?” on the sign-in page.</p>' +
        '</form>' +
      '</div>' +

      // An operator is removed in the database, not by a button.
      (role === 'admin' ? '' :
      '<div class="card">' +
        '<h2>Delete my account</h2>' +
        '<p class="lede">' + GONE[role] + '</p>' +
        '<form id="f-gone" hidden novalidate>' +
          '<label class="field"><span>Your password</span>' +
            '<input type="password" id="s-gone-pass" autocomplete="current-password"></label>' +
          '<label class="check box"><input type="checkbox" id="s-gone-sure"><span id="s-gone-say">I understand this cannot be undone</span></label>' +
          '<div class="btn-row"><button class="b danger" id="s-gone-go" type="submit">Delete for good</button>' +
            '<button class="b ghost" id="s-gone-no" type="button">Keep my account</button></div>' +
        '</form>' +
        '<div id="s-gone-msg" role="status"></div>' +
        '<div class="btn-row" id="s-gone-row"><button class="b ghost" id="s-gone" type="button">Delete my account</button></div>' +
      '</div>');
  }

  function mail(step) {           // 'show' | 'ask' | 'code'
    A.one('#f-mail').hidden = step !== 'ask';
    A.one('#f-mailcode').hidden = step !== 'code';
    A.one('#s-mail-row').hidden = step !== 'show';
  }

  function paint() {
    A.one('#s-alerts').checked = now.email_alerts;
    A.one('#s-login').textContent = A.one('#s-user').value = now.login_email;
    A.one('#s-to').textContent = now.sends_to;
    A.one('#s-clear').hidden = !now.alert_email;
    A.one('#s-change').textContent = now.alert_email ? 'Use another email' : 'Connect another email';
  }

  function load() {
    return A.rpc('my_settings').then(function (r) {
      now = Array.isArray(r) ? r[0] : r;
      if (!now) throw new Error('Sign in again to see your settings.');
      paint();
    });
  }

  function alerts() {
    var box = this, on = box.checked;
    box.disabled = true;
    A.rpc('set_email_alerts', { p_on: on }).then(function () {
      now.email_alerts = on;
      document.dispatchEvent(new CustomEvent('usr:alerts', { detail: on }));
      A.say('#s-alerts-msg', on ? 'Email alerts are on.' : 'Email alerts are off.', 'ok');
    }).catch(function (e) {
      box.checked = !on;
      A.say('#s-alerts-msg', A.clean(e), 'bad');
    }).then(function () { box.disabled = false; });
  }

  function sendCode(e) {
    e.preventDefault();
    var btn = A.one('#s-send'), to = A.one('#s-mail').value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { A.say('#s-mail-msg', 'Enter an email address.', 'warn'); return; }
    if (to === now.sends_to.toLowerCase()) { A.say('#s-mail-msg', 'Your alerts already go there.', 'warn'); return; }
    A.busy(btn, true);
    A.say('#s-mail-msg', '');
    sb.auth.getSession().then(function (r) {
      return fetch('/api/alert-email', { method: 'POST', body: JSON.stringify({ email: to }),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + r.data.session.access_token } });
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (b) {
        if (!r.ok) throw new Error(b.error || 'We could not send the email. Please try again later.');
      });
    }).then(function () {
      wait = to;
      A.one('#s-code').value = '';
      mail('code');
      A.say('#s-mail-msg', 'We sent a code to ' + to + '. Your alerts move there once you enter it.');
      A.one('#s-code').focus();
    }).catch(function (err) { A.say('#s-mail-msg', A.clean(err), 'bad'); })
      .then(function () { A.busy(btn, false); });
  }

  function confirmCode(e) {
    e.preventDefault();
    var btn = A.one('#s-confirm'), code = A.one('#s-code').value.replace(/\D/g, '');
    if (code.length !== 6) { A.say('#s-mail-msg', 'Enter the 6-digit code from the email.', 'warn'); return; }
    A.busy(btn, true);
    A.rpc('confirm_alert_email', { p_code: code }).then(function (ok) {
      if (!ok) { A.say('#s-mail-msg', 'That code is not right. Check the email and try again.', 'bad'); return null; }
      return load().then(function () {
        mail('show');
        A.say('#s-mail-msg', 'Connected. Your alerts now go to ' + wait + '.', 'ok');
      });
    }).catch(function (err) { A.say('#s-mail-msg', A.clean(err), 'bad'); })
      .then(function () { A.busy(btn, false); });
  }

  function clear() {
    var btn = this;
    A.busy(btn, true);
    A.rpc('clear_alert_email').then(load).then(function () {
      A.say('#s-mail-msg', 'Disconnected. Your alerts now go to ' + now.sends_to + '.', 'ok');
    }).catch(function (err) { A.say('#s-mail-msg', A.clean(err), 'bad'); })
      .then(function () { A.busy(btn, false); paint(); });
  }

  // Signing in again is the check: an unlocked phone is not enough.
  function prove(pass) {
    return sb.auth.signInWithPassword({ email: now.login_email, password: pass }).then(function (r) {
      if (!r.error) return;
      throw r.error.code === 'invalid_credentials' || /invalid login/i.test(r.error.message)
        ? new Error('Your current password is not right.') : r.error;
    });
  }

  function goneAsk(on) {
    A.one('#f-gone').hidden = !on;
    A.one('#s-gone-row').hidden = on;
    A.one('#f-gone').reset();
    A.say('#s-gone-msg', '');
    if (!on) return;
    A.one('#s-gone-pass').focus();
    if (A.profile.role !== 'carrier') return;
    // Paid credits go with the account, so the box they tick says how many.
    sb.from('carriers').select('credits').limit(1).then(function (r) {
      var n = r.data && r.data[0] && r.data[0].credits;
      if (n) A.one('#s-gone-say').textContent = 'I understand this cannot be undone, and I give up my ' + n + ' credits';
    });
  }

  function gone(e) {
    e.preventDefault();
    var btn = A.one('#s-gone-go'), pass = A.one('#s-gone-pass').value;
    if (!pass) { A.say('#s-gone-msg', 'Enter your password.', 'warn'); return; }
    if (!A.one('#s-gone-sure').checked) { A.say('#s-gone-msg', 'Tick the box to say you are sure.', 'warn'); return; }
    A.busy(btn, true);
    A.say('#s-gone-msg', '');
    prove(pass).then(function () {
      return A.unpush().catch(function () {});
    }).then(function () {
      return A.rpc('delete_my_account', { p_lose_credits: /credits/.test(A.one('#s-gone-say').textContent) });
    }).then(function () {
      var out = function () { location.replace('login.html?deleted=1'); };
      return sb.auth.signOut({ scope: 'local' }).then(out, out);
    }).catch(function (err) { A.busy(btn, false); A.say('#s-gone-msg', A.clean(err), 'bad'); });
  }

  function password(e) {
    e.preventDefault();
    var btn = A.one('#s-pass-go'), old = A.one('#s-old').value, a = A.one('#s-new').value, b = A.one('#s-new2').value;
    var bad = !old ? 'Enter your current password.'
            : a.length < 8 ? 'Choose a new password of at least 8 characters.'
            : a !== b ? 'The two new passwords do not match.'
            : a === old ? 'The new password is the same as the current one.' : '';
    if (bad) { A.say('#s-pass-msg', bad, 'warn'); return; }
    A.busy(btn, true);
    A.say('#s-pass-msg', '');
    prove(old).then(function () {
      return sb.auth.updateUser({ password: a, current_password: old });
    }).then(function (r) {
      if (r.error) throw r.error;
      A.one('#f-pass').reset();
      A.one('#s-user').value = now.login_email;
      // Whoever else is signed in with the old password should not stay in.
      return sb.auth.signOut({ scope: 'others' }).then(function (o) { return !o.error; }, function () { return false; });
    }).then(function (others) {
      A.say('#s-pass-msg', 'Password changed.' + (others ? ' Your other devices have been signed out.' : ''), 'ok');
    }).catch(function (err) { A.say('#s-pass-msg', A.clean(err), 'bad'); })
      .then(function () { A.busy(btn, false); });
  }

  /* ── notifications on this device ─────────────────────────── */

  var canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  var install = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault(); install = e;
    if (A.one('#s-install')) A.one('#s-install').hidden = false;
  });

  function mine() {
    if (!canPush) return Promise.resolve(null);
    return navigator.serviceWorker.getRegistration().then(function (r) { return r ? r.pushManager.getSubscription() : null; });
  }
  A.unpush = function () {
    return mine().then(function (s) {
      return s && A.rpc('drop_push', { p_endpoint: s.endpoint }).then(function () { return s.unsubscribe(); });
    });
  };

  function device() {
    var say = A.one('#s-push-say'), btn = A.one('#s-push');
    var ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var app = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    A.one('#s-install').hidden = !install;
    if (!canPush) {
      say.textContent = ios && !app
        ? 'On an iPhone, add this page to your home screen first: tap Share, then “Add to Home Screen”. Open it from there and turn notifications on here.'
        : 'This browser cannot show notifications. Try Chrome, Edge, Firefox or Safari.';
      return Promise.resolve();
    }
    return mine().then(function (s) {
      var on = s && Notification.permission === 'granted';
      say.textContent = on ? 'Notifications are on for this device.'
        : Notification.permission === 'denied' ? 'Notifications are blocked for this site. Allow them in your browser settings, then come back.'
        : 'Get told right away, even when this page is closed. No app store needed.';
      btn.hidden = !on && Notification.permission === 'denied';
      btn.textContent = on ? 'Turn off on this device' : 'Turn on notifications';
      btn.classList.toggle('ghost', !!on);
    });
  }

  function toggle() {
    var btn = this;
    A.say('#s-push-msg', '');
    A.busy(btn, true);
    mine().then(function (s) {
      if (s && Notification.permission === 'granted') return A.unpush();
      return Notification.requestPermission().then(function (p) {
        if (p !== 'granted') throw new Error('Your browser did not allow it.');
        return Promise.all([navigator.serviceWorker.register('sw.js').then(function () { return navigator.serviceWorker.ready; }),
          fetch('/api/push').then(function (r) { return r.json(); })]);
      }).then(function (r) {
        if (!r[1].key) throw new Error(r[1].error || 'Notifications are not ready yet. Try again later.');
        var raw = atob(r[1].key.replace(/-/g, '+').replace(/_/g, '/')), key = Uint8Array.from(raw, function (c) { return c.charCodeAt(0); });
        return r[0].pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      }).then(function (sub) {
        var j = sub.toJSON();
        return A.rpc('save_push', { p_endpoint: sub.endpoint, p_key: j.keys.p256dh, p_auth: j.keys.auth })
          .catch(function (e) { return sub.unsubscribe().then(function () { throw e; }); });
      });
    }).catch(function (e) { A.say('#s-push-msg', A.clean(e), 'bad'); })
      .then(function () { A.busy(btn, false); return device(); });
  }

  // Called by every portal before A.tabs(), so #settings opens on it directly.
  A.settings = function (role) {
    A.one('#panel-settings').innerHTML = html(role);
    A.one('#s-alerts').addEventListener('change', alerts);
    A.one('#s-push').addEventListener('click', toggle);
    A.one('#s-install').addEventListener('click', function () {
      if (!install) return;
      install.prompt();
      install.userChoice.then(function () { install = null; device(); });
    });
    A.one('#s-change').addEventListener('click', function () {
      A.say('#s-mail-msg', ''); A.one('#s-mail').value = ''; mail('ask'); A.one('#s-mail').focus();
    });
    A.one('#s-cancel').addEventListener('click', function () { A.say('#s-mail-msg', ''); mail('show'); });
    A.one('#s-again').addEventListener('click', function () { A.say('#s-mail-msg', ''); mail('ask'); });
    A.one('#s-clear').addEventListener('click', clear);
    A.one('#f-mail').addEventListener('submit', sendCode);
    A.one('#f-mailcode').addEventListener('submit', confirmCode);
    A.one('#f-pass').addEventListener('submit', password);
    if (role !== 'admin') {
      A.one('#s-gone').addEventListener('click', function () { goneAsk(true); });
      A.one('#s-gone-no').addEventListener('click', function () { goneAsk(false); });
      A.one('#f-gone').addEventListener('submit', gone);
    }

    document.addEventListener('usr:tab', function (e) {
      if (e.detail === 'settings') device();
      if (e.detail !== 'settings' || loaded) return;
      loaded = true;
      load().catch(function (err) { loaded = false; A.say('#s-alerts-msg', A.clean(err), 'bad'); });
    });
  };
})();
