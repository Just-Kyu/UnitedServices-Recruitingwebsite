/* United Services Recruiting — "Do we have a job for you?" matcher
 *
 * Counts and shows REAL offers from the Supabase `offers` table. There is
 * no sample pool and no hardcoded opening counts: if nothing on the board
 * matches, the matcher says so and routes the driver to a profile instead
 * of inventing carriers.
 *
 * js/home-offers.js performs the single fetch and republishes the rows on
 * the `usr:offers` event (and window.usrOffers), so the page hits Supabase
 * once for both the openings strip and this widget.
 */
(function () {
  'use strict';
  var chipsEl = document.getElementById('matcher-chips');
  var resultEl = document.getElementById('matcher-result');
  if (!chipsEl || !resultEl) return;
  var reduce = (window.USR && window.USR.reduce);

  // Each situation maps to a predicate over a real offer row.
  var CHIPS = [
    { key: 'sap',    label: "I'm an SAP driver",          test: function (o) { return hasTag(o, /\bsap\b/i); } },
    { key: 'noexp',  label: 'I have no experience',       test: function (o) { return hasTag(o, /no[\s-]?exp|entry[\s-]?level|trainee|student|paid cdl|training/i); } },
    { key: 'cdla',   label: "I'm CDL-A",                  test: function (o) { return hasTag(o, /cdl[\s-]*a\b/i); } },
    { key: 'flat',   label: 'I want flatbed loads',       test: function (o) { return isEq(o, 'Flatbed'); } },
    { key: 'reefer', label: 'I run reefer',               test: function (o) { return isEq(o, 'Reefer'); } },
    { key: 'dry',    label: 'I run dry van',              test: function (o) { return isEq(o, 'Dry Van'); } },
    { key: 'oo',     label: "I'm an owner-operator",      test: function (o) { return hasTag(o, /owner|o\/o|lease/i) || isEq(o, 'Power Only'); } },
    { key: 'otr',    label: 'I need OTR',                 test: function (o) { return isRoute(o, 'OTR'); } },
    { key: 'reg',    label: 'I want Regional',            test: function (o) { return isRoute(o, 'Regional'); } },
    { key: 'local',  label: 'I want Local / home daily',  test: function (o) { return isRoute(o, 'Local'); } }
  ];

  var OFFERS = [];
  var loaded = false;
  var selected = new Set();

  function fields(o) {
    var out = [];
    if (o.tags && o.tags.length) {
      out = out.concat(window.usrSafeTags ? window.usrSafeTags(o.tags) : o.tags);
    }
    ['equipment', 'route', 'pay', 'badge', 'notes'].forEach(function (k) {
      if (o[k]) out.push(o[k]);
    });
    return out.join(' ');
  }
  function hasTag(o, re) { return re.test(fields(o)); }
  function isEq(o, eq) {
    var v = String(o.equipment || '');
    return v === eq || v === 'Mixed fleet';
  }
  function isRoute(o, r) {
    return String(o.route || '') === r;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // build chips
  CHIPS.forEach(function (c) {
    var b = document.createElement('button');
    b.className = 'matcher-chip';
    b.type = 'button';
    b.setAttribute('data-key', c.key);
    b.innerHTML = '<span class="mc-shine"></span><span class="mc-check"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span><span class="mc-label">' + c.label + '</span>';
    b.addEventListener('click', function () {
      if (selected.has(c.key)) { selected.delete(c.key); b.classList.remove('on'); }
      else {
        selected.add(c.key); b.classList.add('on');
        if (!reduce) { b.classList.remove('shine'); void b.offsetWidth; b.classList.add('shine'); }
      }
      render();
    });
    chipsEl.appendChild(b);
  });

  function matchOffers() {
    if (!selected.size) return [];
    var tests = CHIPS.filter(function (c) { return selected.has(c.key); }).map(function (c) { return c.test; });
    return OFFERS.filter(function (o) {
      return tests.some(function (t) { try { return t(o); } catch (e) { return false; } });
    });
  }

  function shellEmpty() {
    resultEl.classList.remove('yes');
    resultEl.innerHTML = '<div class="mr-empty"><div class="mr-empty-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h18M3 12h18M3 17h12"/></svg></div><p class="mr-empty-t">Select what describes you.</p><p class="mr-empty-s">Pick one or more \u2014 we\u2019ll show how many live openings match right now.</p></div>';
  }

  // No match is a real outcome, not a failure to hide.
  function shellNoMatch() {
    resultEl.classList.remove('yes');
    resultEl.innerHTML =
      '<div class="mr-empty">' +
        '<div class="mr-empty-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/></svg></div>' +
        '<p class="mr-empty-t">' + (loaded ? 'Nothing on the board matches that yet.' : 'Checking the board\u2026') + '</p>' +
        '<p class="mr-empty-s">' + (loaded
          ? 'New offers post as carriers join. Create your profile and we\u2019ll call you the moment one lands.'
          : 'One moment \u2014 pulling live openings.') + '</p>' +
        (loaded ? '<a class="btn btn-steel mr-cta" href="apply.html" style="margin-top:18px">Create my profile</a>' : '') +
      '</div>';
  }

  function render() {
    if (!selected.size) { shellEmpty(); return; }
    var offers = matchOffers();
    if (!offers.length) { shellNoMatch(); return; }

    var count = offers.length;
    var headline = count === 1 ? 'Yes \u2014 we have a job for you.' : 'Yes \u2014 we have offers for you.';

    resultEl.classList.add('yes');
    resultEl.innerHTML =
      '<div class="mr-top">' +
        '<span class="pill live"><span class="dot"></span>Live openings</span>' +
        '<div class="mr-count"><span class="mr-num" id="mr-num">0</span><span class="mr-unit">' + (count === 1 ? 'match' : 'matches') + '</span></div>' +
        '<h3 class="mr-head chrome-text">' + headline + '</h3>' +
      '</div>' +
      '<div class="mr-offers">' +
        offers.slice(0, 4).map(function (o) {
          var st = window.usrSafeTags ? window.usrSafeTags(o.tags) : (o.tags || []);
          var note = o.notes || (st.length ? st.slice(0, 2).join(' \u00b7 ') : '');
          return '<div class="mr-offer"><div class="mr-offer-h"><b>' + esc(o.company || 'Verified carrier') + '</b>' +
            (o.pay ? '<span class="mr-pay">' + esc(o.pay) + '</span>' : '') + '</div>' +
            '<div class="mr-offer-tags">' +
              (o.equipment ? '<span>' + esc(o.equipment) + '</span>' : '') +
              (o.route ? '<span>' + esc(o.route) + '</span>' : '') +
            '</div>' +
            (note ? '<div class="mr-offer-note">' + esc(note) + '</div>' : '') +
          '</div>';
        }).join('') +
      '</div>' +
      '<a class="btn btn-steel btn-lg mr-cta" href="apply.html" data-magnetic="0.3">Apply now<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg></a>';

    var numEl = document.getElementById('mr-num');
    if (window.USR && window.USR.animateCount) window.USR.animateCount(numEl, count, 900, function (v) { return v.toLocaleString(); });
    else numEl.textContent = count;

    if (window.USR && window.USR.fine && !reduce) {
      var cta = resultEl.querySelector('[data-magnetic]');
      if (cta) {
        cta.addEventListener('mousemove', function (e) { var r = cta.getBoundingClientRect(); cta.style.transform = 'translate(' + (e.clientX - (r.left + r.width / 2)) * 0.3 + 'px,' + (e.clientY - (r.top + r.height / 2)) * 0.3 + 'px)'; });
        cta.addEventListener('mouseleave', function () { cta.style.transform = ''; });
      }
    }
  }

  function adopt(rows) {
    OFFERS = rows || [];
    loaded = true;
    render();
  }

  if (window.usrOffers) adopt(window.usrOffers);
  else document.addEventListener('usr:offers', function (e) { adopt(e.detail); });

  render();
})();
