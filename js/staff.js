// Staff counter screen: pick service queue, call next, complete / no-show / recall.
(() => {
  const C = window.CQ_CONFIG, api = window.CQ_API;
  const me = api.session();
  if (!me) { location.replace('login.html'); return; }
  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} },
    del(k) { try { localStorage.removeItem(k); } catch (_) {} }
  };
  const st = { services: [], service: null, counter: store.get('cq_counter', C.COUNTERS[0].id), serving: null, waiting: [], counts: {}, busy: false };
  const say = (m) => { const n = $('#msg'); n.textContent = ''; setTimeout(() => { n.textContent = m; }, 50); };
  const servingKey = () => `cq_serving_${st.counter}`;

  // ---------- render ----------
  function renderTabs() {
    const box = $('#tabs'); box.replaceChildren();
    st.services.forEach((s) => {
      const b = el('button', 'tab', `${s.service_name} · ${st.counts[s.service_id] ?? 0}`);
      b.type = 'button'; b.setAttribute('aria-pressed', String(s.service_id === st.service));
      b.onclick = () => { st.service = s.service_id; refresh(); };
      box.append(b);
    });
  }
  function renderServing() {
    const s = st.serving;
    $('#serving-empty').hidden = !!s; $('#serving-body').hidden = !s;
    $('#s-counter').textContent = (C.COUNTERS.find((c) => c.id === st.counter) || {}).name.toUpperCase();
    if (!s) { $('#timer').textContent = ''; return; }
    $('#s-no').textContent = s.token_number;
    $('#s-name').textContent = s.citizen_name || '—';
    $('#s-phone').textContent = s.citizen_phone || '—';
    $('#s-svc').textContent = s.service_name || '—';
    tick();
  }
  function renderWaiting() {
    const list = $('#waiting'); list.replaceChildren();
    $('#w-count').textContent = st.waiting.length;
    st.waiting.forEach((w, i) => {
      const li = el('li', 'row'); li.append(el('i', null, w.token_number), el('span', null, w.citizen_name));
      if (i === 0) li.append(el('em', 'next', 'NEXT'));
      li.append(el('span', 'w', `${w.waited_minutes ?? 0} min`));
      list.append(li);
    });
    $('#w-empty').hidden = st.waiting.length > 0;
    const call = $('#call');
    const first = st.waiting[0];
    call.textContent = first ? `Call next · ${first.token_number}` : 'Call next token';
    call.disabled = !first || !!st.serving || st.busy;
    call.title = st.serving ? 'Finish the current token first' : '';
  }
  function tick() {
    const s = st.serving; if (!s || !s.called_at) return;
    const sec = Math.max(0, Math.floor((Date.now() - new Date(s.called_at).getTime()) / 1000));
    $('#timer').textContent = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  }

  // ---------- data ----------
  async function refresh() {
    renderTabs();
    try {
      const q = await api.queue(st.service, st.counter);
      st.counts = q.counts || st.counts; st.waiting = q.waiting || [];
      st.serving = q.serving || null;
      $('#warn').hidden = true;
    } catch (_) {
      // /api/queue not built yet: keep working from what this browser remembers
      st.serving = store.get(servingKey(), null); st.waiting = [];
      $('#warn').hidden = false;
    }
    if (st.serving) store.set(servingKey(), st.serving); else store.del(servingKey());
    renderTabs(); renderServing(); renderWaiting();
  }
  async function act(fn, okMsg) {
    if (st.busy) return; st.busy = true; renderWaiting();
    try { await fn(); if (okMsg) say(okMsg); }
    catch (e) { say(e.message || 'Something went wrong'); }
    finally { st.busy = false; await refresh(); }
  }
  const callNext = () => act(async () => {
    try {
      const d = await api.callNext({ counter_id: st.counter, service_id: st.service });
      st.serving = { ...d, called_at: d.called_at || Date.now() };
      store.set(servingKey(), st.serving);
      say(`Called ${d.token_number}`);
    } catch (e) { if (e.status === 404) say(e.message); else throw e; }
  });
  const complete = () => act(async () => { await api.complete(st.serving.token_id); st.serving = null; store.del(servingKey()); }, 'Marked as completed');
  const noShow = () => act(async () => { await api.noShow(st.serving.token_id); st.serving = null; store.del(servingKey()); }, 'Marked as no-show');
  const recall = () => act(async () => { await api.recall(st.serving.token_id); }, 'Citizen alerted again');

  // ---------- start ----------
  async function init() {
    $('#staff-name').textContent = me.name;
    $('#logout').onclick = api.logout;
    const sel = $('#counter');
    C.COUNTERS.forEach((c) => { const o = el('option', null, c.name); o.value = c.id; sel.append(o); });
    sel.value = st.counter;
    sel.onchange = () => { st.counter = Number(sel.value); store.set('cq_counter', st.counter); refresh(); };
    $('#call').onclick = callNext; $('#done').onclick = complete; $('#noshow').onclick = noShow; $('#recall').onclick = recall;
    try { st.services = await api.services(); st.service = st.services[0] && st.services[0].service_id; } catch (_) { $('#warn').hidden = false; }
    await refresh();
    setInterval(refresh, C.POLL_MS); setInterval(tick, 1000);
    window.addEventListener('storage', (e) => { if (e.key === window.CQ_MOCK_KEY) refresh(); });
  }
  init();
})();