require('dotenv').config();
const cors = require('cors');
const express = require('express');
const mysql = require('mysql2');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { rateLimit } = require('express-rate-limit');
const app = express();

app.use(express.json());
// Only allow your own frontend. VS Code Live Server runs on port 5500. Change this if yours is different.
app.use(cors({ origin: ['http://127.0.0.1:5500', 'http://localhost:5500'] }));

const pdb = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME
}).promise();

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) { console.error('Missing JWT_SECRET in .env'); process.exit(1); }

const COUNTER_ALIVE_SECONDS = 90;  // a counter counts as open only if its staff screen checked in this recently
const MAX_RECALLS = 3;             // after this many recalls, staff should mark the citizen as a no-show
const ALIVE = `status IN ('OPEN','BUSY') AND last_seen >= NOW() - INTERVAL ${COUNTER_ALIVE_SECONDS} SECOND`;

// ======================= helpers =======================
const serverError = (res, e) => { console.error(e); res.status(500).json({ success: false, error: 'Server error' }); };

// Who did what, and when. Never blocks the real action if writing the log fails.
async function audit(staffId, action, target = null, details = null) {
  try {
    await pdb.execute('INSERT INTO audit_log (staff_id, action, target, details) VALUES (?, ?, ?, ?)',
      [staffId, action, target, details]);
  } catch (e) { console.error('Audit log failed:', e.message); }
}

async function loadStaff(id) {
  const [rows] = await pdb.execute(
    `SELECT s.staff_id, s.full_name, s.role, s.is_active, s.counter_id, c.counter_number, c.status AS counter_status
     FROM staff s LEFT JOIN counters c ON c.counter_id = s.counter_id WHERE s.staff_id = ?`, [id]);
  return rows[0] || null;
}

// Position, people ahead and estimated wait for a waiting token.
// One combined line: everyone waits in the same queue, whatever the service.
async function waitInfo(tokenId, ex = pdb) {
  const [[a]] = await ex.execute("SELECT COUNT(*) AS ahead FROM tokens WHERE status = 'WAITING' AND token_id < ?", [tokenId]);
  const [[b]] = await ex.execute(
    `SELECT COALESCE(SUM(s.estimated_duration_minutes), 0) AS total
     FROM tokens w JOIN services s ON s.service_id = w.service_id
     WHERE w.status = 'WAITING' AND w.token_id < ?`, [tokenId]);
  const [[c]] = await ex.execute(`SELECT COUNT(*) AS n FROM counters WHERE ${ALIVE}`);
  const ahead = Number(a.ahead), open = Number(c.n);
  // total service time of the people ahead, shared between the counters that are open right now
  return { position: ahead + 1, ahead, est_wait_minutes: open ? Math.ceil(Number(b.total) / open) : null, open_counters: open };
}

// Takes the person who has waited longest. Must run inside a transaction.
async function claimNext(conn, staffId, counterId) {
  const [rows] = await conn.execute(
    `SELECT t.token_id, t.token_number, t.citizen_name, t.citizen_phone, s.service_name
     FROM tokens t JOIN services s ON s.service_id = t.service_id
     WHERE t.status = 'WAITING' ORDER BY t.token_id LIMIT 1 FOR UPDATE OF t SKIP LOCKED`);
  if (!rows.length) return null;
  await conn.execute(
    `UPDATE tokens SET status = 'CALLED', counter_id = ?, staff_id = ?, called_at = CURRENT_TIMESTAMP, recalls = 0
     WHERE token_id = ?`, [counterId, staffId, rows[0].token_id]);
  await conn.execute("UPDATE counters SET status = 'BUSY', last_seen = NOW() WHERE counter_id = ?", [counterId]);
  return { ...rows[0], counter_id: counterId, called_at: Date.now(), recalls: 0 };
}

// Tokens still waiting or being served from an earlier day cannot be served today. Close them.
async function cleanupOldTokens() {
  try {
    const [r] = await pdb.execute(
      `UPDATE tokens SET status = 'NO_SHOW', completed_at = CURRENT_TIMESTAMP
       WHERE status IN ('WAITING', 'CALLED') AND token_date < CURDATE()`);
    if (r.affectedRows) console.log(`Closed ${r.affectedRows} token(s) left over from earlier days`);
  } catch (e) { console.error('Cleanup failed:', e.message); }
}

