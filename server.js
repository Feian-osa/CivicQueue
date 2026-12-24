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

const db = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME
});
const pdb = db.promise();

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) { console.error('Missing JWT_SECRET in .env'); process.exit(1); }

// ======================= LOGIN (authentication) =======================
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10); // keeps timing equal when the username doesn't exist
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false,
  message: { success: false, error: 'Too many attempts. Try again in 15 minutes.' }
});

// light limit on public write routes (generous, because many citizens may share one office network)
const publicLimiter = rateLimit({ windowMs: 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false,
  message: { success: false, error: 'Too many requests. Please wait a minute.' } });

app.post('/api/auth/login', loginLimiter, async (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    return res.status(400).json({ success: false, error: 'Username and password are required' });
  }
  try {
    const [rows] = await pdb.execute(
      'SELECT staff_id, full_name, password_hash, role FROM staff WHERE username = ?', [username.trim()]);
    const user = rows[0];
    const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !ok) return res.status(401).json({ success: false, error: 'Invalid username or password' });
    const token = jwt.sign(
      { sub: String(user.staff_id), name: user.full_name, role: user.role }, JWT_SECRET, { expiresIn: '8h' });
    res.json({ success: true, data: { token, staff: { id: user.staff_id, name: user.full_name, role: user.role } } });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

// ======================= PERMISSION CHECKS (authorization) =======================
function requireAuth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ success: false, error: 'Login required' });
  try {
    const p = jwt.verify(token, JWT_SECRET);
    req.staff = { id: Number(p.sub), name: p.name, role: p.role };
    next();
  } catch (_) {
    res.status(401).json({ success: false, error: 'Session expired. Please log in again.' });
  }
}
const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.staff.role) ? next()
    : res.status(403).json({ success: false, error: 'You do not have permission to do that' });

// Example of an admin-only route (not used yet):
// app.get('/api/admin/reports', requireAuth, requireRole('ADMIN'), (req, res) => { ... });

// ======================= PUBLIC ROUTES (citizens) =======================
app.get('/api/services', (req, res) => {
  const sql = 'SELECT service_id, service_name, estimated_duration_minutes FROM services WHERE is_active = TRUE';
  db.query(sql, (err, results) => {
    if (err) { console.error(err); return res.status(500).json({ error: 'Database error' }); }
    res.json({ success: true, data: results });
  });
});

