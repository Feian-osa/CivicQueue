// Citizen screens: form -> ticket (live) -> your turn -> done
// On a shared office tablet open  index.html?kiosk=1  : nothing is remembered between citizens,
// the ticket can be printed, and the screen resets itself.
(() => {
  const C = window.CQ_CONFIG, api = window.CQ_API, I = window.CQ_I18N;
  const KIOSK = new URLSearchParams(location.search).has('kiosk');
  const RESET_SECONDS = C.KIOSK_RESET_SECONDS || 30;
  const IDLE_SECONDS = C.KIOSK_IDLE_SECONDS || 120;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  // Personal phones remember things in the browser. A shared kiosk must not, so it keeps everything in memory only.
  const mem = {};
  const store = KIOSK ? {
    get(k, d) { return k in mem ? mem[k] : d; },
    set(k, v) { mem[k] = v; },
    del(k) { delete mem[k]; }
  } : {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} },
    del(k) { try { localStorage.removeItem(k); } catch (_) {} }
  };

  const st = {
    lang: store.get('cq_lang', 'en'), scale: store.get('cq_scale', 1), hc: store.get('cq_hc', false),
    services: [], svcState: 'loading', tokenId: store.get('cq_token', null), snap: store.get('cq_snap', null),
    last: null, alertKey: null, acked: false, leaveArmed: null, audio: null,
    view: 'form', prev: null, left: 0, cd: null, idle: null, strip: null
  };

  const t = (k) => (I[st.lang] && I[st.lang][k]) || I.en[k] || k;
  const fmt = (k, vars) => t(k).replace(/\{(\w+)\}/g, (_, n) => vars[n]);
  const num = (n) => (st.lang === 'ne' ? String(n).replace(/\d/g, (d) => '०१२३४५६७८९'[d]) : String(n));
  const asciiDigits = (s) => s.replace(/[०-९]/g, (d) => '०१२३४५६७८९'.indexOf(d));
  // Server sends names like "Counter 2"; show them in the chosen language.
  const counterLabel = (d) => {
    const m = /^Counter\s+(\d+)$/i.exec(d.counter_name || '');
    return m ? `${t('counter')} ${num(m[1])}` : (d.counter_name || '');
  };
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
    renderServices(); renderStrip(); renderActiveNote();
    if (st.cd) updateCountdown();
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
    st.view = name;
    VIEWS.forEach((v) => { $('#view-' + v).hidden = v !== name; });
    document.title = (name === 'turn' ? t('turnKick') + ' · ' : '') + 'CivicQueue';
    if (name === 'form') renderActiveNote();
  }
  // On the form, remind a phone user that a token is still being followed.
  function renderActiveNote() {
    const cur = st.last || st.snap;
    const on = !KIOSK && !!st.tokenId && !!cur && st.view === 'form';
    $('#active-note').hidden = !on;
    if (on) $('#active-text').textContent = `${t('activePrefix')}: ${cur.token_number}`;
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
    $('#form-error').hidden = true;
    try {
      const d = await api.createToken(data);
      const chosen = st.services.find((s) => s.service_id === data.service_id) || {};
      const dur = chosen.estimated_duration_minutes || 0;
      const earlier = st.tokenId ? (st.last || st.snap) : null;      // a token this screen was already following
      st.prev = earlier ? earlier.token_number : null;
      st.tokenId = d.token_id;
      st.snap = { token_id: d.token_id, token_number: d.token_number, service_id: data.service_id,
        service_name: chosen.service_name || '', position: d.queue_position, ahead: d.ahead, est: d.est_wait_minutes, dur,
        phone: data.citizen_phone, sms: data.notify_sms, issued_at: Date.now() };
      store.set('cq_token', st.tokenId); store.set('cq_snap', st.snap);
      st.last = null; st.alertKey = null; st.acked = false;
      $('#form').reset();                                            // next person starts with a blank form
      renderTicket(snapView()); show('ticket'); $('#h-ticket').focus();
      say(`${t('issued')}: ${d.token_number}`);
      if (KIOSK) startCountdown(); else poll();
    } catch (err) {
      $('#form-error').textContent = err.message || t('connectFail'); $('#form-error').hidden = false;
    } finally { btn.disabled = false; btn.textContent = t('submit'); }
  }

  // ---------- ticket ----------
  function snapView() {
    const s = st.snap;
    return { token_id: s.token_id, token_number: s.token_number, status: 'WAITING', position: s.position,
      ahead: s.ahead != null ? s.ahead : Math.max(s.position - 1, 0),
      est_wait_minutes: 'est' in s ? s.est : Math.max(s.position - 1, 0) * s.dur,
      service_name: s.service_name || '' };
  }
  const mask = (p) => (p ? p.slice(0, 2) + '•'.repeat(Math.max(p.length - 4, 0)) + p.slice(-2) : '');
  function renderTicket(d) {
    const s = st.snap || {};
    $('#tk-no').textContent = d.token_number;
    $('#tk-svc').textContent = svcName(d.service_name || '');
    $('#tk-pos').textContent = num(d.position);
    $('#tk-ahead').textContent = num(d.ahead);
    $('#tk-wait').textContent = d.ahead === 0 ? t('next') : d.est_wait_minutes == null ? '—' : `~${num(d.est_wait_minutes)} ${t('min')}`;
    $$('#tk-steps .step').forEach((x, i) => x.classList.toggle('on', i === 0));
    $('#tk-sms').textContent = `${s.sms ? t('smsOn') : t('smsOff')}${s.phone ? ' · ' + mask(s.phone) : ''}`;
    const when = s.issued_at ? new Date(s.issued_at).toLocaleString(st.lang === 'ne' ? 'ne-NP' : 'en-GB') : '';
    $('#tk-time').textContent = when ? `${t('issuedAt')}: ${when}` : '';
    const keep = $('#keep-note'); keep.hidden = !st.prev;
    if (st.prev) keep.textContent = fmt('keepNote', { n: st.prev });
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

  // ---------- kiosk: countdown, idle reset ----------
  function updateCountdown() { const n = $('#reset-note'); n.hidden = false; n.textContent = fmt('resetIn', { s: num(st.left) }); }
  function stopCountdown() { clearInterval(st.cd); st.cd = null; $('#reset-note').hidden = true; }
  function startCountdown() {
    stopCountdown(); st.left = RESET_SECONDS; updateCountdown();
    st.cd = setInterval(() => { st.left -= 1; if (st.left <= 0) resetKiosk(); else updateCountdown(); }, 1000);
  }
  function resetKiosk() {
    stopCountdown(); clearTimeout(st.idle);
    st.tokenId = null; st.snap = null; st.last = null; st.prev = null;
    store.del('cq_token'); store.del('cq_snap');
    const qr = $('#qr'); qr.replaceChildren(); qr.removeAttribute('data-id');
    st.lang = 'en'; st.scale = 1; st.hc = false;                    // back to defaults for the next citizen
    $('#form').reset();
    $$('[aria-invalid]').forEach((n) => n.removeAttribute('aria-invalid'));
    $$('.err').forEach((n) => { n.hidden = true; });
    applyA11y(); applyLang(); show('form'); loadStrip();
  }
  function bumpIdle() {
    clearTimeout(st.idle);
    st.idle = setTimeout(() => { if (st.view === 'form') resetKiosk(); }, IDLE_SECONDS * 1000);
  }

  // ---------- your turn ----------
  function renderTurn(d) {
    $('#turn-ctr').textContent = counterLabel(d);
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
    say(`${t('turnKick')}. ${counterLabel(d)}`);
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
  // Status updates never pull a phone user away from the form they are filling in,
  // except when it is their turn or the token has finished.
  function route(d, quiet) {
    st.last = d;
    if (d.status === 'WAITING') { renderTicket(d); if (st.view === 'turn') show('ticket'); }
    else if (d.status === 'CALLED') { renderTurn(d); show('turn'); if (!quiet) alertUser(d); }
    else finish(d.status);
    renderActiveNote();
  }
  function finish(status) {
    const wasOnForm = st.view === 'form';
    st.tokenId = null; st.snap = null; st.last = null; st.alertKey = null; st.prev = null;
    store.del('cq_token'); store.del('cq_snap');
    const key = { COMPLETED: 'doneCompleted', NO_SHOW: 'doneNoShow' }[status] || 'doneCancelled';
    $('#done-msg').textContent = t(key); say(t(key));
    if (wasOnForm) { renderActiveNote(); return; }   // don't interrupt someone who is typing
    show('done'); $('#done-msg').focus();
  }
  async function poll() {
    if (!st.tokenId || KIOSK) return;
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
    if (KIOSK) {
      document.body.classList.add('kiosk');
      $('#leave').hidden = true; $('#tk-steps').hidden = true; $('#print').hidden = false;
      ['pointerdown', 'keydown', 'input'].forEach((ev) => document.addEventListener(ev, bumpIdle));
      $('#view-ticket').addEventListener('pointerdown', () => { if (st.cd) { st.left = RESET_SECONDS; updateCountdown(); } });
    }
    $('#another').dataset.i18n = KIOSK ? 'done' : 'another';

    $$('.seg button').forEach((b) => b.addEventListener('click', () => { st.lang = b.dataset.lang; store.set('cq_lang', st.lang); applyLang(); }));
    $('#smaller').onclick = () => { st.scale = Math.max(0.9, +(st.scale - 0.1).toFixed(1)); store.set('cq_scale', st.scale); applyA11y(); };
    $('#larger').onclick = () => { st.scale = Math.min(1.4, +(st.scale + 0.1).toFixed(1)); store.set('cq_scale', st.scale); applyA11y(); };
    $('#contrast').onclick = () => { st.hc = !st.hc; store.set('cq_hc', st.hc); applyA11y(); };
    $('#form').addEventListener('submit', submit);
    $('#leave').onclick = (e) => leave(e.currentTarget, 'leave');
    $('#cant').onclick = (e) => leave(e.currentTarget, 'cantMake');
    $('#ontheway').onclick = () => { st.acked = true; $('#ontheway').hidden = true; $('#turn-ack').hidden = false; say(t('onWayDone')); };
    $('#new').onclick = () => { show('form'); $('#form').reset(); $('#phone').focus(); loadStrip(); };
    $('#another').onclick = () => { if (KIOSK) resetKiosk(); else { show('form'); $('#name').focus(); loadStrip(); } };
    $('#print').onclick = () => { if (st.cd) { st.left = RESET_SECONDS; updateCountdown(); } window.print(); };
    $('#active-view').onclick = () => {
      show('ticket');
      if (st.last && st.last.status === 'WAITING') renderTicket(st.last); else if (st.snap) renderTicket(snapView());
    };

    const fromLink = new URLSearchParams(location.search).get('t');
    if (!KIOSK && fromLink && !st.tokenId) { st.tokenId = fromLink; st.snap = null; }

    applyA11y(); applyLang(); loadServices();
    if (st.tokenId) { if (st.snap) renderTicket(snapView()); show('ticket'); poll(); } else { show('form'); loadStrip(); }

    setInterval(() => { if (st.tokenId && !KIOSK) poll(); else if (st.view === 'form') loadStrip(); }, C.POLL_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && st.tokenId && !KIOSK) poll(); });
    window.addEventListener('storage', (e) => { if (e.key === window.CQ_MOCK_KEY && st.tokenId && !KIOSK) poll(); });
  }
  init();
})();