// ======================= LOGIN (authentication) =======================
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10); // keeps timing equal when the username doesn't exist
const loginLimiter = rateLimit({
  // only FAILED attempts count (10 per 15 minutes per computer), so a morning rush of staff logging in is never blocked
  windowMs: 15 * 60 * 1000, limit: 10, skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false,
  message: { success: false, error: 'Too many attempts. Try again in 15 minutes.' }
});
const publicLimiter = rateLimit({
  windowMs: 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false,
  message: { success: false, error: 'Too many requests. Please wait a minute.' }
});

app.post('/api/auth/login', loginLimiter, async (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    return res.status(400).json({ success: false, error: 'Username and password are required' });
  }
  try {
    const [rows] = await pdb.execute(
      `SELECT s.staff_id, s.full_name, s.password_hash, s.role, s.is_active, s.counter_id, c.counter_number
       FROM staff s LEFT JOIN counters c ON c.counter_id = s.counter_id WHERE s.username = ?`, [username.trim()]);
    const user = rows[0];
    const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !ok || !user.is_active) {      // a disabled account gets the same answer as a wrong password
      await audit(user ? user.staff_id : null, 'LOGIN_FAILED', username.trim().slice(0, 50));
      return res.status(401).json({ success: false, error: 'Invalid username or password' });
    }

    // Sitting down at the desk opens the counter (BUSY if a citizen is still being served from before).
    if (user.counter_id) {
      await pdb.execute(
        `UPDATE counters SET last_seen = NOW(),
           status = CASE WHEN EXISTS (SELECT 1 FROM tokens WHERE staff_id = ? AND status = 'CALLED') THEN 'BUSY' ELSE 'OPEN' END
         WHERE counter_id = ?`, [user.staff_id, user.counter_id]);
    }
    await audit(user.staff_id, 'LOGIN');
    const token = jwt.sign(
      { sub: String(user.staff_id), name: user.full_name, role: user.role }, JWT_SECRET, { expiresIn: '8h' });
    res.json({ success: true, data: { token, staff: {
      id: user.staff_id, name: user.full_name, role: user.role, counter_id: user.counter_id, counter_name: user.counter_number } } });
  } catch (e) { serverError(res, e); }
});

// ======================= PERMISSION CHECKS (authorization) =======================
async function requireAuth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ success: false, error: 'Login required' });
  let p;
  try { p = jwt.verify(token, JWT_SECRET); }
  catch (_) { return res.status(401).json({ success: false, error: 'Session expired. Please log in again.' }); }
  try {
    // Role and "active" come from the database on every request, so disabling an account or
    // changing a role takes effect immediately, not when the 8-hour login expires.
    const me = await loadStaff(Number(p.sub));
    if (!me || !me.is_active) return res.status(401).json({ success: false, error: 'This account is not active. Contact an admin.' });
    req.staff = { id: me.staff_id, name: me.full_name, role: me.role };
    next();
  } catch (e) { serverError(res, e); }
}
const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.staff.role) ? next()
    : res.status(403).json({ success: false, error: 'You do not have permission to do that' });

// The counter always comes from the database (who you are), never from the browser.
async function requireCounter(req, res, next) {
  try {
    const me = await loadStaff(req.staff.id);
    if (!me) return res.status(401).json({ success: false, error: 'Account not found. Please log in again.' });
    if (!me.counter_id) return res.status(400).json({ success: false, error: 'You are not assigned to a counter. Ask an admin.' });
    req.counter = { id: me.counter_id, name: me.counter_number, status: me.counter_status };
    next();
  } catch (e) { serverError(res, e); }
}

app.post('/api/auth/logout', requireAuth, async (req, res) => {
  try {
    const me = await loadStaff(req.staff.id);
    if (me && me.counter_id) {
      const [active] = await pdb.execute("SELECT 1 FROM tokens WHERE staff_id = ? AND status = 'CALLED' LIMIT 1", [me.staff_id]);
      if (active.length) {
        return res.status(409).json({ success: false, error: 'Finish or mark no-show for your current citizen before logging out.' });
      }
      await pdb.execute("UPDATE counters SET status = 'CLOSED' WHERE counter_id = ?", [me.counter_id]);
    }
    await audit(req.staff.id, 'LOGOUT');
    res.json({ success: true });
  } catch (e) { serverError(res, e); }
});

