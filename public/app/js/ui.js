/* What the driver and company portals share on screen: the menu, the side
 * sheet, questions and notices, the driver card, the truck on its road, and
 * the few things that move. Movement is switched off for anyone whose device
 * asks for less of it. */
(function () {
  'use strict';
  var A = window.USR, art = A.art, esc = A.esc;
  var still = matchMedia('(prefers-reduced-motion: reduce)');
  function make(html) { var d = document.createElement('div'); d.innerHTML = html; return d.firstElementChild; }

  /* ── menu ───────────────────────────────────────────────────
   * Down the side on a computer. On a phone the first four sit at the bottom
   * and the rest are behind More. Items: [id, label, icon, order at the side]. */
  A.nav = function (first, rest) {
    var nav = A.one('#nav');
    function row(list) {
      return list.map(function (x) {
        return '<button class="tab" role="tab" data-panel="' + x[0] + '" aria-selected="false" style="order:' + x[3] + '">' +
          art.icon(x[2]) + '<span>' + x[1] + '</span></button>';
      }).join('');
    }
    nav.innerHTML = '<i class="glide" aria-hidden="true"></i>' + row(first) +
      '<button class="tab more" type="button" id="nav-more" aria-expanded="false" style="order:99">' + art.icon('more') + '<span>More</span></button>' +
      '<div class="rest" id="nav-rest">' + row(rest) + '</div>';

    var more = A.one('#nav-more'), glide = nav.querySelector('.glide');
    function open(on) { nav.classList.toggle('open', on); more.setAttribute('aria-expanded', String(on)); }
    more.addEventListener('click', function (e) { e.stopPropagation(); open(!nav.classList.contains('open')); });
    document.addEventListener('click', function (e) { if (!A.one('#nav-rest').contains(e.target)) open(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') open(false); });

    // One highlight that slides, rather than two that blink.
    function slide() {
      var on = nav.querySelector('.tab[aria-selected="true"]');
      var inRest = on && A.one('#nav-rest').contains(on);
      more.classList.toggle('has', !!inRest);
      if (inRest && getComputedStyle(more).display !== 'none') on = more;
      if (!on) return;
      glide.style.width = on.offsetWidth + 'px'; glide.style.height = on.offsetHeight + 'px';
      glide.style.transform = 'translate(' + on.offsetLeft + 'px,' + on.offsetTop + 'px)';
    }
    document.addEventListener('usr:tab', function () { open(false); slide(); });
    window.addEventListener('resize', slide);
    A.slide = slide;
  };

  // Anything with data-go="tab" is a way to that tab.
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-go]');
    if (b && A.go) { e.preventDefault(); A.shut(); A.go(b.dataset.go); }
  });

  /* ── sheet, questions, notices ──────────────────────────────── */

  var sheet = null;
  A.sheet = function (title, html) {
    if (!sheet) {
      sheet = make('<dialog class="sheet" id="sheet" aria-labelledby="sheet-h"><div class="sheet-h"><h2 id="sheet-h"></h2>' +
        '<button class="x" type="button" aria-label="Close">' + art.icon('close') + '</button></div><div class="sheet-b" id="sheet-b"></div></dialog>');
      document.body.appendChild(sheet);
      sheet.querySelector('.x').addEventListener('click', A.shut);
      sheet.addEventListener('click', function (e) { if (e.target === sheet) A.shut(); });
      sheet.addEventListener('close', function () { sheet.dataset.on = ''; });
    }
    A.one('#sheet-h').textContent = title;
    var b = A.one('#sheet-b'); b.innerHTML = html;
    if (!sheet.open) { sheet.showModal(); b.scrollTop = 0; }
    return b;
  };
  A.shut = function () { if (sheet && sheet.open) sheet.close(); };
  A.sheetOn = function (key) { if (key !== undefined && sheet) sheet.dataset.on = key; return sheet && sheet.open ? sheet.dataset.on : ''; };

  // A question in the page's own style. Resolves true or false. With a note
  // field, yes resolves to what they typed, which can be empty.
  A.ask = function (q) {
    return new Promise(function (done) {
      var d = make('<dialog class="ask" id="ask" aria-labelledby="ask-h"><h2 id="ask-h">' + esc(q.title) + '</h2>' +
        q.text.map(function (t) { return '<p>' + esc(t) + '</p>'; }).join('') +
        (q.note ? '<label class="field"><span>' + esc(q.note) + '</span><textarea id="ask-note" rows="2" maxlength="500"></textarea></label>' : '') +
        '<div class="btn-row"><button class="b" id="ask-yes" type="button">' + esc(q.yes) + '</button>' +
        '<button class="b ghost" id="ask-no" type="button">Cancel</button></div></dialog>');
      var said = false;
      document.body.appendChild(d);
      d.querySelector('#ask-yes').addEventListener('click', function () { said = q.note ? d.querySelector('#ask-note').value.trim() : true; d.close(); });
      d.querySelector('#ask-no').addEventListener('click', function () { d.close(); });
      d.addEventListener('close', function () { d.remove(); done(said); });
      d.showModal();
    });
  };

  // A dialog covers the page, so notices live inside whichever is on top.
  A.toast = function (msg, bad) {
    var host = A.one('#toasts') || make('<div id="toasts" role="status" aria-live="polite"></div>');
    var top = A.all('dialog[open]').pop() || document.body;
    if (host.parentNode !== top) top.appendChild(host);
    var t = make('<div class="toast' + (bad ? ' bad' : '') + '">' + esc(msg) + '</div>');
    host.appendChild(t);
    setTimeout(function () { t.classList.add('off'); setTimeout(function () { t.remove(); }, 400); }, 4200 + msg.length * 35);
  };

  /* ── things that move ───────────────────────────────────────── */

  A.count = function (el, n) {
    if (!el) return;
    var from = Number(el.dataset.n || 0), t0 = 0;
    el.dataset.n = n;
    if (still.matches || from === n) { el.textContent = n; return; }
    requestAnimationFrame(function tick(t) {
      if (el.dataset.n !== String(n)) return;           // a newer number took over
      t0 = t0 || t; var k = Math.min(1, (t - t0) / 700);
      el.textContent = Math.round(from + (n - from) * (1 - Math.pow(1 - k, 3)));
      if (k < 1) requestAnimationFrame(tick);
    });
  };

  // Digits roll into place like an odometer, then turn into ordinary text that
  // can be copied. The real number is there for a screen reader from the start.
  A.roll = function (el, text) {
    text = String(text);
    if (!el || still.matches) { if (el) el.textContent = text; return; }
    var i = 0;
    el.innerHTML = '<span class="sr">' + esc(text) + '</span><span class="odo" aria-hidden="true">' + text.split('').map(function (c) {
      return /\d/.test(c) ? '<i style="--d:' + c + ';--w:' + (i++ * 70) + 'ms"><b>0<br>1<br>2<br>3<br>4<br>5<br>6<br>7<br>8<br>9<br>0<br>1<br>2<br>3<br>4<br>5<br>6<br>7<br>8<br>9</b></i>' : esc(c);
    }).join('') + '</span>';
    el.offsetWidth;                                       // so the start is painted
    el.querySelector('.odo').classList.add('go');
    setTimeout(function () { el.textContent = text; }, 1250 + i * 70);
  };

  // A ring that has run down to `left` (0 to 1).
  A.ring = function (left, label, cls) {
    left = Math.max(0, Math.min(1, left));
    return '<span class="ring ' + (cls || '') + '"><svg viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="19"/>' +
      '<circle class="v" cx="22" cy="22" r="19" pathLength="100" style="--v:' + (left * 100).toFixed(1) + '"/></svg><b>' + label + '</b></span>';
  };
  A.fit = function (f) { return A.ring(f.score / 10, f.score + '<small>/10</small>', 'fit'); };

  // The truck on its road, always rolling. Call again with another number and it
  // drives on to there.
  A.road = function (host, pct, kind) {
    if (!host) return;
    var r = host.querySelector('.road');
    if (!r) {
      host.innerHTML = '<div class="road"><i class="posts"></i><i class="flag"></i><span class="rig"></span><i class="tar"></i><i class="lane"></i></div>';
      r = host.querySelector('.road');
    }
    var rig = r.querySelector('.rig');
    if (rig.dataset.kind !== String(kind)) { rig.innerHTML = art.truck(kind); rig.dataset.kind = String(kind); }
    if (r.dataset.pct === String(pct)) return;
    r.dataset.pct = pct;
    requestAnimationFrame(function () { r.style.setProperty('--at', pct / 100); });
    r.classList.toggle('there', pct >= 100);
  };

  A.stamp = function (text, land) { return '<span class="stamp' + (land ? ' land' : '') + '">' + esc(text) + '</span>'; };

  /* ── no phone numbers where the other side reads for free ───── */

  // The same rule as public.has_contact in the database, which has the last
  // word. Here it only says so while the person is still typing.
  var DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
  A.contact = function (text) {
    var w = String(text || '').toLowerCase();
    if (/[a-z0-9._%+-]+\s*(@|[(\[]\s*at\s*[)\]])\s*[a-z0-9-]+\s*(\.|[(\[]\s*dot\s*[)\]]|\sdot\s)\s*[a-z]/.test(w) ||
        /(https?:|www\.|\b(t|wa)\.me\b|\bdot\s*com\b|[a-z0-9-]{2,}\.(com|net|org|info|biz|io)\b)/.test(w) ||
        /(^|[^a-z0-9])@[a-z][a-z0-9._]{2,}/.test(w) ||
        /\b(gmail|yahoo|hotmail|icloud|whats\s?app|telegram|viber|wechat|facebook|instagram|snapchat|tiktok)\b/.test(w) ||
        /\b(call|text|dial|phone|ring|message|email)\s+(us|me)\b/.test(w)) return true;
    var t = w.replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); }).replace(/_/g, ' ');
    DIGITS.forEach(function (d, i) { t = t.split(d).join(i); });
    t = t.replace(/\boh?(?=[\s.-]*\d)/g, '0');
    for (var i = 0; i < 3; i++) t = t.replace(/(\d)o/g, '$10');
    t = t.replace(/\d{1,3}(,\d{3})*,\d00\b/g, 'n').replace(/\b\d{1,4}[05]0\s*-\s*\$?\d{1,4}[05]0\b/g, 'n');
    if (/\d{3}[^a-z0-9$\/%]{0,4}\d{3}[^a-z0-9$\/%]{0,4}\d{4}/.test(t) || /(\d[^a-z0-9$\/%]{1,3}){6}\d(?!\d)/.test(t) ||
        /\b(\d\d[\s.-]{1,3}){4}\d\d\b/.test(t)) return true;
    return (t.replace(/\b20[0-3]\d\b|\d?\.\d{1,3}\b/g, 'n').match(/\d(?:[\s.()+*~|-]{0,3}\d){9,}/g) || []).some(function (m) {
      var d = m.replace(/\D/g, '');
      return d.length === 10 || /^1\d{10}$/.test(d);
    });
  };

  // Watches fields and says what is wrong under each. rules: { '#id': message };
  // the ones in `plain` (a name, a city) refuse any digit too. Returns a
  // function that gives the first bad field, so a form can stop there.
  A.watch = function (rules, plain) {
    function bad(id) {
      var v = A.one(id).value;
      return A.contact(v) || ((plain || []).indexOf(id) !== -1 && /[0-9@:\/]/.test(v));
    }
    function mark(id) {
      var el = A.one(id), b = bad(id), no = el.nextElementSibling;
      if (!no || no.className !== 'no') {
        el.insertAdjacentHTML('afterend', '<i class="no" role="alert"></i>');
        no = el.nextElementSibling;
      }
      no.textContent = b ? rules[id] : '';
      el.setAttribute('aria-invalid', b);
    }
    Object.keys(rules).forEach(function (id) { A.one(id).addEventListener('input', function () { mark(id); }); });
    return function () {
      var id = Object.keys(rules).filter(bad)[0];
      if (!id) return null;
      mark(id);
      return { el: A.one(id), why: rules[id] };
    };
  };

  // The same card without what would be refused, so a preview never shows it.
  A.free = function (o) {
    var c = Object.assign({}, o);
    ['about', 'truck', 'pay', 'home_time', 'desired_pay', 'city', 'first_name'].forEach(function (k) {
      if (c[k] && (A.contact(c[k]) || (/^(city|first_name)$/.test(k) && /[0-9@:\/]/.test(c[k])))) c[k] = null;
    });
    return c;
  };

  // A company the way it is written on its truck door.
  A.door = function (c, land) {
    return '<div class="door"><b>' + esc(c.legal_name) + '</b>' +
      '<span>' + esc([c.city, c.state].filter(Boolean).join(', ')) + '</span>' +
      '<span class="no">USDOT ' + esc(c.usdot) + '</span>' + (c.verified ? A.stamp('Verified', land) : '') + '</div>';
  };

  A.empty = function (pic, title, text, label, go) {
    return '<div class="empty">' + art.pic(pic) + '<h3>' + esc(title) + '</h3><p>' + esc(text) + '</p>' +
      (label ? '<button class="b" type="button" data-go="' + go + '">' + esc(label) + '</button>' : '') + '</div>';
  };

  A.hello = function () {
    var h = new Date().getHours();
    return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  };

  // The start screen's one next thing, and the list of what happened.
  A.next = function (s) {
    return '<div class="next"><span class="ico">' + art.icon(s.icon) + '</span><div><small>Next step</small><h2>' + esc(s.title) + '</h2><p>' + esc(s.text) + '</p></div>' +
      '<button class="b" type="button" data-go="' + s.go + '">' + esc(s.label) + '</button></div>';
  };
  A.news = function (list) {
    if (!list.length) return '<p class="hint">Nothing new yet. What happens with your account shows here.</p>';
    return '<ul class="news">' + list.sort(function (a, b) { return new Date(b.at) - new Date(a.at); }).slice(0, 6).map(function (n) {
      return '<li><button type="button" data-go="' + n.go + '">' + art.icon(n.icon) + '<span>' + esc(n.text) + '</span><time>' + esc(A.ago(n.at)) + '</time></button></li>';
    }).join('') + '</ul>';
  };

  // Tell the other side's phone now rather than at the next five-minute timer.
  A.nudge = function () {
    A.sb.auth.getSession().then(function (s) {
      var t = s.data && s.data.session && s.data.session.access_token;
      return t && fetch('/api/push', { method: 'POST', headers: { Authorization: 'Bearer ' + t } });
    }).catch(function () { /* the timer sends it */ });
  };

  /* ── a driver, laid out like a licence ──────────────────────────
   * What a carrier sees. The driver's own preview uses the same function, so it
   * cannot promise something different. */
  A.when = function (d) {
    if (d.availability === 'looking') return 'Just looking';
    if (d.availability === 'now') return 'Ready now';
    var on = d.available_from;
    return !on ? '' : new Date(on + 'T00:00:00') <= new Date() ? 'Ready now' : A.date(on);
  };
  A.driverCard = function (d, labels, fit) {
    var name = [d.first_name, d.last_name].filter(Boolean).join(' ');
    var where = [d.city, d.state].filter(Boolean).join(', ');
    var cats = (d.categories && d.categories.length ? d.categories : d.category ? [d.category] : [])
      .map(function (c) { return labels[c] || A.title(c); });
    var years = d.exp_months != null ? d.exp_months / 12 : Number(d.years_exp) || 0, bars = '';
    for (var i = 0; i < 10; i++) bars += '<i' + (years >= i + 1 || (i === 0 && years > 0) ? ' class="on"' : '') + '></i>';
    var fresh = d.published_at && Date.now() - new Date(d.published_at) < 7 * 864e5;

    function fact(label, v) { return v ? '<div><dt>' + label + '</dt><dd>' + esc(v) + '</dd></div>' : ''; }
    function tags(list, c) { return (list || []).map(function (t) { return '<span class="tag ' + c + '">' + esc(t) + '</span>'; }).join(''); }
    function group(label, list, c) { return list && list.length ? '<div><dt>' + label + '</dt><dd>' + tags(list, c) + '</dd></div>' : ''; }
    function strip(right) {
      return '<div class="lic-h"><b>Class A</b><span>Commercial driver</span>' + right +
        '<button type="button" class="turn" data-turn aria-label="Turn the card over">' + art.icon('turn') + '</button></div>';
    }
    return '<div class="lic"><div class="turner">' +
      '<div class="face">' + strip(fresh ? '<em>New</em>' : '') +
        '<div class="lic-b"><div class="lic-id">' + (art.state(d.state) || '<svg class="shape" viewBox="0 0 24 24" aria-hidden="true"></svg>') +
            '<strong>' + esc(String(d.state || '').toUpperCase()) + '</strong></div>' +
          '<div class="lic-who"><h3>' + esc(name || 'Class A driver') + '</h3><p>' + esc(where || 'Location not given') + ' · CDL-A</p>' +
            '<div class="yrs"><span>' + esc(A.exp(d)) + '</span><div aria-hidden="true">' + bars + '</div></div></div>' +
          (fit ? A.fit(fit) : '') + '</div>' +
        '<dl class="facts">' + fact('Pay wanted', d.desired_pay) + fact('Can start', A.when(d)) + fact('Last active', d.last_active_at && A.ago(d.last_active_at)) + '</dl>' +
        '<div class="lic-f"><div>' + tags(cats, 'cat') + ((d.endorsements || []).length ? A.stamp(d.endorsements[0]) : '') + '</div>' +
          art.truck((d.equipment || [])[0]) + '</div>' +
      '</div>' +
      '<div class="face back" inert>' + strip('') +
        '<dl class="groups">' + group('Category', cats, 'cat') + group('Equipment', d.equipment, 'eq') +
          group('Routes', d.routes, 'rt') + group('Endorsement', d.endorsements, 'rt') +
          (fit ? '<div><dt>Your offer</dt><dd>' + (fit.no.length ? tags(fit.no, 'miss') : '<span class="tag cat">Everything fits</span>') + '</dd></div>' : '') +
        '</dl></div>' +
    '</div></div>';
  };
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-turn]');
    if (!b) return;
    var c = b.closest('.lic'), on = c.classList.toggle('turned'), f = c.querySelectorAll('.face');
    f[0].inert = on; f[1].inert = !on;
    f[on ? 1 : 0].querySelector('[data-turn]').focus({ preventScroll: true });
    var id = b.closest('[data-driver]');
    if (on && id) document.dispatchEvent(new CustomEvent('usr:looked', { detail: id.dataset.driver }));
  });

  /* ── a job offer, and the company behind it ─────────────────── */

  A.years = function (m) { return !m ? 'No experience needed' : m < 12 ? m + '+ months' : Math.round(m / 1.2) / 10 + '+ years'; };
  A.rig = function (o) { return [o.truck_year, o.truck].filter(Boolean).join(' '); };
  A.offerFacts = function (o) {
    return '<dl class="facts">' + [['Pay', o.pay], ['Home time', o.home_time], ['Truck', A.rig(o)], ['Experience', A.years(o.min_exp_months)]].map(function (f) {
      return f[1] ? '<div><dt>' + f[0] + '</dt><dd>' + esc(f[1]) + '</dd></div>' : ''; }).join('') + '</dl>';
  };
  A.offerTags = function (o, label) {
    return '<div class="tags"><span class="tag cat">' + esc(label) + '</span><span class="tag eq">' + esc(o.equipment) + '</span><span class="tag rt">' + esc(o.route) + '</span>' +
      '<span class="tag rt">' + esc(o.states && o.states.length ? 'Hires in ' + o.states.join(', ') : 'Hires anywhere') + '</span>' +
      (o.accepts_sap ? '<span class="tag rt">SAP welcome</span>' : '') + (o.hazmat ? '<span class="tag rt">Hazmat needed</span>' : '') + '</div>';
  };
  A.companyCard = function (c, labels) {
    function g(label, list) { return list && list.length ? '<div><dt>' + label + '</dt><dd>' + list.map(function (t) { return '<span class="tag rt">' + esc(t) + '</span>'; }).join('') + '</dd></div>' : ''; }
    function f(label, v) { return v ? '<div><dt>' + label + '</dt><dd>' + esc(v) + '</dd></div>' : ''; }
    return A.door(c) + (c.verified ? '' : '<div class="note warn"><b>Not verified.</b> We could not confirm that this account controls the address FMCSA has on file. Look the company up on SAFER before you share anything.</div>') +
      (c.about ? '<p class="about">' + esc(c.about) + '</p>' : '') +
      '<dl class="facts">' + f('Pay', c.pay) + f('Home time', c.home_time) + f('Truck you get', A.rig(c)) + f('Fleet', c.fleet_size && c.fleet_size + (c.fleet_size === 1 ? ' truck' : ' trucks')) + '</dl>' +
      '<dl class="groups">' + g('Looking for', (c.categories || []).map(function (k) { return labels[k] || A.title(k); })) + g('Equipment', c.equipment) + g('Routes', c.routes) +
        g('Hires in', c.hiring_states && c.hiring_states.length ? c.hiring_states : null) + g('Benefits', c.benefits) + '</dl>' +
      (c.dba_name && c.dba_name !== c.legal_name ? '<p class="hint">Also known as ' + esc(c.dba_name) + '.</p>' : '');
  };

  // "oh, PA" as typed. Null when something in it is not a state.
  A.stateList = function (text) {
    var l = String(text || '').toUpperCase().split(/[\s,;]+/).filter(Boolean);
    return l.every(function (s) { return art.STATES[s]; }) ? l.filter(function (s, i) { return l.indexOf(s) === i; }) : null;
  };
})();
