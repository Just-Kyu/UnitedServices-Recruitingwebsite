/* United Services — Available offers board (for drivers)
 *
 * Reads the public offers table from Supabase and renders each
 * row as a card. Filters: equipment, hire count. No contact info ever
 * surfaces here — drivers route through the admin via apply.html.
 */
(function () {
  'use strict';
  var grid = document.getElementById('offers-grid');
  if (!grid) return;

  var EQ = [
    ['all', 'All equipment'],
    ['Dry Van', 'Dry Van'],
    ['Flatbed', 'Flatbed'],
    ['Reefer', 'Reefer'],
    ['Step Deck', 'Step Deck'],
    ['Tanker', 'Tanker'],
    ['Power Only', 'Power Only'],
    ['Car Hauler', 'Car Hauler'],
    ['Mixed fleet', 'Mixed fleet']
  ];
  var ROUTE = [
    ['all', 'Any route'],
    ['OTR', 'OTR'],
    ['Regional', 'Regional'],
    ['Local', 'Local'],
    ['Dedicated', 'Dedicated']
  ];

  var state = { eq: 'all', route: 'all' };
  var offers = [];

  function buildRow(label, opts, key) {
    var row = document.createElement('div'); row.className = 'filter-row';
    var l = document.createElement('span'); l.className = 'fl-label'; l.textContent = label; row.appendChild(l);
    opts.forEach(function (o) {
      var b = document.createElement('button');
      b.className = 'fchip' + (state[key] === o[0] ? ' on' : '');
      b.type = 'button';
      b.textContent = o[1];
      b.setAttribute('data-v', o[0]);
      b.addEventListener('click', function () {
        state[key] = o[0];
        row.querySelectorAll('.fchip').forEach(function (c) { c.classList.toggle('on', c.getAttribute('data-v') === o[0]); });
        render();
      });
      row.appendChild(b);
    });
    return row;
  }

  var filtersEl = document.getElementById('filters');
  if (filtersEl) {
    filtersEl.appendChild(buildRow('Equipment', EQ, 'eq'));
    filtersEl.appendChild(buildRow('Route', ROUTE, 'route'));
  }

  var truckIco = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 17h4V5H2v12h3"/><polyline points="14 8 18 8 22 12 22 17 14 17"/><circle cx="7" cy="17" r="2"/><circle cx="17" cy="17" r="2"/></svg>';
  var arrowIco = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';

  // An offer can cover several trailer types and several route types, so the
  // list columns win when they are there and the old single columns are the
  // fallback for rows written before the change.
  function listOf(o, key) {
    var many = o[key + '_list'];
    if (Array.isArray(many) && many.length) return many;
    return o[key] ? [o[key]] : [];
  }
  function match(o) {
    return (state.eq === 'all' || listOf(o, 'equipment').indexOf(state.eq) !== -1) &&
           (state.route === 'all' || listOf(o, 'route').indexOf(state.route) !== -1);
  }

  function num(v) { return (v === null || v === undefined || v === '') ? null : Number(v); }
  function money(n) { return '$' + Number(n).toLocaleString(); }
  function rateText(o) {
    var lo = num(o.rpm_min), hi = num(o.rpm_max);
    if (lo == null && hi == null) return '';
    if (lo != null && hi != null && lo !== hi) return '$' + lo.toFixed(2) + '–$' + hi.toFixed(2) + ' / mi';
    return '$' + Number(lo != null ? lo : hi).toFixed(2) + ' / mi';
  }
  function grossText(o) {
    var lo = num(o.gross_min), hi = num(o.gross_max);
    if (lo == null && hi == null) return '';
    if (lo != null && hi != null && lo !== hi) return money(lo) + '–' + money(hi) + ' / wk';
    return money(lo != null ? lo : hi) + ' / wk';
  }

  function postedAgo(iso) {
    if (!iso) return '';
    var t = (Date.parse(iso) || 0);
    if (!t) return '';
    var days = Math.floor((Date.now() - t) / 86400000);
    if (days < 1) return 'Posted today';
    if (days === 1) return 'Posted yesterday';
    if (days < 7) return 'Posted ' + days + ' days ago';
    if (days < 30) return 'Posted ' + Math.floor(days / 7) + ' wk ago';
    return 'Posted ' + Math.floor(days / 30) + ' mo ago';
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function render() {
    var list = offers.filter(match);
    var countEl = document.getElementById('board-count');
    if (countEl && window.USR && window.USR.animateCount) window.USR.animateCount(countEl, list.length, 500);
    else if (countEl) countEl.textContent = list.length;

    // Nothing posted at all: a count of 0 and filters for nothing help no one.
    document.querySelectorAll('.board-bar, #filters').forEach(function (el) {
      el.style.display = offers.length ? '' : 'none';
    });
    if (!offers.length) {
      grid.innerHTML = '<div class="board-empty"><div class="t">No openings are posted right now</div><div><a href="apply.html" style="text-decoration:underline">Tell us what you\'re looking for</a> and we\'ll call when one fits.</div></div>';
      return;
    }
    if (!list.length) {
      grid.innerHTML = '<div class="board-empty"><div class="t">No offers match those filters</div><div>Try widening the equipment range — new offers post throughout the week.</div></div>';
      return;
    }
    grid.innerHTML = list.map(function (o) {
      var eqList = listOf(o, 'equipment'), rtList = listOf(o, 'route');
      var loc = [o.location, rtList.join(' · ')].filter(Boolean).map(escapeHtml).join(' · ') || postedAgo(o.created_at);
      var isOO = o.offer_type === 'owner_operator';
      // Offers saved before the database trigger existed can still hold a tag
      // that screens on sex or age. The admin flags them for removal; until
      // someone clears them, they are not rendered.
      var chips = window.usrSafeTags(o.tags);
      if (o.offer_type) chips.unshift(isOO ? 'Owner operator' : 'Company driver');
      if (!chips.length) chips = eqList.slice();
      var tags = chips.map(function (t) { return '<span>' + escapeHtml(t) + '</span>'; }).join('');
      function line(lab, val, hi) {
        return val ? '<div class="dc-line"><span class="lab">' + lab + '</span><span class="val"' +
          (hi ? ' style="color:var(--steel-hi)"' : '') + '>' + escapeHtml(val) + '</span></div>' : '';
      }
      var pay = line('Pay', o.pay, true);
      var rate = line('Rate', rateText(o), true);
      var gross = isOO ? line('Gross', grossText(o), true) : '';
      var eqLine = line('Equipment', eqList.join(', '));
      var homeLine = line('Home time', o.home_time);
      var badge = o.badge ? '<span class="pill live"><span class="dot"></span>' + escapeHtml(o.badge) + '</span>' : '<span class="pill"><span class="dot"></span>Verified</span>';
      // The carrier's own logo when there is one, the generic rig when there
      // is not. Logos are rendered as a white silhouette on black, the same
      // treatment the partner strip uses, so a light logo and a dark logo are
      // both legible on the same card.
      var avatar = o.logo_url
        ? '<div class="dc-avatar has-logo"><img src="' + escapeHtml(o.logo_url) + '" alt="" loading="lazy"></div>'
        : '<div class="dc-avatar">' + truckIco + '</div>';
      return '<div class="card driver-card edge-top">' +
        '<div class="dc-top">' + avatar +
          '<div><div class="dc-id">' + escapeHtml(o.company || 'Verified carrier') + '</div>' +
          '<div class="dc-loc">' + loc + '</div></div></div>' +
        '<div class="dc-meta">' + pay + rate + gross + eqLine + homeLine + '</div>' +
        (tags ? '<div class="dc-tags">' + tags + '</div>' : '') +
        (o.notes ? '<div class="dc-notes" style="font-size:13px;line-height:1.55;color:var(--silver-txt);margin-bottom:16px;">' + escapeHtml(o.notes) + '</div>' : '') +
        '<div class="dc-foot">' + badge +
          '<a href="apply.html">Apply via US' + arrowIco + '</a></div>' +
      '</div>';
    }).join('');
  }

  function loading() {
    grid.innerHTML = '<div class="board-empty"><div class="t">Loading offers…</div><div>Pulling the live board.</div></div>';
  }
  function failed() {
    grid.innerHTML = '<div class="board-empty"><div class="t">Couldn\'t load offers</div><div>Refresh the page in a moment — the board is updated continuously.</div></div>';
  }

  loading();

  // Wait for the Supabase client to be ready (config.js bootstraps it
  // synchronously, but the supabase-js CDN script may still be parsing
  // when this file runs in some browsers).
  function ready() { return window.usrSupabase; }
  function go() {
    var sb = window.usrSupabase;
    // select('*') on purpose: naming columns here breaks the whole board the
    // moment the admin writes a field this file has not been taught about.
    sb.from('offers')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(120)
      .then(function (res) {
        if (res.error) { console.warn('offers select failed:', res.error.message); failed(); return; }
        offers = res.data || [];
        render();
      });
  }
  if (ready()) go();
  else {
    var tries = 0;
    var iv = setInterval(function () {
      if (ready()) { clearInterval(iv); go(); }
      else if (++tries > 40) { clearInterval(iv); failed(); }
    }, 50);
  }
})();