app.post('/api/tokens', publicLimiter, async (req, res) => {
  const { citizen_name, citizen_phone, service_id } = req.body || {};
  const name = typeof citizen_name === 'string' ? citizen_name.trim() : '';
  const phone = typeof citizen_phone === 'string' ? citizen_phone.replace(/[\s-]/g, '') : '';
  const sid = Number(service_id);
  if (!name || name.length > 100) return res.status(400).json({ error: 'Enter a valid name' });
  if (!/^\d{10}$/.test(phone)) return res.status(400).json({ error: 'Enter a 10-digit phone number' });
  if (!Number.isInteger(sid) || sid < 1) return res.status(400).json({ error: 'Choose a service' });
  try {
    const [svc] = await pdb.execute('SELECT service_id FROM services WHERE service_id = ? AND is_active = TRUE', [sid]);
    if (!svc.length) return res.status(400).json({ error: 'Unknown service' });

    const [[{ total }]] = await pdb.execute('SELECT COUNT(*) AS total FROM tokens WHERE service_id = ?', [sid]);
    const tokenNumber = `TKN-${sid}-${Number(total) + 1}`;
    const [ins] = await pdb.execute(
      `INSERT INTO tokens (token_number, citizen_name, citizen_phone, service_id, status)
       VALUES (?, ?, ?, ?, 'WAITING')`, [tokenNumber, name, phone, sid]);

    // real position = people still WAITING for this service up to and including this token
    const [[{ pos }]] = await pdb.execute(
      "SELECT COUNT(*) AS pos FROM tokens WHERE service_id = ? AND status = 'WAITING' AND token_id <= ?", [sid, ins.insertId]);
    res.status(201).json({
      success: true, message: 'Token generated successfully',
      data: { token_id: ins.insertId, token_number: tokenNumber, citizen_name: name, queue_position: Number(pos) }
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to generate token' });
  }
});

// Live status for the citizen's ticket. Returns NO name or phone.
app.get('/api/tokens/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ success: false, error: 'Invalid token' });
  try {
    const [rows] = await pdb.execute(
      `SELECT t.token_id, t.token_number, t.status, t.service_id, t.counter_id, t.recalls,
              s.service_name, s.estimated_duration_minutes,
              (SELECT COUNT(*) FROM tokens w
                 WHERE w.service_id = t.service_id AND w.status = 'WAITING' AND w.token_id <= t.token_id) AS pos
       FROM tokens t JOIN services s ON s.service_id = t.service_id
       WHERE t.token_id = ?`, [id]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'Token not found' });
    const t = rows[0];
    const waiting = t.status === 'WAITING';
    const position = waiting ? Number(t.pos) : 0;
    const ahead = waiting ? Math.max(position - 1, 0) : 0;
    res.json({ success: true, data: {
      token_id: t.token_id, token_number: t.token_number, status: t.status,
      service_id: t.service_id, service_name: t.service_name,
      position, ahead, est_wait_minutes: ahead * t.estimated_duration_minutes,
      counter_id: t.counter_id, recalls: t.recalls
    } });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

// Citizen leaves the queue.
app.post('/api/tokens/:id/cancel', publicLimiter, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ success: false, error: 'Invalid token' });
  try {
    const [r] = await pdb.execute(
      `UPDATE tokens SET status = 'CANCELLED', completed_at = CURRENT_TIMESTAMP
       WHERE token_id = ? AND status IN ('WAITING', 'CALLED')`, [id]);
    if (!r.affectedRows) return res.status(404).json({ success: false, error: 'Token not found or already finished' });
    res.json({ success: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

// "Now serving" and total waiting, shown on the citizen form.
app.get('/api/summary', async (req, res) => {
  try {
    const [nowRows] = await pdb.execute("SELECT token_number FROM tokens WHERE status = 'CALLED' ORDER BY called_at DESC LIMIT 1");
    const now = nowRows[0] || {};
    const [[{ n }]] = await pdb.execute("SELECT COUNT(*) AS n FROM tokens WHERE status = 'WAITING'");
    res.json({ success: true, data: { now_serving: now.token_number || null, waiting: Number(n) } });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

// ======================= STAFF ROUTES (login required) =======================
app.post('/api/tokens/call', requireAuth, async (req, res) => {
  const { counter_id, service_id } = req.body || {};
  if (!counter_id || !service_id) {
    return res.status(400).json({ success: false, error: 'Counter ID and Service ID are required' });
  }
  const conn = await pdb.getConnection();
  try {
    const [c] = await conn.execute('SELECT status FROM counters WHERE counter_id = ?', [counter_id]);
    if (!c.length) return res.status(400).json({ success: false, error: 'Unknown counter' });
    if (c[0].status === 'CLOSED') return res.status(409).json({ success: false, error: 'This counter is closed' });

    const [active] = await conn.execute(
      "SELECT token_number FROM tokens WHERE staff_id = ? AND status = 'CALLED' LIMIT 1", [req.staff.id]);
    if (active.length) {
      return res.status(409).json({ success: false, error: `Finish ${active[0].token_number} before calling the next token` });
    }

    await conn.beginTransaction();
    const [rows] = await conn.execute(
      `SELECT token_id, token_number, citizen_name FROM tokens
       WHERE service_id = ? AND status = 'WAITING'
       ORDER BY created_at, token_id LIMIT 1 FOR UPDATE SKIP LOCKED`, [service_id]);
    if (!rows.length) {
      await conn.rollback();
      return res.status(404).json({ success: false, message: 'No waiting tokens in the queue for this service.' });
    }
    await conn.execute(
      `UPDATE tokens SET status = 'CALLED', counter_id = ?, staff_id = ?, called_at = CURRENT_TIMESTAMP
       WHERE token_id = ?`, [counter_id, req.staff.id, rows[0].token_id]);
    await conn.commit();
    res.json({ success: true, data: { ...rows[0], counter_id: Number(counter_id), called_at: Date.now() } });
  } catch (e) {
    await conn.rollback().catch(() => {});
    console.error(e);
    res.status(500).json({ success: false, error: 'Server error' });
  } finally {
    conn.release();
  }
});

// "complete" and "no-show" share one handler.
// Only the staff member who called the token (or an ADMIN) may close it.
const closeToken = (newStatus) => async (req, res) => {
  const { token_id } = req.body || {};
  if (!token_id) return res.status(400).json({ success: false, error: 'Token ID is required' });
  const isAdmin = req.staff.role === 'ADMIN';
  try {
    const [r] = await pdb.execute(
      `UPDATE tokens SET status = ?, completed_at = CURRENT_TIMESTAMP
       WHERE token_id = ? AND status = 'CALLED'${isAdmin ? '' : ' AND staff_id = ?'}`,
      isAdmin ? [newStatus, token_id] : [newStatus, token_id, req.staff.id]);
    if (!r.affectedRows) {
      return res.status(403).json({ success: false, message: "Token not found, not in 'CALLED' status, or called by another staff member." });
    }
    res.json({ success: true, data: { token_id, status: newStatus } });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, error: 'Server error' });
  }
};
app.post('/api/tokens/complete', requireAuth, closeToken('COMPLETED'));
app.post('/api/tokens/no-show', requireAuth, closeToken('NO_SHOW'));

// Staff screen data: waiting counts per service, the waiting list, and this staff member's current token.
app.get('/api/queue', requireAuth, async (req, res) => {
  const sid = Number(req.query.service_id), cid = Number(req.query.counter_id);
  if (!Number.isInteger(sid) || sid < 1 || !Number.isInteger(cid) || cid < 1) {
    return res.status(400).json({ success: false, error: 'service_id and counter_id are required' });
  }
  try {
    const [countRows] = await pdb.execute(
      `SELECT s.service_id, COUNT(t.token_id) AS n
       FROM services s LEFT JOIN tokens t ON t.service_id = s.service_id AND t.status = 'WAITING'
       WHERE s.is_active = TRUE GROUP BY s.service_id`);
    const counts = {};
    countRows.forEach((r) => { counts[r.service_id] = Number(r.n); });

    const [waiting] = await pdb.execute(
      `SELECT token_id, token_number, citizen_name, TIMESTAMPDIFF(MINUTE, created_at, NOW()) AS waited_minutes
       FROM tokens WHERE service_id = ? AND status = 'WAITING' ORDER BY created_at, token_id`, [sid]);

    const [serving] = await pdb.execute(
      `SELECT t.token_id, t.token_number, t.citizen_name, t.citizen_phone, t.called_at, s.service_name
       FROM tokens t JOIN services s ON s.service_id = t.service_id
       WHERE t.status = 'CALLED' AND t.counter_id = ? AND t.staff_id = ? LIMIT 1`, [cid, req.staff.id]);

    res.json({ success: true, data: { counts, waiting, serving: serving[0] || null } });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

// Ring the citizen's screen again.
app.post('/api/tokens/recall', requireAuth, async (req, res) => {
  const { token_id } = req.body || {};
  if (!token_id) return res.status(400).json({ success: false, error: 'Token ID is required' });
  const isAdmin = req.staff.role === 'ADMIN';
  try {
    const [r] = await pdb.execute(
      `UPDATE tokens SET recalls = recalls + 1
       WHERE token_id = ? AND status = 'CALLED'${isAdmin ? '' : ' AND staff_id = ?'}`,
      isAdmin ? [token_id] : [token_id, req.staff.id]);
    if (!r.affectedRows) return res.status(403).json({ success: false, message: 'Token not found or called by another staff member.' });
    res.json({ success: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

const server = app.listen(3000, '0.0.0.0', () => {
  console.log('Server running on port 3000');
});

server.on('error', (err) => {
  console.error('Server error:', err);
});

setInterval(() => {}, 1000 * 60 * 60);
;