// ======================= PUBLIC ROUTES (citizens) =======================
app.get('/api/services', async (req, res) => {
  try {
    const [rows] = await pdb.execute(
      'SELECT service_id, service_name, estimated_duration_minutes FROM services WHERE is_active = TRUE');
    res.json({ success: true, data: rows });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Database error' }); }
});

app.post('/api/tokens', publicLimiter, async (req, res) => {
  const { citizen_name, citizen_phone, service_id } = req.body || {};
  const name = typeof citizen_name === 'string' ? citizen_name.trim() : '';
  const phone = typeof citizen_phone === 'string' ? citizen_phone.replace(/[\s-]/g, '') : '';
  const sid = Number(service_id);
  if (!name || name.length > 100) return res.status(400).json({ error: 'Enter a valid name' });
  if (!/^\d{10}$/.test(phone)) return res.status(400).json({ error: 'Enter a 10-digit phone number' });
  if (!Number.isInteger(sid) || sid < 1) return res.status(400).json({ error: 'Choose a service' });

  const conn = await pdb.getConnection();
  try {
    const [svc] = await conn.execute('SELECT service_id FROM services WHERE service_id = ? AND is_active = TRUE', [sid]);
    if (!svc.length) return res.status(400).json({ error: 'Unknown service' });

    await conn.beginTransaction();
    // Today's next number. This increment is atomic, so two citizens can never get the same number.
    await conn.execute(
      `INSERT INTO token_sequence (seq_date, last_number) VALUES (CURDATE(), LAST_INSERT_ID(1))
       ON DUPLICATE KEY UPDATE last_number = LAST_INSERT_ID(last_number + 1)`);
    const [[seq]] = await conn.query('SELECT LAST_INSERT_ID() AS n');
    const tokenNumber = `A-${String(seq.n).padStart(3, '0')}`;
    const [ins] = await conn.execute(
      `INSERT INTO tokens (token_number, token_date, citizen_name, citizen_phone, service_id, status)
       VALUES (?, CURDATE(), ?, ?, ?, 'WAITING')`, [tokenNumber, name, phone, sid]);
    await conn.commit();

    const w = await waitInfo(ins.insertId, conn);   // same connection: asking the pool for another could deadlock under load
    res.status(201).json({ success: true, message: 'Token generated successfully', data: {
      token_id: ins.insertId, token_number: tokenNumber, citizen_name: name,
      queue_position: w.position, ahead: w.ahead, est_wait_minutes: w.est_wait_minutes } });
  } catch (e) {
    await conn.rollback().catch(() => {});
    console.error(e);
    res.status(500).json({ error: 'Failed to generate token' });
  } finally {
    conn.release();
  }
});

// Live status for the citizen's ticket. Returns NO name or phone.
app.get('/api/tokens/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ success: false, error: 'Invalid token' });
  try {
    const [rows] = await pdb.execute(
      `SELECT t.token_id, t.token_number, t.status, t.service_id, t.recalls, s.service_name, c.counter_number
       FROM tokens t JOIN services s ON s.service_id = t.service_id
       LEFT JOIN counters c ON c.counter_id = t.counter_id WHERE t.token_id = ?`, [id]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'Token not found' });
    const t = rows[0];
    const w = t.status === 'WAITING' ? await waitInfo(id) : { position: 0, ahead: 0, est_wait_minutes: 0 };
    res.json({ success: true, data: {
      token_id: t.token_id, token_number: t.token_number, status: t.status, service_id: t.service_id,
      service_name: t.service_name, position: w.position, ahead: w.ahead, est_wait_minutes: w.est_wait_minutes,
      counter_name: t.counter_number, recalls: t.recalls } });
  } catch (e) { serverError(res, e); }
});

// Citizen leaves the queue.
app.post('/api/tokens/:id/cancel', publicLimiter, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ success: false, error: 'Invalid token' });
  try {
    const [rows] = await pdb.execute('SELECT status, counter_id FROM tokens WHERE token_id = ?', [id]);
    const [r] = await pdb.execute(
      `UPDATE tokens SET status = 'CANCELLED', completed_at = CURRENT_TIMESTAMP
       WHERE token_id = ? AND status IN ('WAITING', 'CALLED')`, [id]);
    if (!r.affectedRows) return res.status(404).json({ success: false, error: 'Token not found or already finished' });
    if (rows[0].status === 'CALLED' && rows[0].counter_id) {   // the desk is free again
      await pdb.execute("UPDATE counters SET status = 'OPEN' WHERE counter_id = ? AND status = 'BUSY'", [rows[0].counter_id]);
    }
    res.json({ success: true });
  } catch (e) { serverError(res, e); }
});

