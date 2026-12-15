// Citizen screens: form -> ticket (live) -> your turn -> done
(() => {
  const C = window.CQ_CONFIG, api = window.CQ_API, I = window.CQ_I18N;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} },
    del(k) { try { localStorage.removeItem(k); } catch (_) {} }
  };

  const st = {
    lang: store.get('cq_lang', 'en'), scale: store.get('cq_scale', 1), hc: store.get('cq_hc', false),
    services: [], svcState: 'loading', tokenId: store.get('cq_token', null), snap: store.get('cq_snap', null),
    last: null, alertKey: null, acked: false, leaveArmed: null, audio: null
  };

  const t = (k) => (I[st.lang] && I[st.lang][k]) || I.en[k] || k;
  const num = (n) => (st.lang === 'ne' ? String(n).replace(/\d/g, (d) => '०१२३४५६७८९'[d]) : String(n));
  const asciiDigits = (s) => s.replace(/[०-९]/g, (d) => '०१२३४५६७८९'.indexOf(d));
  const svcName = (name) => (st.lang === 'ne' && I.svcNe[name]) || name;
  const say = (msg) => { $('#live').textContent = ''; setTimeout(() => { $('#live').textContent = msg; }, 50); };

  // ---------- language, text size, contrast ----------
  function applyLang() {
    document.documentElement.lang = st.lang;
    $$('[data-i18n]').forEach((n) => { n.textContent = t(n.dataset.i18n); });
    $$('[data-i18n-ph]').forEach((n) => { n.placeholder = t(n.dataset.i18nPh); });
    $$('[data-i18n-aria]').forEach((n) => { n.setAttribute('aria-label', t(n.dataset.i18nAria)); });
    $$('.seg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === st.lang)));
    $('#turn-body').replaceChildren(el('b', null, t('turnBold')), document.createTextNode(t('turnBody')));
    renderServices(); renderStrip();
    if (st.last) route(st.last, true); else if (st.snap && st.tokenId) renderTicket(snapView());
  }
  function applyA11y() {
    document.documentElement.style.fontSize = `${Math.round(st.scale * 100)}%`;
    document.body.classList.toggle('hc', st.hc);
    $('#contrast').setAttribute('aria-pressed', String(st.hc));
  }

  // ---------- views ----------
  const VIEWS = ['form', 'ticket', 'turn', 'done'];
  function show(name) {
    VIEWS.forEach((v) => { $('#view-' + v).hidden = v !== name; });
    document.title = (name === 'turn' ? t('turnKick') + ' · ' : '') + 'CivicQueue';
  }

  // ---------- services + form ----------
  async function loadServices() {
    st.svcState = 'loading'; renderServices();
    try { st.services = await api.services(); st.svcState = 'ok'; } catch (_) { st.svcState = 'error'; }
    renderServices();
  }
  function renderServices() {
    const box = $('#svc-list');
    const cur = ($('input[name=service]:checked') || {}).value;
    box.replaceChildren();
    if (st.svcState === 'loading') { box.append(el('p', 'muted', t('loadingServices'))); return; }
    if (st.svcState === 'error') {
      const b = el('button', 'btn btn-outline', t('retry')); b.type = 'button'; b.onclick = loadServices;
      box.append(el('p', 'err', t('connectFail')), b); return;
    }
    if (!st.services.length) { box.append(el('p', 'muted', t('noServices'))); return; }
    st.services.forEach((s) => {
      const lab = el('label', 'svc'), r = el('input');
      r.type = 'radio'; r.name = 'service'; r.value = s.service_id;
      r.checked = String(s.service_id) === String(cur);
      lab.append(r, el('b', null, svcName(s.service_name)), el('small', null, `~${num(s.estimated_duration_minutes)} ${t('min')}`));
      box.append(lab);
    });
  }
  function fieldError(id, key) {
    const e = $('#err-' + id);
    e.hidden = !key; if (key) e.textContent = t(key);
    const input = $('#' + (id === 'service' ? 'svc-list' : id));
    if (id !== 'service') input.setAttribute('aria-invalid', String(!!key));
    return !key;
  }
  function validate() {
    const name = $('#name').value.trim();
    const phone = asciiDigits($('#phone').value).replace(/[\s-]/g, '');
    const sid = ($('input[name=service]:checked') || {}).value;
    const ok = [fieldError('name', name ? null : 'errName'),
      fieldError('phone', /^\d{10}$/.test(phone) ? null : 'errPhone'),
      fieldError('service', sid ? null : 'errService')];
    if (ok.includes(false)) { const bad = $('[aria-invalid=true]') || $('#svc-list input'); if (bad) bad.focus(); return null; }
    return { citizen_name: name, citizen_phone: phone, service_id: Number(sid), notify_sms: $('#sms').checked };
  }
  async function submit(e) {
    e.preventDefault();
    const data = validate(); if (!data) return;
    unlockAudio();
    const btn = $('#submit'); btn.disabled = true; btn.textContent = t('sending');
    try {
      const d = await api.createToken(data);
      const chosen = st.services.find((s) => s.service_id === data.service_id) || {};
      const dur = chosen.estimated_duration_minutes || 0;
      st.tokenId = d.token_id;
      st.snap = { token_id: d.token_id, token_number: d.token_number, service_id: data.service_id,
        service_name: chosen.service_name || '', position: d.queue_position, dur, phone: data.citizen_phone, sms: data.notify_sms };
      store.set('cq_token', st.tokenId); store.set('cq_snap', st.snap);
      st.last = null; st.alertKey = null; st.acked = false;
      renderTicket(snapView()); show('ticket'); $('#h-ticket').focus();
      say(`${t('issued')}: ${d.token_number}`);
      poll();
    } catch (err) {
      $('#form-error').textContent = err.message || t('connectFail'); $('#form-error').hidden = false;
    } finally { btn.disabled = false; btn.textContent = t('submit'); }
  }

  // ---------- ticket ----------
  function snapView() {
    const s = st.snap;
    return { token_id: s.token_id, token_number: s.token_number, status: 'WAITING', position: s.position,
      ahead: Math.max(s.position - 1, 0), est_wait_minutes: Math.max(s.position - 1, 0) * s.dur,
      service_name: s.service_name || '' };
  }
  const mask = (p) => (p ? p.slice(0, 2) + '•'.repeat(Math.max(p.length - 4, 0)) + p.slice(-2) : '');
  function renderTicket(d) {
    $('#tk-no').textContent = d.token_number;
    $('#tk-svc').textContent = svcName(d.service_name || '');
    $('#tk-pos').textContent = num(d.position);
    $('#tk-ahead').textContent = num(d.ahead);
    $('#tk-wait').textContent = d.ahead === 0 ? t('next') : `~${num(d.est_wait_minutes)} ${t('min')}`;
    $$('#tk-steps .step').forEach((s, i) => s.classList.toggle('on', i === 0));
    const s = st.snap || {};
    $('#tk-sms').textContent = `${s.sms ? t('smsOn') : t('smsOff')}${s.phone ? ' · ' + mask(s.phone) : ''}`;
    drawQr(d.token_id);
  }
  function drawQr(id) {
    const box = $('#qr'), wrap = $('#qr-wrap');
    if (typeof QRCode === 'undefined') { wrap.hidden = true; return; }
    if (box.dataset.id === String(id)) return;
    box.replaceChildren(); box.dataset.id = id;
    const url = `${location.href.split(/[?#]/)[0]}?t=${id}`;
    new QRCode(box, { text: url, width: 224, height: 224, colorDark: '#12305A', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.M });
    box.setAttribute('role', 'img'); box.setAttribute('aria-label', 'QR code');
  }

  // ---------- your turn ----------
  function renderTurn(d) {
    $('#turn-ctr').textContent = `${t('counter')} ${num(d.counter_id || '')}`.trim();
    $('#turn-no').textContent = d.token_number;
    $('#ontheway').hidden = st.acked; $('#turn-ack').hidden = !st.acked;
  }
  function unlockAudio() {
    try { st.audio = st.audio || new (window.AudioContext || window.webkitAudioContext)(); st.audio.resume(); } catch (_) {}
  }
  function alertUser(d) {
    const key = `${d.token_id}:${d.recalls || 0}`;
    if (st.alertKey === key) return;
    st.alertKey = key; st.acked = false;
    say(`${t('turnKick')}. ${t('counter')} ${num(d.counter_id || '')}`);
    if (navigator.vibrate) navigator.vibrate([200, 100, 200, 100, 400]);
    try {
      const a = st.audio; if (!a) return;
      [880, 660, 880].forEach((f, i) => {
        const o = a.createOscillator(), g = a.createGain(), at = a.currentTime + i * 0.25;
        o.frequency.value = f; g.gain.setValueAtTime(0.0001, at);
        g.gain.exponentialRampToValueAtTime(0.25, at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.2);
        o.connect(g); g.connect(a.destination); o.start(at); o.stop(at + 0.22);
      });
    } catch (_) {}
  }

  // ---------- live status ----------
  function route(d, quiet) {
    st.last = d;
    if (d.status === 'WAITING') { renderTicket(d); show('ticket'); }
    else if (d.status === 'CALLED') { renderTurn(d); show('turn'); if (!quiet) alertUser(d); }
    else finish(d.status);
  }
  function finish(status) {
    st.tokenId = null; st.snap = null; st.last = null; st.alertKey = null;
    store.del('cq_token'); store.del('cq_snap');
    const key = { COMPLETED: 'doneCompleted', NO_SHOW: 'doneNoShow' }[status] || 'doneCancelled';
    $('#done-msg').textContent = t(key); show('done'); say(t(key)); $('#done-msg').focus();
  }
  async function poll() {
    if (!st.tokenId) return;
    try { const d = await api.getToken(st.tokenId); $('#live-warn').hidden = true; route(d); }
    catch (err) {
      if (err.status === 404 && !st.snap) return finish('CANCELLED');
      $('#live-warn').hidden = false;
    }
  }
  async function loadStrip() {
    try { st.strip = await api.summary(); } catch (_) { st.strip = null; }
    renderStrip();
  }
  function renderStrip() {
    const s = st.strip, box = $('#strip');
    box.hidden = !s;
    if (!s) return;
    $('#strip-now').textContent = s.now_serving || '—';
    $('#strip-wait').textContent = `${num(s.waiting)} ${t('waitingCount')}`;
    $('#strip-label').textContent = t('nowServing');
  }

  // ---------- two-step buttons (leave queue / can't make it) ----------
  function armed(btn, key) {
    if (st.leaveArmed === btn.id) return true;
    st.leaveArmed = btn.id; btn.textContent = t('leaveConfirm');
    setTimeout(() => { if (st.leaveArmed === btn.id) { st.leaveArmed = null; btn.textContent = t(key); } }, 4000);
    return false;
  }
  async function leave(btn, key) {
    if (!armed(btn, key)) return;
    st.leaveArmed = null;
    try { await api.cancelToken(st.tokenId); } catch (_) {}
    finish('CANCELLED');
  }

  // ---------- start ----------
  function init() {
    $$('.seg button').forEach((b) => b.addEventListener('click', () => { st.lang = b.dataset.lang; store.set('cq_lang', st.lang); applyLang(); }));
    $('#smaller').onclick = () => { st.scale = Math.max(0.9, +(st.scale - 0.1).toFixed(1)); store.set('cq_scale', st.scale); applyA11y(); };
    $('#larger').onclick = () => { st.scale = Math.min(1.4, +(st.scale + 0.1).toFixed(1)); store.set('cq_scale', st.scale); applyA11y(); };
    $('#contrast').onclick = () => { st.hc = !st.hc; store.set('cq_hc', st.hc); applyA11y(); };
    $('#form').addEventListener('submit', submit);
    $('#leave').onclick = (e) => leave(e.currentTarget, 'leave');
    $('#cant').onclick = (e) => leave(e.currentTarget, 'cantMake');
    $('#ontheway').onclick = () => { st.acked = true; $('#ontheway').hidden = true; $('#turn-ack').hidden = false; say(t('onWayDone')); };
    $('#new').onclick = () => { show('form'); $('#form').reset(); $('#phone').focus(); loadStrip(); };

    const fromLink = new URLSearchParams(location.search).get('t');
    if (fromLink && !st.tokenId) { st.tokenId = fromLink; st.snap = null; }

    applyA11y(); applyLang(); loadServices();
    if (st.tokenId) { if (st.snap) { renderTicket(snapView()); show('ticket'); } poll(); } else { show('form'); loadStrip(); }

    setInterval(() => { if (st.tokenId) poll(); else if (!$('#view-form').hidden) loadStrip(); }, C.POLL_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && st.tokenId) poll(); });
    window.addEventListener('storage', (e) => { if (e.key === window.CQ_MOCK_KEY && st.tokenId) poll(); });
  }
  init();
})();