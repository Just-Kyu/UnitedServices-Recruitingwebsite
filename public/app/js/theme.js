/* Day and night. Loaded in <head> so the page never flashes the wrong one.
 * Black unless the person chooses day, and then it remembers the choice.
 *
 * The switch is a small sky: a white moon among stars that rolls across and
 * becomes a black sun by the clouds. The movement is all in app.css, driven by data-theme. */
(function () {
  'use strict';
  var KEY = 'usr-theme', root = document.documentElement;
  var pick = saved();

  function saved() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function meta(name, value) {
    var m = document.querySelector('meta[name="' + name + '"]');
    if (m) m.setAttribute('content', value);
  }
  function apply() {
    var t = pick === 'light' ? 'light' : 'dark';
    root.setAttribute('data-theme', t);
    meta('color-scheme', t);
    meta('theme-color', t === 'light' ? '#FFFFFF' : '#000000');
    var b = document.getElementById('theme-btn');
    if (b) {
      b.setAttribute('aria-checked', String(t === 'dark'));
      b.title = t === 'light' ? 'Switch to night mode' : 'Switch to day mode';
    }
  }

  // The page fades from one to the other where the browser can do that.
  function change() {
    pick = pick === 'light' ? 'dark' : 'light';
    try { localStorage.setItem(KEY, pick); } catch (e) {}
    if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return apply();
    var v = document.startViewTransition(apply), quiet = function () {};
    v.ready.catch(quiet); v.finished.catch(quiet);   // a second click cuts the first short
  }

  /* ── the drawing, 72 × 32 ─────────────────────────────────── */

  function star(x, y, r) {   // four points, sides curved in to the middle
    return '<path d="M' + x + ' ' + (y - r) + 'Q' + x + ' ' + y + ' ' + (x + r) + ' ' + y +
      'Q' + x + ' ' + y + ' ' + x + ' ' + (y + r) + 'Q' + x + ' ' + y + ' ' + (x - r) + ' ' + y +
      'Q' + x + ' ' + y + ' ' + x + ' ' + (y - r) + 'z"/>';
  }
  function dots(list) {
    return list.map(function (c) {
      return '<circle cx="' + c[0] + '" cy="' + c[1] + '" r="' + c[2] + '"/>';
    }).join('');
  }
  // Black outline first, white on top, so the round parts join into one shape.
  function cloud(parts, x, y, w, h) {
    var shape = dots(parts) + '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '"/>';
    return '<g stroke="#000" stroke-width="2.2">' + shape + '</g><g>' + shape + '</g>';
  }
  function svg(cls, w, h, inner) {
    return '<svg class="' + cls + '" viewBox="0 0 ' + w + ' ' + h + '">' + inner + '</svg>';
  }
  var SKY =
    '<span class="sky" aria-hidden="true">' +
      svg('stars', 72, 32,
        '<g>' + star(47.5, 7, 3.2) + star(38.5, 11.5, 1.9) + star(64.5, 22.5, 2) + '</g>' +
        '<g>' + star(54, 19.5, 3) + star(58.5, 5.5, 1.9) + star(42.5, 24, 2) + '</g>' +
        dots([[44, 15.5, .55], [52, 12, .5], [60, 13, .6], [66, 10.5, .5], [58.5, 26, .55], [34.5, 21, .5],
              [49, 27.5, .5], [35.5, 5, .5], [65.5, 16.5, .45], [48.5, 22, .4]])) +
      '<span class="orb">' +
        svg('moon', 28, 28, dots([[6, 8.5, 2.5], [10.8, 8.2, 1.1], [20.4, 5.4, 1.3], [23, 15.6, 2.4],
          [16.2, 21.6, 2.7], [12.4, 17.8, 1.1], [8.4, 21.2, 1.7], [18, 15, .8]])) +
        svg('rays', 28, 28, '<path d="M14 1.6v2.8M14 23.6v2.8M1.6 14h2.8M23.6 14h2.8' +
          'M5.2 5.2l2 2M20.8 20.8l2 2M22.8 5.2l-2 2M7.2 20.8l-2 2"/>') +
      '</span>' +
      svg('clouds', 72, 32, cloud([[13, 22, 4], [18.5, 19, 5.5], [25, 21.5, 4.5]], 13, 21, 12, 5) +
        cloud([[31, 10.9, 2.5], [34.5, 9.2, 3.4], [38.2, 10.8, 2.6]], 31, 10, 7.2, 3.4)) +
    '</span>';

  apply();
  window.addEventListener('storage', function (e) { if (e.key === KEY) { pick = saved(); apply(); } });

  document.addEventListener('DOMContentLoaded', function () {
    var b = document.createElement('button');
    b.id = 'theme-btn'; b.type = 'button'; b.className = 'theme-btn';
    b.setAttribute('role', 'switch');
    b.setAttribute('aria-label', 'Night mode');
    b.innerHTML = SKY;
    b.addEventListener('click', change);
    var who = document.getElementById('app-bar-who');
    if (who) who.parentNode.insertBefore(b, who);
    else { b.classList.add('floats'); document.body.appendChild(b); }
    apply();
  });
})();