// "Now serving" and total waiting, shown on the citizen form.
app.get('/api/summary', async (req, res) => {
  try {
    const [nowRows] = await pdb.execute("SELECT token_number FROM tokens WHERE status = 'CALLED' ORDER BY called_at DESC LIMIT 1");
    const [[w]] = await pdb.execute("SELECT COUNT(*) AS n FROM tokens WHERE status = 'WAITING'");
    const [[c]] = await pdb.execute(`SELECT COUNT(*) AS n FROM counters WHERE ${ALIVE}`);
    res.json({ success: true, data: { now_serving: nowRows[0] ? nowRows[0].token_number : null,
      waiting: Number(w.n), open_counters: Number(c.n) } });
  } catch (e) { serverError(res, e); }
});

// ======================= STAFF ROUTES (login required) =======================
// Everything the staff screen needs. Calling this also tells the system your counter is still staffed.
app.get('/api/queue', requireAuth, async (req, res) => {
  try {
    const me = await loadStaff(req.staff.id);
    if (!me) return res.status(401).json({ success: false, error: 'Account not found. Please log in again.' });
    if (me.counter_id) {
      await pdb.execute("UPDATE counters SET last_seen = NOW() WHERE counter_id = ? AND status <> 'CLOSED'", [me.counter_id]);
    }
    const [waiting] = await pdb.execute(
      `SELECT t.token_id, t.token_number, t.citizen_name, s.service_name,
              TIMESTAMPDIFF(MINUTE, t.created_at, NOW()) AS waited_minutes
       FROM tokens t JOIN services s ON s.service_id = t.service_id
       WHERE t.status = 'WAITING' ORDER BY t.token_id`);
    const [serving] = await pdb.execute(
      `SELECT t.token_id, t.token_number, t.citizen_name, t.citizen_phone, t.called_at, t.recalls, s.service_name
       FROM tokens t JOIN services s ON s.service_id = t.service_id
       WHERE t.status = 'CALLED' AND t.staff_id = ? LIMIT 1`, [req.staff.id]);
    res.json({ success: true, data: {
      counter: me.counter_id ? { id: me.counter_id, name: me.counter_number, status: me.counter_status } : null,
      waiting, serving: serving[0] || null, max_recalls: MAX_RECALLS } });
  } catch (e) { serverError(res, e); }
});

app.post('/api/tokens/call', requireAuth, requireCounter, async (req, res) => {
  if (req.counter.status === 'CLOSED') {
    return res.status(409).json({ success: false, error: 'Your counter is closed. Reopen it to call tokens.' });
  }
  const conn = await pdb.getConnection();
  try {
    const [active] = await conn.execute(
      "SELECT token_number FROM tokens WHERE staff_id = ? AND status = 'CALLED' LIMIT 1", [req.staff.id]);
    if (active.length) {
      return res.status(409).json({ success: false, error: `Finish ${active[0].token_number} before calling the next token` });
    }
    await conn.beginTransaction();
    const next = await claimNext(conn, req.staff.id, req.counter.id);
    if (!next) {
      await conn.rollback();
      return res.status(404).json({ success: false, message: 'Nobody is waiting right now.' });
    }
    await conn.commit();
    await audit(req.staff.id, 'CALL', next.token_number, req.counter.name);
    res.json({ success: true, data: next });
  } catch (e) {
    await conn.rollback().catch(() => {});
    serverError(res, e);
  } finally {
    conn.release();
  }
});

