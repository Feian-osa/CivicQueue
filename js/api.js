// One place for every server call. Pages only use window.CQ_API.
// USE_MOCK=true  -> fake backend stored in the browser. Demo staff logins (password demo1234):
//                   ram_staff (Counter 1), sita_staff (Counter 2), office_admin (no counter)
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
  const patch = (path, data) => http(path, { method: 'PATCH', body: JSON.stringify(data || {}) });

  const real = {
    async login(username, password) {
      const d = (await post('/api/auth/login', { username, password })).data;
      saveSession(d.token, d.staff);
      return d.staff;
    },
    async signOut() { await post('/api/auth/logout'); logout(); },           // closes your counter, then leaves
    services:     async () => (await http('/api/services')).data,
    createToken:  async (p) => (await post('/api/tokens', p)).data,
    getToken:     async (id) => (await http(`/api/tokens/${id}`)).data,
    cancelToken:  (id) => post(`/api/tokens/${id}/cancel`),
    summary:      async () => (await http('/api/summary')).data,
    // staff: the counter always comes from who you are, never from the browser
    queue:        async () => (await http('/api/queue')).data,
    callNext:     async () => (await post('/api/tokens/call')).data,
    complete:     async (id, callNext) => (await post('/api/tokens/complete', { token_id: id, call_next: !!callNext })).data,
    noShow:       async (id) => (await post('/api/tokens/no-show', { token_id: id })).data,
    recall:       async (id) => (await post('/api/tokens/recall', { token_id: id })).data,
    closeCounter: () => post('/api/counter/close'),
    openCounter:  () => post('/api/counter/open'),
    // waiting-room display board (public, no personal data)
    board:        async () => (await http('/api/board')).data,
    // admin only (the server checks the role on every call)
    adminStaff:       async () => (await http('/api/admin/staff')).data,
    adminCreateStaff: async (b) => (await post('/api/admin/staff', b)).data,
    adminUpdateStaff: async (id, b) => (await patch(`/api/admin/staff/${id}`, b)).data,
    adminReport:      async (date) => (await http('/api/admin/report' + (date ? `?date=${encodeURIComponent(date)}` : ''))).data,
    adminAudit:       async () => (await http('/api/admin/audit')).data
  };

  // ---------- mock server (same rules as the real one) ----------
  const KEY = 'cq_mock_v2';
  const ALIVE_MS = 90 * 1000, MAX_RECALLS = 3;
  const MOCK_USERS = {
    ram_staff:    { password: 'demo1234', id: 1, name: 'Ram Kumar',    role: 'STAFF', counter_id: 1 },
    sita_staff:   { password: 'demo1234', id: 2, name: 'Sita Sharma',  role: 'STAFF', counter_id: 2 },
    office_admin: { password: 'demo1234', id: 3, name: 'Office Admin', role: 'ADMIN', counter_id: null }
  };
  const SERVICES = [
    { service_id: 1, service_name: 'New Driving License', estimated_duration_minutes: 20 },
    { service_id: 2, service_name: 'License Renewal', estimated_duration_minutes: 15 },
    { service_id: 3, service_name: 'Document Verification', estimated_duration_minutes: 10 }
  ];
  const svc = (id) => SERVICES.find((s) => s.service_id === id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fail = (msg, status) => { const e = new Error(msg); e.status = status; return e; };
  const needLogin = () => { const me = session(); if (!me) throw fail('Login required', 401); return me; };
  const cname = (id) => `Counter ${id}`;

  function addToken(s, name, phone, sid) {
    const day = new Date().toDateString();
    if (s.day !== day) { s.day = day; s.dayCount = 0; }              // numbers restart every day
    const n = ++s.dayCount;
    const t = { token_id: ++s.seq, token_number: `A-${String(n).padStart(3, '0')}`, citizen_name: name, citizen_phone: phone,
      service_id: sid, status: 'WAITING', counter_id: null, staff_id: null, created_at: Date.now(), called_at: null, recalls: 0 };
    s.tokens.push(t);
    return t;
  }
  function load() {
    try { const s = JSON.parse(localStorage.getItem(KEY)); if (s) return s; } catch (_) {}
    const s = { seq: 0, day: '', dayCount: 0, tokens: [],
      counters: { 1: { status: 'CLOSED', seen: 0 }, 2: { status: 'CLOSED', seen: 0 }, 3: { status: 'CLOSED', seen: 0 } } };
    addToken(s, 'Gita Karki', '9800000010', 1);
    addToken(s, 'Hari KC', '9800000020', 1);
    addToken(s, 'Mina Gurung', '9800000030', 2);
    save(s);
    return s;
  }
  const save = (s) => localStorage.setItem(KEY, JSON.stringify(s));
  const find = (s, id) => { const t = s.tokens.find((x) => x.token_id === Number(id)); if (!t) throw fail('Token not found', 404); return t; };
  const waiting = (s) => s.tokens.filter((t) => t.status === 'WAITING');
  const servingOf = (s, staffId) => s.tokens.find((t) => t.status === 'CALLED' && t.staff_id === staffId);
  const openCount = (s) => Object.values(s.counters).filter((c) => c.status !== 'CLOSED' && Date.now() - c.seen < ALIVE_MS).length;
  const myCounter = (me) => { if (!me.counter_id) throw fail('You are not assigned to a counter. Ask an admin.', 400); return me.counter_id; };

  function waitInfo(s, t) {
    const ahead = waiting(s).filter((x) => x.token_id < t.token_id);
    const total = ahead.reduce((n, x) => n + svc(x.service_id).estimated_duration_minutes, 0);
    const open = openCount(s);
    return { position: ahead.length + 1, ahead: ahead.length, est_wait_minutes: open ? Math.ceil(total / open) : null };
  }
  function claimNext(s, me, counterId) {
    const t = waiting(s)[0];
    if (!t) return null;
    t.status = 'CALLED'; t.counter_id = counterId; t.staff_id = me.id; t.called_at = Date.now(); t.recalls = 0;
    s.counters[counterId].status = 'BUSY'; s.counters[counterId].seen = Date.now();
    return { token_id: t.token_id, token_number: t.token_number, citizen_name: t.citizen_name, citizen_phone: t.citizen_phone,
      service_name: svc(t.service_id).service_name, counter_id: counterId, called_at: t.called_at, recalls: 0 };
  }
  function closeMock(id, status, callNext) {
    const me = needLogin(); const s = load(); const t = find(s, id);
    if (t.status !== 'CALLED' || (t.staff_id !== me.id && me.role !== 'ADMIN')) {
      throw fail("Token not found, not in 'CALLED' status, or called by another staff member.", 403);
    }
    t.status = status;
    if (s.counters[t.counter_id].status === 'BUSY') s.counters[t.counter_id].status = 'OPEN';
    let next = null;
    if (callNext && t.staff_id === me.id && s.counters[t.counter_id].status !== 'CLOSED') next = claimNext(s, me, t.counter_id);
    save(s);
    return { token_id: t.token_id, status, next };
  }

  const needsRealServer = async () => { throw fail('The admin page needs the real server. In js/config.js set USE_MOCK to false.', 400); };

  const mock = {
    adminStaff: needsRealServer, adminCreateStaff: needsRealServer, adminUpdateStaff: needsRealServer,
    adminReport: needsRealServer, adminAudit: needsRealServer,
    async board() {
      await sleep(60); const s = load();
      return {
        counters: Object.keys(s.counters).map((id) => {
          const c = s.counters[id], t = s.tokens.find((x) => x.status === 'CALLED' && x.counter_id === Number(id));
          const alive = c.status !== 'CLOSED' && Date.now() - c.seen < ALIVE_MS;
          return { name: cname(id), token_number: t ? t.token_number : null, state: t ? 'SERVING' : alive ? 'FREE' : 'CLOSED' };
        }),
        next: waiting(s).slice(0, 6).map((t) => t.token_number), waiting: waiting(s).length, open_counters: openCount(s)
      };
    },
    async login(username, password) {
      await sleep(300);
      const u = MOCK_USERS[username];
      if (!u || u.password !== password) throw fail('Invalid username or password', 401);
      if (u.counter_id) {
        const s = load();
        s.counters[u.counter_id] = { status: servingOf(s, u.id) ? 'BUSY' : 'OPEN', seen: Date.now() };
        save(s);
      }
      const staff = { id: u.id, name: u.name, role: u.role, counter_id: u.counter_id, counter_name: u.counter_id ? cname(u.counter_id) : null };
      saveSession('mock-token', staff);
      return staff;
    },
    async signOut() {
      const me = needLogin(); const s = load();
      if (me.counter_id) {
        if (servingOf(s, me.id)) throw fail('Finish or mark no-show for your current citizen before logging out.', 409);
        s.counters[me.counter_id].status = 'CLOSED'; save(s);
      }
      logout();
    },
    async services() { await sleep(150); return SERVICES; },
    async createToken(p) {
      await sleep(250);
      const s = load();
      const t = addToken(s, p.citizen_name, p.citizen_phone, Number(p.service_id));
      save(s);
      const w = waitInfo(s, t);
      return { token_id: t.token_id, token_number: t.token_number, citizen_name: t.citizen_name,
        queue_position: w.position, ahead: w.ahead, est_wait_minutes: w.est_wait_minutes };
    },
    async getToken(id) {
      await sleep(80); const s = load(); const t = find(s, id);
      const w = t.status === 'WAITING' ? waitInfo(s, t) : { position: 0, ahead: 0, est_wait_minutes: 0 };
      return { token_id: t.token_id, token_number: t.token_number, status: t.status, service_id: t.service_id,
        service_name: svc(t.service_id).service_name, ...w, counter_name: t.counter_id ? cname(t.counter_id) : null, recalls: t.recalls };
    },
    async cancelToken(id) {
      const s = load(); const t = find(s, id);
      if (t.status === 'WAITING' || t.status === 'CALLED') {
        if (t.status === 'CALLED' && s.counters[t.counter_id].status === 'BUSY') s.counters[t.counter_id].status = 'OPEN';
        t.status = 'CANCELLED';
      }
      save(s); return { success: true };
    },
    async summary() {
      await sleep(80); const s = load();
      const called = s.tokens.filter((t) => t.status === 'CALLED').sort((a, b) => b.called_at - a.called_at)[0];
      return { now_serving: called ? called.token_number : null, waiting: waiting(s).length, open_counters: openCount(s) };
    },
    async queue() {
      const me = needLogin(); await sleep(80); const s = load();
      if (me.counter_id && s.counters[me.counter_id].status !== 'CLOSED') { s.counters[me.counter_id].seen = Date.now(); save(s); }
      const sv = servingOf(s, me.id);
      return {
        counter: me.counter_id ? { id: me.counter_id, name: cname(me.counter_id), status: s.counters[me.counter_id].status } : null,
        waiting: waiting(s).map((t) => ({ token_id: t.token_id, token_number: t.token_number, citizen_name: t.citizen_name,
          service_name: svc(t.service_id).service_name, waited_minutes: Math.floor((Date.now() - t.created_at) / 60000) })),
        serving: sv ? { token_id: sv.token_id, token_number: sv.token_number, citizen_name: sv.citizen_name,
          citizen_phone: sv.citizen_phone, service_name: svc(sv.service_id).service_name, called_at: sv.called_at, recalls: sv.recalls } : null,
        max_recalls: MAX_RECALLS
      };
    },
    async callNext() {
      const me = needLogin(); const cid = myCounter(me); await sleep(150); const s = load();
      if (s.counters[cid].status === 'CLOSED') throw fail('Your counter is closed. Reopen it to call tokens.', 409);
      const active = servingOf(s, me.id);
      if (active) throw fail(`Finish ${active.token_number} before calling the next token`, 409);
      const next = claimNext(s, me, cid);
      if (!next) throw fail('Nobody is waiting right now.', 404);
      save(s); return next;
    },
    async complete(id, callNext) { return closeMock(id, 'COMPLETED', callNext); },
    async noShow(id) { return closeMock(id, 'NO_SHOW', false); },
    async recall(id) {
      const me = needLogin(); const s = load(); const t = find(s, id);
      if (t.status !== 'CALLED' || (t.staff_id !== me.id && me.role !== 'ADMIN')) throw fail('Token not found or called by another staff member.', 403);
      if (t.recalls >= MAX_RECALLS) throw fail(`Already recalled ${MAX_RECALLS} times. Mark this citizen as a no-show.`, 409);
      t.recalls += 1; save(s); return { recalls: t.recalls, max_recalls: MAX_RECALLS };
    },
    async closeCounter() {
      const me = needLogin(); const cid = myCounter(me); const s = load();
      if (servingOf(s, me.id)) throw fail('Finish or mark no-show for your current citizen before closing the counter.', 409);
      s.counters[cid].status = 'CLOSED'; save(s); return { success: true };
    },
    async openCounter() {
      const me = needLogin(); const cid = myCounter(me); const s = load();
      s.counters[cid] = { status: 'OPEN', seen: Date.now() }; save(s); return { success: true };
    }
  };

  window.CQ_API = { ...(C.USE_MOCK ? mock : real), session, logout };
  window.CQ_MOCK_KEY = KEY;
})();
