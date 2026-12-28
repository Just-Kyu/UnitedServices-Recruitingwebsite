/* Day and night. Loaded in <head> so the page never flashes the wrong one.
 * Follows the device until the person chooses, then remembers the choice. */
(function () {
  'use strict';
  var KEY = 'usr-theme', root = document.documentElement;
  var light = window.matchMedia('(prefers-color-scheme: light)');

  function saved() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function meta(name, value) {
    var m = document.querySelector('meta[name="' + name + '"]');
    if (m) m.setAttribute('content', value);
  }
  function apply() {
    var t = saved();
    if (t !== 'light' && t !== 'dark') t = light.matches ? 'light' : 'dark';
    root.setAttribute('data-theme', t);
    meta('color-scheme', t);
    meta('theme-color', t === 'light' ? '#FFFFFF' : '#0B111C');
    var b = document.getElementById('theme-btn');
    if (b) {
      var label = t === 'light' ? 'Switch to night mode' : 'Switch to day mode';
      b.setAttribute('aria-label', label); b.title = label;
    }
  }

  apply();
  light.addEventListener('change', apply);
  window.addEventListener('storage', function (e) { if (e.key === KEY) apply(); });

  document.addEventListener('DOMContentLoaded', function () {
    var b = document.createElement('button');
    b.id = 'theme-btn'; b.type = 'button'; b.className = 'theme-btn';
    b.innerHTML =
      '<svg class="i-sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/>' +
      '<path d="M12 2.5v2.6M12 18.9v2.6M2.5 12h2.6M18.9 12h2.6M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M18.7 5.3l-1.8 1.8M7.1 16.9l-1.8 1.8"/></svg>' +
      '<svg class="i-moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.6A8.4 8.4 0 0 1 9.4 4a8.4 8.4 0 1 0 10.6 10.6z"/></svg>';
    b.addEventListener('click', function () {
      try { localStorage.setItem(KEY, root.getAttribute('data-theme') === 'light' ? 'dark' : 'light'); } catch (e) {}
      apply();
    });
    var who = document.getElementById('app-bar-who');
    if (who) who.parentNode.insertBefore(b, who);
    else { b.classList.add('floats'); document.body.appendChild(b); }
    apply();
  });
})();