// "complete" and "no-show" share one handler.
// Only the staff member who called the token (or an ADMIN) may close it.
// Send call_next: true to close it and call the next citizen in one step.
const closeToken = (newStatus) => async (req, res) => {
  const { token_id, call_next } = req.body || {};
  if (!token_id) return res.status(400).json({ success: false, error: 'Token ID is required' });
  const conn = await pdb.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute(
      "SELECT token_id, token_number, staff_id, counter_id FROM tokens WHERE token_id = ? AND status = 'CALLED' FOR UPDATE", [token_id]);
    const t = rows[0];
    if (!t || (req.staff.role !== 'ADMIN' && t.staff_id !== req.staff.id)) {
      await conn.rollback();
      return res.status(403).json({ success: false, message: "Token not found, not in 'CALLED' status, or called by another staff member." });
    }
    await conn.execute('UPDATE tokens SET status = ?, completed_at = CURRENT_TIMESTAMP WHERE token_id = ?', [newStatus, token_id]);
    await conn.execute("UPDATE counters SET status = 'OPEN' WHERE counter_id = ? AND status = 'BUSY'", [t.counter_id]);

    let next = null;
    if (call_next && t.staff_id === req.staff.id && t.counter_id) {
      const [cs] = await conn.execute('SELECT status FROM counters WHERE counter_id = ?', [t.counter_id]);
      if (cs.length && cs[0].status !== 'CLOSED') next = await claimNext(conn, req.staff.id, t.counter_id);
    }
    await conn.commit();
    await audit(req.staff.id, newStatus === 'COMPLETED' ? 'COMPLETE' : 'NO_SHOW', t.token_number);
    if (next) await audit(req.staff.id, 'CALL', next.token_number);
    res.json({ success: true, data: { token_id, status: newStatus, next } });
  } catch (e) {
    await conn.rollback().catch(() => {});
    serverError(res, e);
  } finally {
    conn.release();
  }
};
app.post('/api/tokens/complete', requireAuth, closeToken('COMPLETED'));
app.post('/api/tokens/no-show', requireAuth, closeToken('NO_SHOW'));

// Ring the citizen's screen again, up to MAX_RECALLS times.
app.post('/api/tokens/recall', requireAuth, async (req, res) => {
  const { token_id } = req.body || {};
  if (!token_id) return res.status(400).json({ success: false, error: 'Token ID is required' });
  try {
    const [rows] = await pdb.execute("SELECT staff_id, recalls FROM tokens WHERE token_id = ? AND status = 'CALLED'", [token_id]);
    const t = rows[0];
    if (!t || (req.staff.role !== 'ADMIN' && t.staff_id !== req.staff.id)) {
      return res.status(403).json({ success: false, message: 'Token not found or called by another staff member.' });
    }
    if (t.recalls >= MAX_RECALLS) {
      return res.status(409).json({ success: false, message: `Already recalled ${MAX_RECALLS} times. Mark this citizen as a no-show.` });
    }
    await pdb.execute('UPDATE tokens SET recalls = recalls + 1 WHERE token_id = ?', [token_id]);
    await audit(req.staff.id, 'RECALL', String(token_id), `${t.recalls + 1} of ${MAX_RECALLS}`);
    res.json({ success: true, data: { recalls: t.recalls + 1, max_recalls: MAX_RECALLS } });
  } catch (e) { serverError(res, e); }
});

// Break time: close the counter, reopen it when you are back.
app.post('/api/counter/close', requireAuth, requireCounter, async (req, res) => {
  try {
    const [active] = await pdb.execute("SELECT 1 FROM tokens WHERE staff_id = ? AND status = 'CALLED' LIMIT 1", [req.staff.id]);
    if (active.length) {
      return res.status(409).json({ success: false, error: 'Finish or mark no-show for your current citizen before closing the counter.' });
    }
    await pdb.execute("UPDATE counters SET status = 'CLOSED' WHERE counter_id = ?", [req.counter.id]);
    await audit(req.staff.id, 'COUNTER_CLOSE', req.counter.name);
    res.json({ success: true, data: { status: 'CLOSED' } });
  } catch (e) { serverError(res, e); }
});
app.post('/api/counter/open', requireAuth, requireCounter, async (req, res) => {
  try {
    await pdb.execute("UPDATE counters SET status = 'OPEN', last_seen = NOW() WHERE counter_id = ?", [req.counter.id]);
    await audit(req.staff.id, 'COUNTER_OPEN', req.counter.name);
    res.json({ success: true, data: { status: 'OPEN' } });
  } catch (e) { serverError(res, e); }
});


// ======================= WAITING-ROOM DISPLAY BOARD (public, no personal data) =======================
const boardLimiter = rateLimit({ windowMs: 60 * 1000, limit: 300, standardHeaders: true, legacyHeaders: false,
  message: { success: false, error: 'Too many requests.' } });

