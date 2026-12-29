/* Chat, the same for both sides. A thread exists only for a contact a company
 * paid for, and only the driver can close it: both are decided in Postgres. */
(function () {
  'use strict';
  var A = window.USR, sb = A.sb, icon = A.art.icon, esc = A.esc;
  var side = '', list = [], cur = null, seen = {}, tell = function () {}, drawn = '';

  var QUICK = {
    carrier: ['Hello! When is a good time to call you today?', 'We have a truck ready. Are you still looking?', 'Can you send me the best time for orientation?'],
    driver: ['Hello! I am free to talk now.', 'I am driving. Can I call you this evening?', 'What is the pay and home time?']
  };

  function find(id) { return list.filter(function (c) { return c.id === id; })[0]; }
  function clock(ts) {
    var d = new Date(ts), today = d.toDateString() === new Date().toDateString();
    return d.toLocaleString('en-US', today ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  function load() {
    return A.rpc('my_chats').then(function (rows) {
      list = rows || [];
      A.pip('chat', list.reduce(function (n, c) { return n + c.unread; }, 0));
      if (!list.length) {
        A.one('#chat-app').innerHTML = side === 'carrier'
          ? A.empty('chat', 'Chat opens with a driver you unlock', 'Then you can write to each other here, next to calling. It costs nothing extra.', 'Find drivers', 'find')
          : A.empty('chat', 'No conversations yet', 'When a company pays to reach you, you can write to each other here. You can close a chat at any time.', 'See job offers', 'offers');
      } else {
        if (!A.one('#chat-app .talk')) shell();
        A.one('#chat-list').innerHTML = list.map(function (c) {
          return '<button type="button" data-thread="' + esc(c.id) + '"' + (c.id === cur ? ' aria-current="true"' : '') + '><b>' + esc(c.name) + '</b><time>' + esc(A.ago(c.at)) + '</time>' +
            '<small>' + esc(c.last ? (c.mine ? 'You: ' : '') + c.last : 'No messages yet') + '</small>' + (c.unread ? '<i class="pip">' + c.unread + '</i>' : '') + '</button>';
        }).join('');
      }
      tell(list);
      return list;
    });
  }

  function shell() {
    A.one('#chat-app').innerHTML = '<div class="talk"><div class="tl" id="chat-list"></div><div class="tb" id="chat-box"><p class="pick">Choose a conversation.</p></div></div>';
    A.one('#chat-list').addEventListener('click', function (e) {
      var b = e.target.closest('[data-thread]'); if (b) open(b.dataset.thread);
    });
  }

  function open(id) {
    cur = id; drawn = '';
    if (A.go && !A.one('#panel-chat').classList.contains('is-on')) A.go('chat');
    return (find(id) ? Promise.resolve() : load()).then(function () {
      var c = find(id);
      if (!c) return null;
      A.one('#chat-app .talk').classList.add('on');
      A.all('[data-thread]').forEach(function (b) { b.toggleAttribute('aria-current', b.dataset.thread === id); if (b.dataset.thread === id) b.setAttribute('aria-current', 'true'); });
      A.one('#chat-box').innerHTML =
        '<div class="th"><button class="x back-b" type="button" aria-label="Back to all chats">' + icon('back') + '</button>' +
          '<div><b>' + esc(c.name) + '</b><small>' + esc(c.place) + '</small></div>' +
          (side === 'driver' ? '<button class="b ghost sm" id="chat-close" type="button">' + (c.closed ? 'Open again' : 'Close chat') + '</button>' : '') + '</div>' +
        '<div class="msgs" id="msgs" role="log" aria-label="Messages"><p class="pick"><span class="spin"></span></p></div>' +
        (c.closed ? '<div class="note" style="margin:0 12px 12px">' + (side === 'driver' ? 'You closed this chat. They can no longer write to you here.' : 'The driver closed this chat. You still have their phone number.') + '</div>'
          : '<div class="quick" id="quick" hidden>' + QUICK[side].map(function (t) { return '<button type="button">' + esc(t) + '</button>'; }).join('') + '</div>' +
            '<form class="write" id="f-chat"><textarea id="chat-in" rows="1" maxlength="2000" placeholder="Write a message" aria-label="Message"></textarea>' +
            '<button class="b" id="chat-send" type="submit" aria-label="Send">' + icon('send') + '</button></form>');
      A.one('.back-b').addEventListener('click', function () { cur = null; A.one('#chat-app .talk').classList.remove('on'); });
      if (A.one('#chat-close')) A.one('#chat-close').addEventListener('click', function () { shutChat(this, c); });
      if (A.one('#f-chat')) {
        var box = A.one('#chat-in');
        A.one('#f-chat').addEventListener('submit', function (e) { e.preventDefault(); send(); });
        box.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
        box.addEventListener('input', function () { box.style.height = 'auto'; box.style.height = box.scrollHeight + 2 + 'px'; });
        A.one('#quick').addEventListener('click', function (e) { if (e.target.tagName === 'BUTTON') { box.value = e.target.textContent; box.focus(); } });
      }
      return thread();
    });
  }

  function thread() {
    var id = cur;
    return sb.from('messages').select('*').eq('unlock_id', id).order('created_at', { ascending: false }).limit(200).then(function (r) {
      if (r.error) throw r.error;
      if (id !== cur) return;
      var rows = (r.data || []).slice().reverse(), host = A.one('#msgs'), key = rows.map(function (m) { return m.id + (m.read_at ? 'r' : ''); }).join();
      if (!host || key === drawn) return;
      drawn = key;
      var low = host.scrollHeight - host.scrollTop - host.clientHeight < 80;
      host.innerHTML = rows.length ? rows.map(function (m, i) {
        var me = m.from_driver === (side === 'driver'), next = rows[i + 1], isNew = !seen[m.id];
        var end = !next || next.from_driver !== m.from_driver || new Date(next.created_at) - new Date(m.created_at) > 6e5;
        seen[m.id] = 1;
        return '<div class="msg' + (me ? ' me' : '') + (isNew ? ' new' : '') + '">' + esc(m.body) + '</div>' +
          (end ? '<time>' + esc(clock(m.created_at)) + (me && !next && m.read_at ? ' · Read' : '') + '</time>' : '');
      }).join('') : '<p class="pick">Say hello. They get a notification.</p>';
      if (low || !rows.length) host.scrollTop = host.scrollHeight;
      if (A.one('#quick')) A.one('#quick').hidden = rows.length > 0;
      if (rows.some(function (m) { return !m.read_at && m.from_driver !== (side === 'driver'); })) A.rpc('mark_read', { p_unlock: id }).then(load);
    }).catch(function (e) { A.toast(A.clean(e), true); });
  }

  function send() {
    var box = A.one('#chat-in'), text = box.value.trim(), btn = A.one('#chat-send');
    if (!text || btn.disabled) return;
    btn.disabled = true;
    A.rpc('send_message', { p_unlock: cur, p_body: text }).then(function () {
      box.value = ''; box.style.height = 'auto';
      A.nudge();
      return thread().then(load);
    }).catch(function (e) { A.toast(A.clean(e), true); }).then(function () { btn.disabled = false; box.focus(); });
  }

  function shutChat(btn, c) {
    (c.closed ? Promise.resolve(true) : A.ask({ title: 'Close this chat?', yes: 'Close chat',
      text: [c.name + ' will no longer be able to write to you here. They keep the phone number they paid for.'] })).then(function (yes) {
      if (!yes) return null;
      A.busy(btn, true);
      return A.rpc('close_chat', { p_unlock: c.id, p_closed: !c.closed }).then(load).then(function () { return open(c.id); });
    }).catch(function (e) { A.busy(btn, false); A.toast(A.clean(e), true); });
  }

  A.chat = {
    open: open,
    load: load,
    // onChange gets the list every time it is read.
    init: function (role, onChange) {
      side = role; tell = onChange || tell;
      var ticks = 0;
      document.addEventListener('usr:tab', function (e) {
        if (e.detail !== 'chat') return;
        load().then(function () { if (cur) thread(); else if (list.length && innerWidth >= 900) open(list[0].id); });
      });
      setInterval(function () {
        if (document.hidden) return;
        ticks++;
        var here = A.one('#panel-chat').classList.contains('is-on');
        if (here && cur) thread();
        if (ticks % (here ? 3 : 12) === 0) load().catch(function () { /* next time */ });
      }, 5000);
    }
  };
})();
