// One place for every server call. Pages only use window.CQ_API.
// USE_MOCK=true  -> fake backend stored in localStorage. Demo staff login: ram_staff / demo1234
// USE_MOCK=false -> your Express server.
(() => {
  const C = window.CQ_CONFIG;

  // ---------- staff session (kept per browser tab, cleared when the tab closes) ----------
  const SKEY = 'cq_session';
  const readSession = () => { try { return JSON.parse(sessionStorage.getItem(SKEY)); } catch (_) { return null; } };
  const saveSession = (token, staff) => sessionStorage.setItem(SKEY, JSON.stringify({ token, staff }));
  const clearSession = () => sessionStorage.removeItem(SKEY);
  function jwtExp(t) {
    try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp; } catch (_) { return null; }
  }
  function session() {
    const s = readSession();
    if (!s) return null;
    const exp = jwtExp(s.token);
    if (exp && exp * 1000 < Date.now()) { clearSession(); return null; }
    return s.staff;
  }
  function logout() { clearSession(); location.replace('login.html'); }

  // ---------- real server ----------
  async function http(path, opts) {
    const s = readSession();
    const headers = { 'Content-Type': 'application/json' };
    if (s) headers.Authorization = `Bearer ${s.token}`;
    const res = await fetch(C.API_BASE + path, { headers, ...opts });
    let body = null;
    try { body = await res.json(); } catch (_) {}
    if (res.status === 401 && path !== '/api/auth/login') { logout(); }   // expired or missing login
    if (!res.ok || (body && body.success === false)) {
      const err = new Error((body && (body.error || body.message)) || 'Request failed');
      err.status = res.status;
      throw err;
    }
    return body;
  }
  const post = (path, data) => http(path, { method: 'POST', body: JSON.stringify(data || {}) });

  const real = {
    login: async (username, password) => {
      const d = (await post('/api/auth/login', { username, password })).data;
      saveSession(d.token, d.staff);
      return d.staff;
    },
    services:    async () => (await http('/api/services')).data,
    createToken: async (p) => (await post('/api/tokens', p)).data,
    callNext:    async (p) => (await post('/api/tokens/call', p)).data,                // staff id comes from the login token
    complete:    (id) => post('/api/tokens/complete', { token_id: id }),
    getToken:    async (id) => (await http(`/api/tokens/${id}`)).data,                 // NEW
    cancelToken: (id) => post(`/api/tokens/${id}/cancel`),                             // NEW
    noShow:      (id) => post('/api/tokens/no-show', { token_id: id }),
    recall:      (id) => post('/api/tokens/recall', { token_id: id }),                 // NEW (needs requireAuth)
    queue:       async (sid, cid) => (await http(`/api/queue?service_id=${sid}&counter_id=${cid}`)).data, // NEW (needs requireAuth)
    summary:     async () => (await http('/api/summary')).data                         // NEW (optional)
  };

  // ---------- mock server ----------
  const KEY = 'cq_mock_v1';
  const MOCK_USERS = { ram_staff: { password: 'demo1234', id: 1, name: 'Ram Kumar', role: 'STAFF' } };
  const SERVICES = [
    { service_id: 1, service_name: 'New Driving License', estimated_duration_minutes: 20 },
    { service_id: 2, service_name: 'License Renewal', estimated_duration_minutes: 15 },
    { service_id: 3, service_name: 'Document Verification', estimated_duration_minutes: 10 }
  ];
  const svc = (id) => SERVICES.find((s) => s.service_id === id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fail = (msg, status) => { const e = new Error(msg); e.status = status; return e; };
  const needLogin = () => { const me = session(); if (!me) throw fail('Login required', 401); return me; };

  function addToken(s, name, phone, sid) {
    const n = s.tokens.filter((t) => t.service_id === sid).length + 1;
    const t = { token_id: ++s.seq, token_number: `TKN-${sid}-${n}`, citizen_name: name, citizen_phone: phone,
      service_id: sid, status: 'WAITING', counter_id: null, staff_id: null, created_at: Date.now(), called_at: null, recalls: 0 };
    s.tokens.push(t);
    return t;
  }
  function load() {
    try { const s = JSON.parse(localStorage.getItem(KEY)); if (s) return s; } catch (_) {}
    const s = { seq: 0, tokens: [] };
    addToken(s, 'Gita Karki', '9800000010', 1);
    addToken(s, 'Hari KC', '9800000020', 1);
    addToken(s, 'Mina Gurung', '9800000030', 2);
    save(s);
    return s;
  }
  const save = (s) => localStorage.setItem(KEY, JSON.stringify(s));
  const find = (s, id) => { const t = s.tokens.find((x) => x.token_id === Number(id)); if (!t) throw fail('Token not found', 404); return t; };
  const waitingOf = (s, sid) => s.tokens.filter((t) => t.service_id === sid && t.status === 'WAITING');

  function view(s, t) {
    const waiting = waitingOf(s, t.service_id);
    const idx = waiting.findIndex((x) => x.token_id === t.token_id);
    const ahead = idx < 0 ? 0 : idx;
    return { token_id: t.token_id, token_number: t.token_number, status: t.status, citizen_name: t.citizen_name,
      service_id: t.service_id, service_name: svc(t.service_id).service_name,
      position: idx < 0 ? 0 : idx + 1, ahead, est_wait_minutes: ahead * svc(t.service_id).estimated_duration_minutes,
      counter_id: t.counter_id, counter_name: t.counter_id ? `Counter ${t.counter_id}` : null, recalls: t.recalls };
  }
  function closeMock(id, status) {
    const me = needLogin(); const s = load(); const t = find(s, id);
    if (t.status !== 'CALLED') throw fail("Token is not currently in 'CALLED' status.", 400);
    if (t.staff_id !== me.id && me.role !== 'ADMIN') throw fail('This token was called by another staff member.', 403);
    t.status = status; save(s); return { success: true };
  }

  const mock = {
    async login(username, password) {
      await sleep(300);
      const u = MOCK_USERS[username];
      if (!u || u.password !== password) throw fail('Invalid username or password', 401);
      const staff = { id: u.id, name: u.name, role: u.role };
      saveSession('mock-token', staff);
      return staff;
    },
    async services() { await sleep(150); return SERVICES; },
    async createToken(p) {
      await sleep(250);
      const s = load();
      const t = addToken(s, p.citizen_name, p.citizen_phone, Number(p.service_id));
      save(s);
      return { token_id: t.token_id, token_number: t.token_number, citizen_name: t.citizen_name,
        queue_position: waitingOf(s, t.service_id).length };
    },
    async getToken(id) { await sleep(80); const s = load(); return view(s, find(s, id)); },
    async cancelToken(id) {
      const s = load(); const t = find(s, id);
      if (t.status === 'WAITING' || t.status === 'CALLED') t.status = 'CANCELLED';
      save(s); return { success: true };
    },
    async summary() {
      await sleep(80); const s = load();
      const called = s.tokens.filter((t) => t.status === 'CALLED').sort((a, b) => b.called_at - a.called_at)[0];
      return { now_serving: called ? called.token_number : null,
        waiting: s.tokens.filter((t) => t.status === 'WAITING').length };
    },
    async queue(sid, cid) {
      needLogin(); await sleep(80); const s = load(); sid = Number(sid);
      const counts = {}; SERVICES.forEach((x) => { counts[x.service_id] = waitingOf(s, x.service_id).length; });
      const serving = s.tokens.find((t) => t.status === 'CALLED' && t.counter_id === Number(cid));
      return {
        counts,
        waiting: waitingOf(s, sid).map((t) => ({ token_id: t.token_id, token_number: t.token_number,
          citizen_name: t.citizen_name, waited_minutes: Math.floor((Date.now() - t.created_at) / 60000) })),
        serving: serving ? { token_id: serving.token_id, token_number: serving.token_number,
          citizen_name: serving.citizen_name, citizen_phone: serving.citizen_phone,
          service_name: svc(serving.service_id).service_name, called_at: serving.called_at } : null
      };
    },
    async callNext(p) {
      const me = needLogin(); await sleep(150); const s = load();
      if (s.tokens.some((t) => t.status === 'CALLED' && t.staff_id === me.id)) {
        throw fail('Finish your current token before calling the next one.', 409);
      }
      const t = waitingOf(s, Number(p.service_id))[0];
      if (!t) throw fail('No waiting tokens in the queue for this service.', 404);
      t.status = 'CALLED'; t.counter_id = Number(p.counter_id); t.staff_id = me.id; t.called_at = Date.now();
      save(s);
      return { token_id: t.token_id, token_number: t.token_number, citizen_name: t.citizen_name,
        citizen_phone: t.citizen_phone, service_name: svc(t.service_id).service_name, called_at: t.called_at };
    },
    async complete(id) { return closeMock(id, 'COMPLETED'); },
    async noShow(id) { return closeMock(id, 'NO_SHOW'); },
    async recall(id) { needLogin(); const s = load(); find(s, id).recalls++; save(s); return { success: true }; }
  };

  window.CQ_API = { ...(C.USE_MOCK ? mock : real), session, logout };
  window.CQ_MOCK_KEY = KEY;
})();