app.get('/api/board', boardLimiter, async (req, res) => {
  try {
    const [counters] = await pdb.execute(
      `SELECT c.counter_number, t.token_number,
              (c.status IN ('OPEN','BUSY') AND c.last_seen >= NOW() - INTERVAL ${COUNTER_ALIVE_SECONDS} SECOND) AS alive
       FROM counters c LEFT JOIN tokens t ON t.counter_id = c.counter_id AND t.status = 'CALLED'
       ORDER BY c.counter_id`);
    const [next] = await pdb.execute("SELECT token_number FROM tokens WHERE status = 'WAITING' ORDER BY token_id LIMIT 6");
    const [[w]] = await pdb.execute("SELECT COUNT(*) AS n FROM tokens WHERE status = 'WAITING'");
    res.json({ success: true, data: {
      counters: counters.map((c) => ({ name: c.counter_number, token_number: c.token_number || null,
        state: c.token_number ? 'SERVING' : Number(c.alive) ? 'FREE' : 'CLOSED' })),
      next: next.map((n) => n.token_number), waiting: Number(w.n),
      open_counters: counters.filter((c) => Number(c.alive)).length } });
  } catch (e) { serverError(res, e); }
});

// ======================= ADMIN ROUTES (ADMIN role only) =======================
const adminOnly = [requireAuth, requireRole('ADMIN')];
const USERNAME_RE = /^[a-z0-9_.-]{3,50}$/i;
const cleanName = (v) => (typeof v === 'string' ? v.trim() : '');
const badRequest = (res, error) => res.status(400).json({ success: false, error });

async function counterOwner(counterId, exceptStaffId = 0) {
  const [r] = await pdb.execute('SELECT full_name FROM staff WHERE counter_id = ? AND staff_id <> ?', [counterId, exceptStaffId]);
  return r[0] ? r[0].full_name : null;
}
async function counterExists(counterId) {
  const [r] = await pdb.execute('SELECT 1 FROM counters WHERE counter_id = ?', [counterId]);
  return r.length > 0;
}

app.get('/api/admin/staff', ...adminOnly, async (req, res) => {
  try {
    const [staff] = await pdb.execute(
      `SELECT s.staff_id, s.full_name, s.username, s.role, s.is_active, s.created_at, s.counter_id, c.counter_number AS counter_name
       FROM staff s LEFT JOIN counters c ON c.counter_id = s.counter_id ORDER BY s.staff_id`);
    const [counters] = await pdb.execute('SELECT counter_id, counter_number AS name FROM counters ORDER BY counter_id');
    res.json({ success: true, data: { staff, counters } });
  } catch (e) { serverError(res, e); }
});

app.post('/api/admin/staff', ...adminOnly, async (req, res) => {
  const b = req.body || {};
  const name = cleanName(b.full_name), username = cleanName(b.username), role = b.role || 'STAFF';
  const counterId = b.counter_id === undefined || b.counter_id === null || b.counter_id === '' ? null : Number(b.counter_id);
  if (!name || name.length > 100) return badRequest(res, 'Enter the full name (up to 100 characters).');
  if (!USERNAME_RE.test(username)) return badRequest(res, 'Username: 3 to 50 letters, numbers, dots, dashes or underscores. No spaces.');
  if (typeof b.password !== 'string' || b.password.length < 8 || Buffer.byteLength(b.password) > 72) {
    return badRequest(res, 'Password must be 8 to 72 characters.');
  }
  if (!['STAFF', 'ADMIN'].includes(role)) return badRequest(res, 'Role must be STAFF or ADMIN.');
  if (counterId !== null && role === 'ADMIN') return badRequest(res, 'Admins do not sit at a counter.');
  try {
    if (counterId !== null) {
      if (!Number.isInteger(counterId) || !(await counterExists(counterId))) return badRequest(res, 'That counter does not exist.');
      const owner = await counterOwner(counterId);
      if (owner) return res.status(409).json({ success: false, error: `That counter already belongs to ${owner}.` });
    }
    const hash = await bcrypt.hash(b.password, 12);
    const [r] = await pdb.execute(
      'INSERT INTO staff (full_name, username, password_hash, role, counter_id) VALUES (?, ?, ?, ?, ?)',
      [name, username, hash, role, counterId]);
    await audit(req.staff.id, 'STAFF_CREATE', username, `role ${role}${counterId ? ', counter ' + counterId : ''}`);
    res.status(201).json({ success: true, data: { staff_id: r.insertId } });
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ success: false, error: 'That username is already taken.' });
    serverError(res, e);
  }
});

