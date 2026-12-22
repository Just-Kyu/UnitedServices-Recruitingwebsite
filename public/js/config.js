/* United Services — Supabase config
 *
 * The anon key is *meant* to be public — it can only do what Row Level
 * Security in supabase/schema.sql lets it do (insert leads; nothing else).
 * So shipping it in the browser is safe by design.
 *
 * Replace these two placeholders with the values from your Supabase project:
 *   Project → Settings → API → Project URL
 *   Project → Settings → API → Project API keys → anon public
 */
window.USR_CONFIG = {
  SUPABASE_URL: 'https://murjqizyaphgizgbkhlm.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im11cmpxaXp5YXBoZ2l6Z2JraGxtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODIzMTAxNzgsImV4cCI6MjA5Nzg4NjE3OH0.a7E1T5xgTx5dPg3VqIMotdOPIdF4A-w1CxzkLM3y1Ow'
};

(function () {
  'use strict';
  var c = window.USR_CONFIG;
  var ready = c.SUPABASE_URL.indexOf('REPLACE_ME') === -1 &&
              c.SUPABASE_ANON_KEY.indexOf('REPLACE_ME') === -1 &&
              typeof window.supabase !== 'undefined';
  window.usrSupabase = ready
    ? window.supabase.createClient(c.SUPABASE_URL, c.SUPABASE_ANON_KEY)
    : null;
  window.usrRef = function (prefix) {
    return prefix + '-' + Math.floor(100000 + Math.random() * 899999);
  };
})();

/* Protected-class guard.
 *
 * Carrier-submitted offer tags are free text, and some carriers type
 * hiring criteria that are unlawful to advertise in the US: sex ("Men
 * only"), age ("age: 25-60"), religion, national origin, marital status.
 * Publishing those on a job board is a Title VII / ADEA exposure for the
 * platform, not just the carrier. Strip them at render time on every
 * surface. This is a backstop — they should also be rejected at entry in
 * the admin form and cleaned out of existing rows.
 */
window.USR_BANNED_TAG = new RegExp([
  '\\bage\\b',
  '\\b(men|man|male|males|women|woman|female|females|guys|ladies)\\b',
  '\\b(christian|muslim|jewish|catholic|hindu)\\b',
  '\\b(married|single|unmarried|divorced)\\b',
  '\\b(white|black|asian|hispanic|latino|caucasian)\\b',
  '\\b(russian|ukrainian|uzbek|indian|mexican|polish)\\s*(only|preferred|drivers)?\\b',
  '\\bno\\s+(kids|children|family)\\b'
].join('|'), 'i');

window.usrSafeTags = function (tags) {
  if (!tags || !tags.length) return [];
  return tags.filter(function (t) { return !window.USR_BANNED_TAG.test(String(t)); });
};
