/* United Services — homepage "Live openings" strip
 *
 * Renders the newest real offers from Supabase into #home-offers-grid and
 * drives the hero "Live openings" counter. There is no hardcoded sample
 * pool: if the board is empty the section says so rather than inventing
 * carriers. Mirrors the load pattern in js/offers.js because the
 * supabase-js CDN script is parsed after this file on index.html.
 */
(function () {
  'use strict';
  var grid = document.getElementById('home-offers-grid');
  var heroStat = document.getElementById('hero-openings-stat');
  var heroNum = document.getElementById('hero-openings-num');
  if (!grid && !heroStat) return;

  var LIMIT = 6;

  var arrowIco = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function card(o, i) {
    var loc = [o.location, o.route].filter(Boolean).map(esc).join(' · ');
    var st = window.usrSafeTags ? window.usrSafeTags(o.tags) : (o.tags || []);
    // equipment first, then whatever real tags the carrier supplied
    var bits = [o.equipment].concat(st).filter(Boolean);
    var seen = {};
    var meta = bits.filter(function (t) {
      var k = String(t).toLowerCase().replace(/[\s-]+/g, '');
      if (seen[k]) return false; seen[k] = 1; return true;
    }).slice(0, 3).map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('');
    var badge = esc(o.badge || 'Hiring now');
    var payTxt = String(o.pay || '');
    var payCls = 'oc-pay' + (payTxt.length > 16 ? ' is-xlong' : payTxt.length > 8 ? ' is-long' : '');
    return '<div class="card offer-card edge-top reveal" data-d="' + ((i % 3) + 1) + '">' +
      '<div class="oc-top"><div class="oc-head">' +
        '<div class="oc-co">' + esc(o.company || 'Verified carrier') + '</div>' +
        '<div class="oc-loc">' + loc + '</div>' +
      '</div>' + (payTxt ? '<div class="' + payCls + '">' + esc(payTxt) + '</div>' : '') + '</div>' +
      (meta ? '<div class="oc-meta">' + meta + '</div>' : '') +
      '<div class="oc-foot"><span class="pill live"><span class="dot"></span>' + badge + '</span>' +
        '<a href="apply.html">Apply' + arrowIco + '</a></div>' +
    '</div>';
  }

  function setHero(n) {
    if (!heroStat) return;
    // Don't advertise a number we don't have. An empty board hides the tile
    // rather than showing "0+".
    if (!n) { heroStat.hidden = true; heroStat.style.display = 'none'; return; }
    heroStat.hidden = false;
    heroStat.style.display = '';
    if (heroNum) {
      if (window.USR && window.USR.animateCount) window.USR.animateCount(heroNum, n, 900);
      else heroNum.textContent = n;
    }
  }

  function state(title, sub) {
    if (!grid) return;
    grid.innerHTML = '<div class="board-empty"><div class="t">' + title + '</div><div>' + sub + '</div></div>';
  }

  function paint(rows) {
    var total = rows.length;
    setHero(total);
    if (!grid) return;
    if (!total) {
      state('No openings on the board right now',
            'New roles post as carriers join. Create your profile and we\u2019ll call the moment one matches you.');
      return;
    }
    grid.innerHTML = rows.slice(0, LIMIT).map(card).join('');
    // The reveal observer in site.js has already run over the static DOM.
    grid.querySelectorAll('.reveal').forEach(function (el) { el.classList.add('in'); });
  }

  state('Loading openings\u2026', 'Pulling the live board.');
  setHero(0);

  function go() {
    window.usrSupabase
      .from('offers')
      .select('id, created_at, company, location, route, equipment, pay, tags, badge')
      .order('created_at', { ascending: false })
      .limit(60)
      .then(function (res) {
        if (res.error) {
          console.warn('home offers select failed:', res.error.message);
          state('Couldn\u2019t load the board', 'Refresh in a moment \u2014 openings update continuously.');
          return;
        }
        var rows = res.data || [];
        paint(rows);
        // Hand the pool to the matcher so both read the same real data.
        window.usrOffers = rows;
        document.dispatchEvent(new CustomEvent('usr:offers', { detail: rows }));
      });
  }

  if (window.usrSupabase) go();
  else {
    var tries = 0;
    var iv = setInterval(function () {
      if (window.usrSupabase) { clearInterval(iv); go(); }
      else if (++tries > 40) {
        clearInterval(iv);
        state('Couldn\u2019t load the board', 'Refresh in a moment \u2014 openings update continuously.');
      }
    }, 50);
  }
})();
