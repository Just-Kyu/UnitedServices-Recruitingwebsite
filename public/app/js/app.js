/* United Services marketplace — shared app runtime.
 *
 * Auth, routing by role, and the small helpers every screen needs.
 * Every privileged read goes through an RPC defined in marketplace-schema.sql,
 * never a direct table select — the tier rules live in Postgres, and the
 * browser is assumed hostile.
 */
(function () {
  'use strict';

  var C = window.USR_CONFIG || {};
  // config.js has already made one. Two clients share one stored session and
  // both renew it; the second renewal uses a spent token, and the person is
  // signed out for no reason they can see.
  var sb = window.usrSupabase || window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });

  var A = window.USR = {
    sb: sb,
    user: null,
    profile: null,

    /* ── plumbing ─────────────────────────────────────────────── */

    // Postgres raises an exception for every rule violation, so the message is
    // the useful part. Strip the SQLSTATE noise before showing it to a human.
    clean: function (e) {
      if (A.offline(e)) return A.OFFLINE;
      var m = (e && (e.message || e.error_description || e.msg)) || String(e || 'Something went wrong');
      return m.replace(/^[A-Z0-9]{5}:\s*/, '')
              .replace(/^(ERROR|error):\s*/, '')
              .replace(/\s*CONTEXT:[\s\S]*$/, '')
              .trim();
    },

    // The request never arrived: no internet, or a provider that blocks us.
    // Each browser words it differently.
    offline: function (e) {
      return /failed to fetch|networkerror|load failed|network connection was lost/i.test((e && e.message) || '');
    },
    OFFLINE: 'Your connection could not reach our website. Check your internet, or turn your VPN on, then try again.',

    rpc: function (fn, args) {
      return sb.rpc(fn, args || {}).then(function (r) {
        if (r.error) throw r.error;
        return r.data;
      });
    },

    esc: function (s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
    },

    one: function (s, r) { return (r || document).querySelector(s); },
    all: function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); },

    /* ── formatting ───────────────────────────────────────────── */

    ago: function (ts) {
      if (!ts) return '—';
      var s = Math.floor((Date.now() - new Date(ts).getTime()) / 1000);
      if (s < 90) return 'just now';
      var m = Math.floor(s / 60);  if (m < 60) return m + ' min ago';
      var h = Math.floor(m / 60);  if (h < 24) return h + (h === 1 ? ' hour ago' : ' hours ago');
      var d = Math.floor(h / 24);  if (d < 30) return d + (d === 1 ? ' day ago' : ' days ago');
      var mo = Math.floor(d / 30); return mo + (mo === 1 ? ' month ago' : ' months ago');
    },

    // Time remaining, for the 48-hour confirmation window.
    until: function (ts) {
      if (!ts) return '';
      var s = Math.floor((new Date(ts).getTime() - Date.now()) / 1000);
      if (s <= 0) return 'expired';
      var h = Math.floor(s / 3600);
      if (h >= 24) { var d = Math.floor(h / 24); return d + (d === 1 ? ' day' : ' days') + ' left'; }
      if (h >= 1) return h + (h === 1 ? ' hour' : ' hours') + ' left';
      return Math.max(1, Math.floor(s / 60)) + ' min left';
    },

    date: function (d) {
      if (!d) return '—';
      return new Date(d + 'T00:00:00').toLocaleDateString('en-US',
        { year: 'numeric', month: 'short', day: 'numeric' });
    },

    // "1 yr 2 mo". Falls back to years for a row that has no months.
    exp: function (d) {
      var m = d.exp_months != null ? d.exp_months
            : d.years_exp != null ? Math.round(d.years_exp * 12) : null;
      if (m == null) return '—';
      if (!m) return 'No experience';
      return [m >= 12 ? Math.floor(m / 12) + ' yr' : '', m % 12 ? m % 12 + ' mo' : ''].filter(Boolean).join(' ');
    },

    // One driver as a carrier sees them. The driver's own preview uses the
    // same function, so it cannot promise something different.
    driverCard: function (d, labels) {
      var name  = [d.first_name, d.last_name].filter(Boolean).join(' ');
      var where = [d.city, d.state].filter(Boolean).join(', ');
      var cats  = (d.categories && d.categories.length ? d.categories : d.category ? [d.category] : [])
        .map(function (c) { return labels[c] || A.title(c); });
      var start = !d.available_from ? '' :
        new Date(d.available_from + 'T00:00:00') <= new Date() ? 'Now' : A.date(d.available_from);

      function fact(label, v) {
        return v ? '<div><dt>' + label + '</dt><dd>' + A.esc(v) + '</dd></div>' : '';
      }
      function group(label, list, c) {
        return list && list.length ? '<div><dt>' + label + '</dt><dd>' + list.map(function (t) {
          return '<span class="tag ' + c + '">' + A.esc(t) + '</span>';
        }).join('') + '</dd></div>' : '';
      }
      return '<div class="dc-head">' +
          '<span class="avatar" aria-hidden="true">' + (name
            ? A.esc((d.first_name || '').charAt(0) + (d.last_name || '').charAt(0))
            : '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.8"/><path d="M4.5 20.5c.8-4 3.8-6 7.5-6s6.7 2 7.5 6"/></svg>') + '</span>' +
          '<div><h3>' + A.esc(name || 'Class A driver') + '</h3>' +
          '<p>' + A.esc(where || 'Location not given') + ' · CDL-A</p></div>' +
        '</div>' +
        '<dl class="facts">' +
          fact('Experience', A.exp(d)) + fact('Pay wanted', d.desired_pay) +
          fact('Can start', start) + fact('Last active', d.last_active_at && A.ago(d.last_active_at)) +
        '</dl>' +
        '<dl class="groups">' +
          group('Category', cats, 'cat') + group('Equipment', d.equipment, 'eq') +
          group('Routes', d.routes, 'rt') + group('Endorsement', d.endorsements, 'rt') +
        '</dl>';
    },

    title: function (s) {
      return String(s || '').replace(/_/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); });
    },

    /* ── button state ─────────────────────────────────────────── */

    busy: function (btn, on, label) {
      if (!btn) return;
      if (on) {
        btn.dataset.label = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = '<span class="spin"></span>' + (label ? ' ' + A.esc(label) : '');
      } else {
        btn.disabled = false;
        if (btn.dataset.label) btn.innerHTML = btn.dataset.label;
      }
    },

    // Inline status line under a form.
    say: function (sel, msg, kind) {
      var n = typeof sel === 'string' ? A.one(sel) : sel;
      if (!n) return;
      if (!msg) { n.innerHTML = ''; return; }
      n.innerHTML = '<div class="note ' + (kind || '') + '">' + A.esc(msg) + '</div>';
    },

    /* ── session ──────────────────────────────────────────────── */

    signOut: function () {
      return sb.auth.signOut().then(function () { location.href = 'login.html'; });
    },

    // Resolves with {user, profile}. Redirects to login when signed out, and
    // to the matching portal when the role is not the one this page serves.
    guard: function (want) {
      return sb.auth.getSession().then(function (r) {
        var s = r.data && r.data.session;
        if (!s) {
          location.replace('login.html?next=' + encodeURIComponent(location.pathname.split('/').pop()));
          return null;
        }
        A.user = s.user;
        return sb.from('profiles').select('id, role').eq('id', s.user.id).maybeSingle();
      }).then(function (r) {
        if (!r) return null;
        if (r.error) throw r.error;
        A.profile = r.data;

        // Signed in but no profile row: the role picker never completed.
        if (!A.profile) { location.replace('login.html?finish=1'); return null; }

        if (want && A.profile.role !== want) {
          location.replace(A.home(A.profile.role));
          return null;
        }
        return { user: A.user, profile: A.profile };
      });
    },

    home: function (role) {
      return role === 'carrier' ? 'carrier.html'
           : role === 'admin'   ? 'admin.html'
           : 'driver.html';
    },

    // Shared app bar: identity and sign-out in one place.
    bar: function (label) {
      var host = A.one('#app-bar-who');
      if (!host) return;
      var name = (A.user && A.user.email) || '';
      host.innerHTML =
        (label ? '<span class="tag">' + A.esc(label) + '</span>' : '') +
        '<b>' + A.esc(name) + '</b>' +
        '<button class="b ghost sm" id="app-signout">Sign out</button>';
      A.one('#app-signout').addEventListener('click', A.signOut);
    },

    // Tab strip to panel switching, with the hash kept in sync so a reload or
    // a shared link lands on the same tab.
    tabs: function () {
      var tabs = A.all('.tab');
      function show(id, push) {
        tabs.forEach(function (t) {
          t.setAttribute('aria-selected', t.dataset.panel === id ? 'true' : 'false');
          // On a phone the strip is wider than the screen.
          if (t.dataset.panel === id) t.parentNode.scrollLeft = t.offsetLeft - (t.parentNode.clientWidth - t.offsetWidth) / 2;
        });
        A.all('.panel').forEach(function (p) { p.classList.toggle('is-on', p.id === 'panel-' + id); });
        if (push) history.replaceState(null, '', '#' + id);
        document.dispatchEvent(new CustomEvent('usr:tab', { detail: id }));
      }
      tabs.forEach(function (t) {
        t.addEventListener('click', function () { show(t.dataset.panel, true); });
      });
      function asked() {
        var want = location.hash.replace('#', '');
        return tabs.some(function (t) { return t.dataset.panel === want; }) ? want : null;
      }
      show(asked() || (tabs[0] && tabs[0].dataset.panel), false);
      window.addEventListener('hashchange', function () { if (asked()) show(asked(), false); });
      return show;
    },

    // Count badge on a tab.
    pip: function (panel, n) {
      var t = A.all('.tab').filter(function (x) { return x.dataset.panel === panel; })[0];
      if (!t) return;
      var p = t.querySelector('.pip');
      if (!n) { if (p) p.remove(); return; }
      if (!p) { p = document.createElement('span'); p.className = 'pip'; t.appendChild(p); }
      p.textContent = n;
    }
  };
})();
