/* Operations portal.
 *
 * Every read and write goes through an admin_* function that re-checks
 * is_admin() in Postgres. Hiding the tabs is a courtesy to the operator, not a
 * security boundary -- the old portal's client-side password was exactly that
 * mistake, and a page that only *looks* locked protects nothing.
 */
(function () {
  'use strict';
  var A = window.USR, sb = A.sb;

  var over = null;

  /* ── small helpers ─────────────────────────────────────────── */

  function money(cents) {
    return '$' + (cents / 100).toLocaleString('en-US', { maximumFractionDigits: 0 });
  }

  // Inline note box. Every destructive or recorded action needs a reason, and
  // asking for it in place beats a modal that loses what you typed.
  function noteRow(id, placeholder, actions) {
    return '<div class="act">' +
      '<input class="note-in" id="note-' + id + '" placeholder="' + A.esc(placeholder) + '">' +
      '<div class="btn-row">' + actions + '</div>' +
      '<div class="msg" id="msg-' + id + '"></div></div>';
  }
  function note(id) { var n = A.one('#note-' + id); return n ? n.value : ''; }

  function fail(id, e) { A.say('#msg-' + id, A.clean(e), 'bad'); }
  function done(id, m) { A.say('#msg-' + id, m, 'ok'); }

  /* ── overview ──────────────────────────────────────────────── */

  function overview() {
    return A.rpc('admin_overview').then(function (r) {
      over = (r && r[0]) || null;
      if (!over) return null;

      A.one('#stats').innerHTML = [
        ['Carriers', over.carriers_total, over.carriers_verified + ' verified'],
        ['Drivers', over.drivers_total, over.drivers_active_7d + ' active this week'],
        ['Unlocks (30d)', over.unlocks_30d, 'paid reveals'],
        ['Revenue (30d)', money(over.revenue_cents_30d), 'credit packs'],
        ['Credits held', over.credits_outstanding, 'bought, not yet spent'],
        ['Live offers', over.offers_live,
          over.carriers_blocked + (over.carriers_blocked === 1 ? ' carrier blocked' : ' carriers blocked')]
      ].map(function (s) {
        return '<div class="stat"><b>' + A.esc(String(s[1])) + '</b>' +
               '<span>' + A.esc(s[0]) + '</span>' +
               '<i>' + A.esc(s[2]) + '</i></div>';
      }).join('');

      A.pip('today', over.verify_waiting + over.tickets_open + over.disputes_open);
      A.pip('board', over.leads_new);
      A.one('#n-verify').textContent   = over.verify_waiting || '';
      A.one('#n-tickets').textContent  = over.tickets_open || '';
      A.one('#n-disputes').textContent = over.disputes_open || '';
      A.one('#n-leads').textContent    = over.leads_new || '';

      // Rows that predate the trigger still carry unlawful tags. Say so.
      A.one('#flagged').innerHTML = over.flagged_tags
        ? '<div class="warnbox"><b>' +
          (over.flagged_tags === 1
            ? '1 live offer still carries a tag that screens'
            : over.flagged_tags + ' live offers still carry tags that screen') +
          ' on sex or age.</b>' +
          ' New ones are now refused, but these were saved before that. ' +
          'They are hidden on the public site, yet they are still in the database — ' +
          'open <b>Board</b> and clear them.</div>'
        : '';
      return over;
    });
  }

  /* ── verification queue ────────────────────────────────────── */

  function verifyQueue() {
    return A.rpc('admin_verify_queue').then(function (rows) {
      rows = rows || [];
      A.one('#verify-list').innerHTML = rows.length ? rows.map(function (c) {
        var id = 'v' + c.carrier_id.slice(0, 8);
        return '<div class="qrow' + (c.asked_for_help ? ' urgent' : '') + '">' +
          '<div class="qmain">' +
            '<div class="qtitle">' + A.esc(c.legal_name) +
              (c.asked_for_help ? ' <span class="tag warn">asked for help</span>' : '') +
              '<span class="tag">USDOT ' + c.usdot + '</span></div>' +
            '<div class="qmeta">' +
              [c.city && (A.esc(c.city) + ', ' + A.esc(c.state || '')),
               'registered ' + A.ago(c.created_at),
               c.code_sent_to ? ('code sent to ' + A.esc(c.code_sent_to) +
                  ' · ' + c.code_attempts + ' attempt' + (c.code_attempts === 1 ? '' : 's'))
                 : 'no code sent yet'
              ].filter(Boolean).join(' · ') +
            '</div>' +
            '<div class="qcall">' +
              '<span>FMCSA phone</span> <b>' + A.esc(c.census_phone || 'not in census') + '</b>' +
              '<span>FMCSA email</span> <b>' + A.esc(c.census_email || '—') + '</b>' +
            '</div>' +
          '</div>' +
          noteRow(id, 'Who did you speak to, and on which number?',
            '<button class="b" data-verify="' + c.carrier_id + '" data-id="' + id + '">Mark verified</button>') +
        '</div>';
      }).join('') : '<div class="empty">Nothing waiting. Every carrier is verified.</div>';

      A.all('[data-verify]').forEach(function (b) {
        b.addEventListener('click', function () {
          var id = b.dataset.id;
          A.busy(b, true);
          A.rpc('admin_mark_verified', { p_carrier: b.dataset.verify, p_note: note(id) })
            .then(function (r) {
              done(id, (r && r[0] ? r[0].legal_name : 'Carrier') + ' is now verified.');
              return refreshToday();
            })
            .catch(function (e) { A.busy(b, false); fail(id, e); });
        });
      });
      return rows;
    });
  }

  /* ── support tickets ───────────────────────────────────────── */

  var TICKET_LABEL = {
    duplicate_usdot: 'Duplicate USDOT',
    verify_help: 'Cannot reach the FMCSA email',
    other: 'Support'
  };

  function tickets() {
    return A.rpc('admin_tickets', { p_status: 'open' }).then(function (rows) {
      rows = rows || [];
      A.one('#ticket-list').innerHTML = rows.length ? rows.map(function (t) {
        var id = 't' + t.id.slice(0, 8);
        return '<div class="qrow">' +
          '<div class="qmain">' +
            '<div class="qtitle">' + A.esc(TICKET_LABEL[t.kind] || t.kind) +
              (t.usdot ? '<span class="tag">USDOT ' + t.usdot + '</span>' : '') +
              '<span class="tag">' + A.ago(t.created_at) + '</span></div>' +
            '<div class="qmeta">' +
              [t.email && ('from ' + A.esc(t.email)),
               t.phone && A.esc(t.phone),
               t.carrier_name ? ('account exists: ' + A.esc(t.carrier_name))
                              : (t.census_name && ('FMCSA: ' + A.esc(t.census_name)))
              ].filter(Boolean).join(' · ') +
            '</div>' +
            (t.census_phone ? '<div class="qcall"><span>FMCSA phone</span><b>' +
                A.esc(t.census_phone) + '</b></div>' : '') +
            (t.message ? '<div class="qbody">' + A.esc(t.message) + '</div>' : '') +
          '</div>' +
          noteRow(id, 'What did you do about it? (optional)',
            '<button class="b ghost" data-ticket="' + t.id + '" data-id="' + id + '">Mark handled</button>') +
        '</div>';
      }).join('') : '<div class="empty">No open tickets.</div>';

      A.all('[data-ticket]').forEach(function (b) {
        b.addEventListener('click', function () {
          var id = b.dataset.id;
          A.busy(b, true);
          A.rpc('admin_resolve_ticket', { p_ticket: b.dataset.ticket, p_note: note(id) })
            .then(refreshToday)
            .catch(function (e) { A.busy(b, false); fail(id, e); });
        });
      });
      return rows;
    });
  }

  /* ── disputes ──────────────────────────────────────────────── */

  function disputes() {
    return A.rpc('admin_disputes', { p_status: 'open' }).then(function (rows) {
      rows = rows || [];
      A.one('#dispute-list').innerHTML = rows.length ? rows.map(function (d) {
        var id = 'd' + d.id.slice(0, 8);
        return '<div class="qrow">' +
          '<div class="qmain">' +
            '<div class="qtitle">' + A.esc(d.carrier_name) +
              '<span class="tag">USDOT ' + d.usdot + '</span>' +
              '<span class="tag warn">' + d.paid_credits + ' credits at stake</span></div>' +
            '<div class="qmeta">' +
              ['driver ' + A.esc(d.driver_label),
               'unlocked ' + A.ago(d.unlocked_at),
               'raised ' + A.ago(d.created_at),
               'balance now ' + d.carrier_credits
              ].join(' · ') +
            '</div>' +
            '<div class="qbody"><b>' + A.esc(A.title(d.reason.replace(/_/g, ' '))) + '</b>' +
              (d.detail ? ' — ' + A.esc(d.detail) : '') + '</div>' +
          '</div>' +
          noteRow(id, 'Why are you deciding it this way?',
            '<button class="b" data-dispute="' + d.id + '" data-ok="1" data-id="' + id + '">Refund ' +
              d.paid_credits + '</button>' +
            '<button class="b ghost" data-dispute="' + d.id + '" data-ok="0" data-id="' + id + '">Reject</button>') +
        '</div>';
      }).join('') : '<div class="empty">No open disputes.</div>';

      A.all('[data-dispute]').forEach(function (b) {
        b.addEventListener('click', function () {
          var id = b.dataset.id;
          A.busy(b, true);
          A.rpc('admin_resolve_dispute', {
            p_dispute: b.dataset.dispute,
            p_approve: b.dataset.ok === '1',
            p_note: note(id)
          }).then(refreshToday)
            .catch(function (e) { A.busy(b, false); fail(id, e); });
        });
      });
      return rows;
    });
  }

  function refreshToday() {
    return Promise.all([overview(), verifyQueue(), tickets(), disputes()]);
  }

  /* ── carriers ──────────────────────────────────────────────── */

  function carriers(q) {
    return A.rpc('admin_carriers', { p_q: q || null }).then(function (rows) {
      rows = rows || [];
      A.one('#carrier-list').innerHTML = rows.length ? rows.map(function (c) {
        var id = 'c' + c.id.slice(0, 8);
        return '<div class="qrow' + (c.is_blocked ? ' blocked' : '') + '">' +
          '<div class="qmain">' +
            '<div class="qtitle">' + A.esc(c.legal_name) +
              (c.dba_name ? ' <i class="hint">dba ' + A.esc(c.dba_name) + '</i>' : '') +
              '<span class="tag' + (c.status === 'verified' ? ' ok' : ' warn') + '">' +
                A.esc(c.status) + '</span>' +
              (c.is_blocked ? '<span class="tag bad">blocked</span>' : '') +
            '</div>' +
            '<div class="qmeta">' +
              ['USDOT ' + c.usdot,
               c.mc_number && ('MC ' + A.esc(c.mc_number)),
               [c.city, c.state].filter(Boolean).join(', '),
               c.contact_email && A.esc(c.contact_email),
               c.contact_phone && A.esc(c.contact_phone),
               'joined ' + A.ago(c.created_at)
              ].filter(Boolean).join(' · ') +
            '</div>' +
            '<div class="qcall">' +
              '<span>Balance</span><b>' + c.credits + '</b>' +
              '<span>Spent</span><b>' + c.spent_credits + '</b>' +
              '<span>Unlocks</span><b>' + c.unlocks + '</b>' +
              '<span>Starter used</span><b>' + c.starter_claims + ' of 3</b>' +
            '</div>' +
            (c.review_notes ? '<div class="qbody"><i class="hint">' +
                A.esc(c.verified_method || 'note') + ':</i> ' + A.esc(c.review_notes) + '</div>' : '') +
            (c.block_reason ? '<div class="qbody bad">Blocked: ' + A.esc(c.block_reason) + '</div>' : '') +
          '</div>' +
          '<div class="act">' +
            '<div class="credit-row">' +
              '<input class="note-in sm" id="amt-' + id + '" inputmode="numeric" placeholder="± credits">' +
              '<input class="note-in" id="note-' + id + '" placeholder="Reason (required)">' +
            '</div>' +
            '<div class="btn-row">' +
              '<button class="b ghost sm" data-adj="' + c.id + '" data-id="' + id + '">Adjust credits</button>' +
              (c.is_blocked
                ? '<button class="b ghost sm" data-unblock="' + c.id + '" data-id="' + id + '">Unblock</button>'
                : '<button class="b ghost sm danger" data-block="' + c.id + '" data-id="' + id + '">Block</button>') +
              (c.status !== 'verified'
                ? '<button class="b sm" data-verify2="' + c.id + '" data-id="' + id + '">Mark verified</button>' : '') +
            '</div>' +
            '<div class="msg" id="msg-' + id + '"></div>' +
          '</div>' +
        '</div>';
      }).join('') : '<div class="empty">No carriers match that.</div>';

      A.all('[data-adj]').forEach(function (b) {
        b.addEventListener('click', function () {
          var id = b.dataset.id;
          var raw = (A.one('#amt-' + id) || {}).value || '';
          var n = parseInt(raw, 10);
          if (!n) { fail(id, 'Enter a number of credits — negative to take them back.'); return; }
          A.busy(b, true);
          A.rpc('admin_adjust_credits', { p_carrier: b.dataset.adj, p_delta: n, p_reason: note(id) })
            .then(function (r) {
              done(id, 'Balance is now ' + (r && r[0] ? r[0].balance : '?') + '.');
              return reloadCarriers();
            })
            .catch(function (e) { A.busy(b, false); fail(id, e); });
        });
      });
      A.all('[data-block],[data-unblock]').forEach(function (b) {
        b.addEventListener('click', function () {
          var id = b.dataset.id, on = !!b.dataset.block;
          A.busy(b, true);
          A.rpc('admin_set_blocked', {
            p_carrier: b.dataset.block || b.dataset.unblock,
            p_blocked: on, p_reason: note(id)
          }).then(reloadCarriers)
            .catch(function (e) { A.busy(b, false); fail(id, e); });
        });
      });
      A.all('[data-verify2]').forEach(function (b) {
        b.addEventListener('click', function () {
          var id = b.dataset.id;
          A.busy(b, true);
          A.rpc('admin_mark_verified', { p_carrier: b.dataset.verify2, p_note: note(id) })
            .then(function () { return Promise.all([reloadCarriers(), overview()]); })
            .catch(function (e) { A.busy(b, false); fail(id, e); });
        });
      });
      return rows;
    });
  }
  function reloadCarriers() { return carriers(A.one('#q-carriers').value); }

  /* ── drivers ───────────────────────────────────────────────── */

  function drivers(q) {
    return A.rpc('admin_drivers', { p_q: q || null }).then(function (rows) {
      rows = rows || [];
      A.one('#driver-list').innerHTML = rows.length ? rows.map(function (d) {
        return '<div class="qrow">' +
          '<div class="qmain">' +
            '<div class="qtitle">' + A.esc(d.id.slice(0, 8)) +
              '<span class="tag">' + A.esc(A.title((d.category || 'no category').replace(/_/g, ' '))) + '</span>' +
              (d.sap_status ? '<span class="tag warn">SAP</span>' : '') +
              (d.is_locked ? '<span class="tag">in contact</span>' : '') +
              (d.is_paused ? '<span class="tag">paused</span>'
                           : d.is_published ? '' : '<span class="tag">unlisted</span>') +
            '</div>' +
            '<div class="qmeta">' +
              [[d.city, d.state].filter(Boolean).join(', ') || 'no location',
               (d.years_exp == null ? 'experience not set' : d.years_exp + ' yrs'),
               d.has_cdl ? 'CDL on file' : 'no CDL yet',
               d.open_requests + ' pending request' + (d.open_requests === 1 ? '' : 's'),
               d.unlocks + ' paid reveal' + (d.unlocks === 1 ? '' : 's'),
               'active ' + A.ago(d.last_active_at)
              ].join(' · ') +
            '</div>' +
          '</div>' +
        '</div>';
      }).join('') : '<div class="empty">No drivers match that.</div>';
      return rows;
    });
  }

  /* ── board: offers + inbound leads ─────────────────────────── */

  // Mirrors the trigger in admin-rebuild.sql so the operator is told before
  // the round trip, not after. The database is still the one that decides.
  var BAD_TAG = [/(^|[^a-z])(men|women|male|female)([^a-z]|$)/i,
                 /age\s*[:：]?\s*[0-9]/i,
                 /(^|[^a-z])(young|older)([^a-z]|$)/i];
  function badTag(t) { return BAD_TAG.some(function (re) { return re.test(t); }); }

  function offers() {
    return sb.from('offers').select('*').order('created_at', { ascending: false })
      .then(function (r) {
        if (r.error) throw r.error;
        var rows = r.data || [];
        A.one('#offer-list').innerHTML = rows.length ? rows.map(function (o) {
          var tags = o.tags || [];
          var bad = tags.filter(badTag);
          return '<div class="qrow' + (bad.length ? ' urgent' : '') + '">' +
            '<div class="qmain">' +
              '<div class="qtitle">' + A.esc(o.company) +
                (o.is_published ? '' : '<span class="tag">hidden</span>') +
                (bad.length ? '<span class="tag bad">unlawful tag</span>' : '') +
              '</div>' +
              '<div class="qmeta">' +
                [o.location, o.route, o.equipment, o.pay].filter(Boolean).map(A.esc).join(' · ') +
              '</div>' +
              (tags.length ? '<div class="chips">' + tags.map(function (t) {
                 return '<span class="chip' + (badTag(t) ? ' bad' : '') + '">' + A.esc(t) + '</span>';
               }).join('') + '</div>' : '') +
              (bad.length ? '<div class="qbody bad">' + A.esc(bad.join(', ')) +
                 (bad.length === 1 ? ' screens' : ' screen') + ' on sex or age. Remove ' +
                 (bad.length === 1 ? 'it' : 'them') +
                 ' — Title VII and the ADEA do not permit this in a job ad.</div>' : '') +
            '</div>' +
            '<div class="act"><div class="btn-row">' +
              (bad.length ? '<button class="b sm" data-fix="' + o.id + '">Strip the tag' +
                 (bad.length === 1 ? '' : 's') + '</button>' : '') +
              '<button class="b ghost sm" data-pub="' + o.id + '" data-on="' +
                (o.is_published ? '0' : '1') + '">' +
                (o.is_published ? 'Hide' : 'Publish') + '</button>' +
              '<button class="b ghost sm danger" data-del="' + o.id + '">Delete</button>' +
            '</div><div class="msg" id="msg-o' + o.id.slice(0, 8) + '"></div></div>' +
          '</div>';
        }).join('') : '<div class="empty">No offers yet.</div>';

        A.all('[data-fix]').forEach(function (b) {
          b.addEventListener('click', function () {
            var o = rows.filter(function (x) { return x.id === b.dataset.fix; })[0];
            A.busy(b, true);
            sb.from('offers').update({ tags: (o.tags || []).filter(function (t) { return !badTag(t); }) })
              .eq('id', o.id).then(function (r) {
                if (r.error) { A.busy(b, false); fail('o' + o.id.slice(0, 8), r.error); return; }
                return Promise.all([offers(), overview()]);
              });
          });
        });
        A.all('[data-pub]').forEach(function (b) {
          b.addEventListener('click', function () {
            A.busy(b, true);
            sb.from('offers').update({ is_published: b.dataset.on === '1' })
              .eq('id', b.dataset.pub).then(function () {
                return Promise.all([offers(), overview()]);
              });
          });
        });
        A.all('[data-del]').forEach(function (b) {
          b.addEventListener('click', function () {
            if (!confirm('Delete this offer? This cannot be undone.')) return;
            A.busy(b, true);
            sb.from('offers').delete().eq('id', b.dataset.del).then(function () {
              return Promise.all([offers(), overview()]);
            });
          });
        });
        return rows;
      });
  }

  function leads() {
    return Promise.all([
      sb.from('driver_leads').select('*').order('created_at', { ascending: false }).limit(100),
      sb.from('company_leads').select('*').order('created_at', { ascending: false }).limit(100)
    ]).then(function (res) {
      if (res[0].error) throw res[0].error;
      if (res[1].error) throw res[1].error;
      var d = (res[0].data || []).map(function (x) { return { kind: 'Driver', row: x }; });
      var c = (res[1].data || []).map(function (x) { return { kind: 'Carrier', row: x }; });
      var all = d.concat(c).sort(function (a, b) {
        return new Date(b.row.created_at) - new Date(a.row.created_at);
      });

      A.one('#lead-list').innerHTML = all.length ? all.map(function (L) {
        var x = L.row;
        // For a carrier enquiry the company is the headline and the person is
        // the detail; for a driver application it is the other way round.
        var head = L.kind === 'Carrier' ? (x.company || 'Unnamed company')
                                        : (x.name || 'Unnamed');
        return '<div class="qrow"><div class="qmain">' +
          '<div class="qtitle">' + A.esc(head) +
            '<span class="tag">' + L.kind + '</span>' +
            '<span class="tag">' + A.ago(x.created_at) + '</span>' +
            (x.ref ? '<i class="hint">' + A.esc(x.ref) + '</i>' : '') +
          '</div>' +
          '<div class="qmeta">' +
            [L.kind === 'Carrier' && x.name && ('contact ' + A.esc(x.name)),
             x.email && ('<a href="mailto:' + A.esc(x.email) + '">' + A.esc(x.email) + '</a>'),
             x.phone && ('<a href="tel:' + A.esc(x.phone) + '">' + A.esc(x.phone) + '</a>'),
             x.location && A.esc(x.location),
             x.cdl_class && A.esc(x.cdl_class),
             x.years && A.esc(x.years),
             x.sap_status && ('SAP: ' + A.esc(x.sap_status)),
             x.hire_count && ('hiring ' + A.esc(x.hire_count))
            ].filter(Boolean).join(' · ') +
          '</div>' +
          (x.notes ? '<div class="qbody">' + A.esc(x.notes) + '</div>' : '') +
        '</div></div>';
      }).join('') : '<div class="empty">Nothing inbound yet.</div>';
      return all;
    });
  }

  function addOffer(e) {
    e.preventDefault();
    var f = e.target, btn = f.querySelector('button[type=submit]');
    var d = {};
    ['company', 'location', 'route', 'equipment', 'pay', 'badge', 'notes'].forEach(function (k) {
      var v = (f[k].value || '').trim(); if (v) d[k] = v;
    });
    var tags = (f.tags.value || '').split(',').map(function (t) { return t.trim(); }).filter(Boolean);
    var bad = tags.filter(badTag);
    if (bad.length) {
      A.say('#offer-msg', 'Remove ' + bad.map(function (t) { return '"' + t + '"'; }).join(' and ') +
        ' — a job ad cannot screen on sex or age. Describe the job instead: endorsements, ' +
        'experience, equipment.', 'bad');
      return;
    }
    if (tags.length) d.tags = tags;

    A.busy(btn, true);
    sb.from('offers').insert(d).then(function (r) {
      A.busy(btn, false);
      if (r.error) { A.say('#offer-msg', A.clean(r.error), 'bad'); return; }
      f.reset();
      A.say('#offer-msg', 'Added.', 'ok');
      return Promise.all([offers(), overview()]);
    });
  }

  /* ── audit ─────────────────────────────────────────────────── */

  function audit() {
    return A.rpc('admin_audit', { p_limit: 200 }).then(function (rows) {
      rows = rows || [];
      A.one('#audit-list').innerHTML = rows.length ? rows.map(function (a) {
        var det = a.detail && Object.keys(a.detail).length
          ? Object.keys(a.detail).map(function (k) {
              return '<span class="chip">' + A.esc(k) + ': ' + A.esc(String(a.detail[k])) + '</span>';
            }).join('')
          : '';
        return '<div class="arow">' +
          '<time>' + A.esc(A.date(a.at)) + '</time>' +
          '<b>' + A.esc(a.action.replace(/_/g, ' ')) + '</b>' +
          '<i>' + A.esc(a.actor_email || 'system') + '</i>' +
          (det ? '<div class="chips">' + det + '</div>' : '') +
        '</div>';
      }).join('') : '<div class="empty">Nothing recorded yet.</div>';
      return rows;
    });
  }

  /* ── boot ──────────────────────────────────────────────────── */

  var loaded = {};
  // Each tab fetches on first open, so landing on Today costs one round trip
  // instead of five.
  var LOAD = {
    carriers: function () { return carriers(null); },
    drivers:  function () { return drivers(null); },
    board:    function () { return Promise.all([offers(), leads()]); },
    audit:    audit
  };
  function lazy(panel) {
    if (loaded[panel] || !LOAD[panel]) return;
    loaded[panel] = true;
    LOAD[panel]().catch(function (e) {
      A.say('#' + panel.replace(/s$/, '') + '-list', A.clean(e), 'bad');
    });
  }

  A.guard().then(function (ok) {
    if (!ok) return null;

    // Signed in, but not an operator. Say so plainly rather than bouncing them
    // somewhere confusing.
    if (ok.profile.role !== 'admin') {
      A.one('#denied').hidden = false;
      A.one('#denied-out').addEventListener('click', A.signOut);
      return null;
    }

    A.one('#portal').hidden = false;
    A.bar();
    A.tabs();

    A.one('#f-carriers').addEventListener('submit', function (e) {
      e.preventDefault(); carriers(A.one('#q-carriers').value);
    });
    A.one('#f-drivers').addEventListener('submit', function (e) {
      e.preventDefault(); drivers(A.one('#q-drivers').value);
    });
    A.one('#f-offer').addEventListener('submit', addOffer);
    A.all('.tab').forEach(function (t) {
      t.addEventListener('click', function () { lazy(t.dataset.panel); });
    });

    // Whichever tab the hash lands on also needs its data.
    var start = location.hash.replace('#', '');
    if (start && start !== 'today') lazy(start);

    return refreshToday();
  }).catch(function (e) {
    A.say('#stats', A.clean(e), 'bad');
  });
})();
