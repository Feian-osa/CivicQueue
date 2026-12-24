// Admin screen: employees (add, assign counter, reset password, disable), daily report, activity log.
// The server checks the ADMIN role on every call. This page only hides things for convenience.
(() => {
  const C = window.CQ_CONFIG, api = window.CQ_API;
  const me = api.session();
  if (!me) { location.replace('login.html'); return; }
  if (me.role !== 'ADMIN') { location.replace('staff.html'); return; }

  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const st = { staff: [], counters: [], editing: null, noteTimer: null };
  const time = (v) => (v ? new Date(v).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—');
  const stamp = (v) => new Date(v).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const mins = (v) => (v === null || v === undefined ? '—' : `${v} min`);

  function notify(msg, kind) {
    const n = $('#note'); n.textContent = msg; n.hidden = false; n.className = kind === 'error' ? 'warn' : 'hint';
    n.style.marginBottom = '1rem'; clearTimeout(st.noteTimer); st.noteTimer = setTimeout(() => { n.hidden = true; }, 6000);
  }
  const td = (text, cls) => el('td', cls, text);
  const row = (...cells) => { const tr = el('tr'); cells.forEach((c) => tr.append(c)); return tr; };

  // ---------- tabs ----------
  function showTab(name) {
    ['staff', 'report', 'audit'].forEach((t) => {
      $('#tab-' + t).hidden = t !== name;
      document.querySelector(`[data-tab=${t}]`).setAttribute('aria-pressed', String(t === name));
    });
    if (name === 'staff') loadStaff(); else if (name === 'report') loadReport(); else loadAudit();
  }

  // ---------- employees ----------
  async function loadStaff() {
    try { const d = await api.adminStaff(); st.staff = d.staff; st.counters = d.counters; renderStaff(); fillCounterSelect(); }
    catch (e) { notify(e.message, 'error'); }
  }
  function renderStaff() {
    $('#staff-rows').replaceChildren(...st.staff.map((s) => {
      const edit = el('button', 'chip', 'Edit'); edit.type = 'button';
      edit.setAttribute('aria-label', `Edit ${s.full_name}`); edit.onclick = () => startEdit(s);
      const badge = el('span', s.is_active ? 'badge' : 'badge off', s.is_active ? 'Active' : 'Disabled');
      const tr = row(td(s.full_name), td(s.username), td(s.role), td(s.counter_name || '—'), el('td'), el('td'));
      tr.children[4].append(badge); tr.children[5].append(edit);
      if (!s.is_active) tr.className = 'off';
      return tr;
    }));
  }
  function fillCounterSelect() {
    const sel = $('#f-counter'), editing = st.editing, keep = sel.value;
    sel.replaceChildren(new Option('No counter', ''));
    st.counters.forEach((c) => {
      const owner = st.staff.find((s) => s.counter_id === c.counter_id && (!editing || s.staff_id !== editing.staff_id));
      const o = new Option(owner ? `${c.name} (taken by ${owner.full_name})` : c.name, c.counter_id);
      o.disabled = !!owner; sel.append(o);
    });
    sel.value = keep; syncRole();
  }
  function syncRole() {                                   // admins do not sit at a counter
    const isAdmin = $('#f-role').value === 'ADMIN';
    $('#f-counter').disabled = isAdmin; if (isAdmin) $('#f-counter').value = '';
  }
  function resetForm() {
    st.editing = null; $('#staff-form').reset();
    $('#form-title').textContent = 'Add employee'; $('#save').textContent = 'Add employee';
    $('#pass-label').textContent = 'Password (at least 8 characters)';
    $('#f-user').readOnly = false; $('#active-row').hidden = true; $('#cancel').hidden = true; $('#form-msg').hidden = true;
    fillCounterSelect();
  }
  function startEdit(s) {
    st.editing = s; fillCounterSelect();
    $('#form-title').textContent = `Edit ${s.full_name}`; $('#save').textContent = 'Save changes';
    $('#f-name').value = s.full_name; $('#f-user').value = s.username; $('#f-user').readOnly = true;
    $('#f-pass').value = ''; $('#pass-label').textContent = 'New password (leave empty to keep the current one)';
    $('#f-role').value = s.role; $('#f-counter').value = s.counter_id || ''; syncRole();
    $('#f-active').checked = !!s.is_active; $('#active-row').hidden = false; $('#cancel').hidden = false; $('#form-msg').hidden = true;
    $('#f-name').focus();
  }
  async function saveStaff(e) {
    e.preventDefault();
    const msg = $('#form-msg'); msg.hidden = true;
    const body = { full_name: $('#f-name').value.trim(), role: $('#f-role').value,
      counter_id: $('#f-counter').value === '' ? null : Number($('#f-counter').value) };
    const pass = $('#f-pass').value;
    const btn = $('#save'); btn.disabled = true;
    try {
      if (st.editing) {
        const s = st.editing, change = {};
        if (body.full_name !== s.full_name) change.full_name = body.full_name;
        if (body.role !== s.role) change.role = body.role;
        if (body.counter_id !== (s.counter_id || null)) change.counter_id = body.counter_id;
        if ($('#f-active').checked !== !!s.is_active) change.is_active = $('#f-active').checked;
        if (pass) change.password = pass;
        if (!Object.keys(change).length) { msg.textContent = 'Nothing has changed.'; msg.hidden = false; return; }
        await api.adminUpdateStaff(s.staff_id, change);
        notify(`Saved changes for ${s.full_name}`);
      } else {
        await api.adminCreateStaff({ ...body, username: $('#f-user').value.trim(), password: pass });
        notify(`Added ${body.full_name}`);
      }
      resetForm(); await loadStaff();
    } catch (err) { msg.textContent = err.message; msg.hidden = false; }
    finally { btn.disabled = false; }
  }

  // ---------- daily report ----------
  async function loadReport() {
    try {
      const date = $('#r-date').value || undefined, d = await api.adminReport(date), s = d.summary;
      const box = (n, label) => { const b = el('div', 'stat'); b.append(el('b', null, String(n)), el('span', null, label)); return b; };
      $('#stats').replaceChildren(box(s.issued, 'Tokens issued'), box(s.completed, 'Completed'), box(s.no_show, 'No-shows'),
        box(s.cancelled, 'Left the queue'), box(s.waiting + s.serving, 'Still waiting or served'),
        box(mins(s.avg_wait_min), 'Average wait'), box(mins(s.avg_service_min), 'Average service time'));
      $('#per-staff').replaceChildren(...(d.per_staff.length ? d.per_staff.map((p) =>
        row(td(p.full_name), td(p.counter_name || '—'), td(p.completed), td(p.no_show), td(mins(p.avg_service_min)))) : [row(td('No one served anyone on this date.'))]));
      $('#tokens').replaceChildren(...d.tokens.map((t) => row(td(t.token_number, 'mono'), td(t.service_name), td(t.status),
        td(t.staff_name || '—'), td(t.counter_name || '—'), td(time(t.created_at)), td(time(t.called_at)), td(time(t.completed_at)))));
    } catch (e) { notify(e.message, 'error'); }
  }

  // ---------- activity log ----------
  async function loadAudit() {
    try {
      const rows = await api.adminAudit();
      $('#audit-rows').replaceChildren(...rows.map((a) => row(td(stamp(a.happened_at)), td(a.staff_name || '—'), td(a.action, 'mono'), td(a.target || ''), td(a.details || ''))));
    } catch (e) { notify(e.message, 'error'); }
  }

  // ---------- start ----------
  $('#admin-name').textContent = me.name;
  $('#logout').onclick = async () => { try { await api.signOut(); } catch (e) { notify(e.message, 'error'); } };
  document.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => showTab(b.dataset.tab); });
  $('#staff-form').addEventListener('submit', saveStaff);
  $('#cancel').onclick = resetForm;
  $('#f-role').onchange = syncRole;
  $('#r-date').value = new Date().toLocaleDateString('en-CA'); $('#r-date').onchange = loadReport;
  loadStaff();
})();