<<<<<<< HEAD
const server = app.listen(3000, '0.0.0.0', () => {
  console.log('Server running on port 3000');
});

server.on('error', (err) => {
  console.error('Server error:', err);
});

setInterval(() => {}, 1000 * 60 * 60);
;
=======
app.patch('/api/admin/staff/:id', ...adminOnly, async (req, res) => {
  const id = Number(req.params.id), b = req.body || {};
  if (!Number.isInteger(id) || id < 1) return badRequest(res, 'Invalid staff member.');
  const conn = await pdb.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute('SELECT * FROM staff WHERE staff_id = ? FOR UPDATE', [id]);
    const cur = rows[0];
    if (!cur) { await conn.rollback(); return res.status(404).json({ success: false, error: 'Staff member not found.' }); }

    const fail = async (status, error) => { await conn.rollback(); return res.status(status).json({ success: false, error }); };
    const sets = [], vals = [], notes = [];
    let role = cur.role, active = !!cur.is_active, counter = cur.counter_id;

    if ('full_name' in b) {
      const n = cleanName(b.full_name);
      if (!n || n.length > 100) return fail(400, 'Enter the full name (up to 100 characters).');
      sets.push('full_name = ?'); vals.push(n); notes.push('name');
    }
    if ('role' in b) {
      if (!['STAFF', 'ADMIN'].includes(b.role)) return fail(400, 'Role must be STAFF or ADMIN.');
      if (id === req.staff.id && b.role !== cur.role) return fail(400, 'You cannot change your own role.');
      role = b.role;
    }
    if ('is_active' in b) {
      active = !!b.is_active;
      if (id === req.staff.id && !active) return fail(400, 'You cannot disable your own account.');
    }
    if (role === 'ADMIN') counter = null;                                   // admins do not sit at a counter
    else if ('counter_id' in b) counter = b.counter_id === null || b.counter_id === '' ? null : Number(b.counter_id);
    if (!active) counter = null;                                            // a disabled employee frees the counter

    // never leave the system without an active admin
    if (cur.role === 'ADMIN' && cur.is_active && (role !== 'ADMIN' || !active)) {
      const [[o]] = await conn.execute("SELECT COUNT(*) AS n FROM staff WHERE role = 'ADMIN' AND is_active = 1 AND staff_id <> ?", [id]);
      if (!Number(o.n)) return fail(400, 'There must always be at least one active admin.');
    }
    const counterChanges = counter !== cur.counter_id;
    const roleChanges = role !== cur.role, activeChanges = active !== !!cur.is_active;
    if (counterChanges || roleChanges || activeChanges) {
      const [serving] = await conn.execute("SELECT 1 FROM tokens WHERE staff_id = ? AND status = 'CALLED' LIMIT 1", [id]);
      if (serving.length) return fail(409, `${cur.full_name} is serving a citizen right now. Try again after that token is finished.`);
    }
    if (counter !== null && counterChanges) {
      if (!Number.isInteger(counter) || !(await counterExists(counter))) return fail(400, 'That counter does not exist.');
      const [taken] = await conn.execute('SELECT full_name FROM staff WHERE counter_id = ? AND staff_id <> ?', [counter, id]);
      if (taken.length) return fail(409, `That counter already belongs to ${taken[0].full_name}.`);
    }
    if (roleChanges) { sets.push('role = ?'); vals.push(role); notes.push(`role ${role}`); }
    if (activeChanges) { sets.push('is_active = ?'); vals.push(active ? 1 : 0); notes.push(active ? 'enabled' : 'disabled'); }
    if (counterChanges) { sets.push('counter_id = ?'); vals.push(counter); notes.push(counter ? `counter ${counter}` : 'counter removed'); }
    if (typeof b.password === 'string' && b.password !== '') {
      if (b.password.length < 8 || Buffer.byteLength(b.password) > 72) return fail(400, 'Password must be 8 to 72 characters.');
      sets.push('password_hash = ?'); vals.push(await bcrypt.hash(b.password, 12)); notes.push('password reset');
    }
    if (!sets.length) return fail(400, 'Nothing to change.');

    await conn.execute(`UPDATE staff SET ${sets.join(', ')} WHERE staff_id = ?`, [...vals, id]);
    if (counterChanges && cur.counter_id) await conn.execute("UPDATE counters SET status = 'CLOSED' WHERE counter_id = ?", [cur.counter_id]);
    await conn.commit();
    await audit(req.staff.id, 'STAFF_UPDATE', cur.username, notes.join(', '));
    res.json({ success: true });
  } catch (e) {
    await conn.rollback().catch(() => {});
    serverError(res, e);
  } finally {
    conn.release();
  }
});

