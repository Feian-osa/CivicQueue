// Staff counter screen. The counter is fixed by who you are, so there is nothing to choose here.
(() => {
  const C = window.CQ_CONFIG, api = window.CQ_API;
  const me = api.session();
  if (!me) { location.replace('login.html'); return; }

  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const st = { counter: null, serving: null, waiting: [], maxRecalls: 3, busy: false, offline: false, noteTimer: null, armed: false };

  // A message you can see (and screen readers announce). Errors stay red.
  function notify(msg, kind) {
    const n = $('#note');
    n.textContent = msg; n.hidden = false;
    n.className = kind === 'error' ? 'warn' : 'hint';
    n.style.marginBottom = '1rem';
    clearTimeout(st.noteTimer); st.noteTimer = setTimeout(() => { n.hidden = true; }, 6000);
  }

  // ---------- render ----------
  function render() {
    const c = st.counter, s = st.serving, closed = !!c && c.status === 'CLOSED';
    $('#staff-name').textContent = me.name;
    $('#admin-link').hidden = me.role !== 'ADMIN';

    const pill = $('#counter-pill');
    pill.className = 'pill ' + (!c ? 'closed' : c.status.toLowerCase());
    pill.textContent = c ? `${c.name} · ${{ OPEN: 'Open', BUSY: 'Busy', CLOSED: 'Closed' }[c.status]}` : 'No counter assigned';
    $('#s-counter').textContent = c ? c.name.toUpperCase() : '—';

    const brk = $('#break');
    brk.textContent = closed ? 'Reopen counter' : 'Close counter';
    brk.disabled = !c || (!!s && !closed) || st.busy;
    brk.title = s ? 'Finish your current citizen first' : '';

    $('#serving-empty').hidden = !!s; $('#serving-body').hidden = !s;
    $('#serving-empty').textContent = !c ? 'You are not assigned to a counter. Ask an admin.'
      : closed ? 'Your counter is closed (break). Reopen it to start calling citizens.'
      : 'No one at your counter. Call the next token to start.';
    if (s) {
      $('#s-no').textContent = s.token_number;
      $('#s-name').textContent = s.citizen_name || '—';
      $('#s-phone').textContent = s.citizen_phone || '—';
      $('#s-svc').textContent = s.service_name || '—';
      const next = st.waiting[0];
      $('#done-next').textContent = next ? `Complete & call next · ${next.token_number}` : 'Complete & call next';
      const used = s.recalls || 0, r = $('#recall');
      r.textContent = `Recall (${used}/${st.maxRecalls})`;
      r.disabled = used >= st.maxRecalls || st.busy;
      r.title = used >= st.maxRecalls ? 'Recalled enough times. Mark as no-show.' : '';
      ['#done-next', '#done', '#noshow'].forEach((id) => { $(id).disabled = st.busy; });
      if (!st.armed) $('#noshow').textContent = 'No-show';
    }
    renderWaiting(); tick();
  }
  function renderWaiting() {
    const list = $('#waiting'); list.replaceChildren();
    $('#w-count').textContent = st.waiting.length;
    st.waiting.forEach((w, i) => {
      const li = el('li', 'row');
      const who = el('span', 'who'); who.append(el('span', null, w.citizen_name), el('small', null, w.service_name));
      li.append(el('i', null, w.token_number), who);
      if (i === 0) li.append(el('em', 'next', 'NEXT'));
      li.append(el('span', 'w', `${w.waited_minutes ?? 0} min`));
      list.append(li);
    });
    $('#w-empty').hidden = st.waiting.length > 0;
    const c = st.counter, first = st.waiting[0], call = $('#call');
    call.textContent = first ? `Call next · ${first.token_number}` : 'Call next token';
    call.disabled = !c || c.status === 'CLOSED' || !first || !!st.serving || st.busy;
    call.title = st.serving ? 'Finish the current citizen first' : '';
  }
  function tick() {
    const s = st.serving; if (!s || !s.called_at) { $('#timer').textContent = ''; return; }
    const sec = Math.max(0, Math.floor((Date.now() - new Date(s.called_at).getTime()) / 1000));
    $('#timer').textContent = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  }

  // ---------- data ----------
  async function refresh() {
    try {
      const q = await api.queue();
      st.counter = q.counter; st.waiting = q.waiting || []; st.serving = q.serving || null;
      st.maxRecalls = q.max_recalls || st.maxRecalls;
      $('#warn').hidden = true;
    } catch (_) { $('#warn').hidden = false; }
    render();
  }
  async function act(fn) {
    if (st.busy) return;
    st.busy = true; render();
    try { await fn(); } catch (e) { notify(e.message || 'Something went wrong', e.status === 404 ? 'info' : 'error'); }
    finally { st.busy = false; await refresh(); }
  }
  const callNext = () => act(async () => { const d = await api.callNext(); notify(`Called ${d.token_number}`); });
  const doneNext = () => act(async () => {
    const r = await api.complete(st.serving.token_id, true);
    notify(r.next ? `Completed. Called ${r.next.token_number}` : 'Completed. Nobody is waiting.');
  });
  const done = () => act(async () => { await api.complete(st.serving.token_id, false); notify('Marked as completed'); });
  const recall = () => act(async () => { const r = await api.recall(st.serving.token_id); notify(`Citizen alerted again (${r.recalls}/${r.max_recalls})`); });
  const noShow = () => {                       // two taps, so a slip of the finger does not skip a citizen
    const b = $('#noshow');
    if (!st.armed) {
      st.armed = true; b.textContent = 'Tap again to confirm';
      setTimeout(() => { st.armed = false; b.textContent = 'No-show'; }, 4000);
      return;
    }
    st.armed = false; b.textContent = 'No-show';
    act(async () => { await api.noShow(st.serving.token_id); notify('Marked as no-show'); });
  };
  const toggleCounter = () => act(async () => {
    if (st.counter && st.counter.status === 'CLOSED') { await api.openCounter(); notify('Counter reopened'); }
    else { await api.closeCounter(); notify('Counter closed. Enjoy your break.'); }
  });
  const signOut = async () => { try { await api.signOut(); } catch (e) { notify(e.message, 'error'); } };

  // ---------- start ----------
  function init() {
    $('#call').onclick = callNext; $('#done-next').onclick = doneNext; $('#done').onclick = done;
    $('#noshow').onclick = noShow; $('#recall').onclick = recall;
    $('#break').onclick = toggleCounter; $('#logout').onclick = signOut;
    refresh();
    setInterval(refresh, C.POLL_MS); setInterval(tick, 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
    window.addEventListener('storage', (e) => { if (e.key === window.CQ_MOCK_KEY) refresh(); });
  }
  init();
})();