// Daily report. ?date=YYYY-MM-DD (default: today). No names or phone numbers of citizens.
app.get('/api/admin/report', ...adminOnly, async (req, res) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : null;
  try {
    const [[s]] = await pdb.execute(
      `SELECT COUNT(*) AS issued, SUM(status = 'COMPLETED') AS completed, SUM(status = 'NO_SHOW') AS no_show,
              SUM(status = 'CANCELLED') AS cancelled, SUM(status = 'WAITING') AS waiting, SUM(status = 'CALLED') AS serving,
              ROUND(AVG(TIMESTAMPDIFF(SECOND, created_at, called_at)) / 60, 1) AS avg_wait_min,
              ROUND(AVG(CASE WHEN status = 'COMPLETED' THEN TIMESTAMPDIFF(SECOND, called_at, completed_at) END) / 60, 1) AS avg_service_min
       FROM tokens WHERE token_date = COALESCE(?, CURDATE())`, [date]);
    const [perStaff] = await pdb.execute(
      `SELECT s.full_name, c.counter_number AS counter_name, SUM(t.status = 'COMPLETED') AS completed, SUM(t.status = 'NO_SHOW') AS no_show,
              ROUND(AVG(CASE WHEN t.status = 'COMPLETED' THEN TIMESTAMPDIFF(SECOND, t.called_at, t.completed_at) END) / 60, 1) AS avg_service_min
       FROM tokens t JOIN staff s ON s.staff_id = t.staff_id LEFT JOIN counters c ON c.counter_id = t.counter_id
       WHERE t.token_date = COALESCE(?, CURDATE()) AND t.status IN ('COMPLETED', 'NO_SHOW')
       GROUP BY s.staff_id, s.full_name, c.counter_number ORDER BY s.full_name`, [date]);
    const [tokens] = await pdb.execute(
      `SELECT t.token_number, sv.service_name, t.status, s.full_name AS staff_name, c.counter_number AS counter_name,
              t.created_at, t.called_at, t.completed_at
       FROM tokens t JOIN services sv ON sv.service_id = t.service_id
       LEFT JOIN staff s ON s.staff_id = t.staff_id LEFT JOIN counters c ON c.counter_id = t.counter_id
       WHERE t.token_date = COALESCE(?, CURDATE()) ORDER BY t.token_id DESC LIMIT 500`, [date]);
    const n = (v) => Number(v || 0);
    res.json({ success: true, data: {
      summary: { issued: n(s.issued), completed: n(s.completed), no_show: n(s.no_show), cancelled: n(s.cancelled),
        waiting: n(s.waiting), serving: n(s.serving),
        avg_wait_min: s.avg_wait_min === null ? null : Number(s.avg_wait_min),
        avg_service_min: s.avg_service_min === null ? null : Number(s.avg_service_min) },
      per_staff: perStaff.map((p) => ({ ...p, completed: n(p.completed), no_show: n(p.no_show),
        avg_service_min: p.avg_service_min === null ? null : Number(p.avg_service_min) })),
      tokens } });
  } catch (e) { serverError(res, e); }
});

app.get('/api/admin/audit', ...adminOnly, async (req, res) => {
  try {
    const [rows] = await pdb.execute(
      `SELECT a.log_id, a.happened_at, s.full_name AS staff_name, a.action, a.target, a.details
       FROM audit_log a LEFT JOIN staff s ON s.staff_id = a.staff_id ORDER BY a.log_id DESC LIMIT 200`);
    res.json({ success: true, data: rows });
  } catch (e) { serverError(res, e); }
});

app.listen(Number(process.env.PORT) || 3000, () => {
  console.log(`Server running on port ${Number(process.env.PORT) || 3000}`);
  cleanupOldTokens();
  setInterval(cleanupOldTokens, 60 * 60 * 1000);   // and every hour after that
});
>>>>>>> 95ed0fa2b17f6fdc9f1f9f6d1759bb1d1a238e1c
