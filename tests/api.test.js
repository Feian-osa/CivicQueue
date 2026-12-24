// Automated tests. Run with:  npm test   (or: node --test)
//
// What happens: a separate TEST database is built from database.sql, the real server.js is started
// against it, and the tests call it over HTTP. Your real data is never touched, because the test
// database name must end in "_test" (default: token_management_test).
//
// Needs the same DB_HOST / DB_USER / DB_PASSWORD as your .env, and a MySQL user allowed to create databases.

require('dotenv').config();
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcrypt');
const mysql = require('mysql2/promise');

const ROOT = path.join(__dirname, '..');
const TEST_DB = process.env.TEST_DB_NAME || 'token_management_test';
const PORT = process.env.TEST_PORT || '3100';
const URL = `http://127.0.0.1:${PORT}`;
const PW = 'TestPass#123';
if (!/_test$/.test(TEST_DB)) throw new Error('TEST_DB_NAME must end with _test. The tests wipe that database.');

const dbConfig = { host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER, password: process.env.DB_PASSWORD };

let db, server;
const T = {};          // login tokens: ram, sita, admin
const api = async (method, url, body, token) => {
  const r = await fetch(URL + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  let json = {}; try { json = await r.json(); } catch (_) {}
  return { status: r.status, body: json, data: json.data };
};
const login = async (username, password = PW) => { const r = await api('POST', '/api/auth/login', { username, password }); return r; };
const q = async (sql, p = []) => (await db.execute(sql, p))[0];
const newCitizen = (i, service = 1 + (i % 3)) => api('POST', '/api/tokens', { citizen_name: 'Citizen ' + i, citizen_phone: '98000000' + String(10 + i), service_id: service });

before(async () => {
  // 1. a fresh test database built from database.sql (this also proves database.sql works on a new computer)
  const root = await mysql.createConnection({ ...dbConfig, multipleStatements: true });
  await root.query(`DROP DATABASE IF EXISTS \`${TEST_DB}\``);
  await root.query(fs.readFileSync(path.join(ROOT, 'database.sql'), 'utf8').replace(/token_management_system/g, TEST_DB));
  await root.end();
  db = await mysql.createConnection({ ...dbConfig, database: TEST_DB });

  // 2. people: two counter staff and an admin
  const hash = await bcrypt.hash(PW, 4);
  const add = (name, user, role, counter) => db.execute('INSERT INTO staff (full_name, username, password_hash, role, counter_id) VALUES (?,?,?,?,?)', [name, user, hash, role, counter]);
  await add('Ram Kumar', 'ram', 'STAFF', 1); await add('Sita Sharma', 'sita', 'STAFF', 2); await add('Office Admin', 'admin', 'ADMIN', null);
  // 3. a citizen left over from an earlier day
  await db.execute(`INSERT INTO tokens (token_number, token_date, citizen_name, citizen_phone, service_id, status, created_at)
                    VALUES ('A-099', CURDATE() - INTERVAL 2 DAY, 'Old Citizen', '9800000000', 1, 'WAITING', NOW() - INTERVAL 2 DAY)`);

  // 4. start the real server against the test database
  server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, DB_NAME: TEST_DB, PORT, JWT_SECRET: 'test-secret' } });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Server did not start')), 15000);
    server.stdout.on('data', (d) => { if (String(d).includes('Server running')) { clearTimeout(t); resolve(); } });
    server.stderr.on('data', (d) => console.error(String(d)));
    server.on('exit', (c) => reject(new Error('Server exited early with code ' + c)));
  });
  await new Promise((r) => setTimeout(r, 300));   // let the start-up clean-up finish
});

after(async () => {
  if (server) server.kill();
  if (db) { await db.query(`DROP DATABASE IF EXISTS \`${TEST_DB}\``).catch(() => {}); await db.end(); }
});

describe('security: login and permissions', () => {
  test('staff routes refuse anonymous visitors', async () => {
    for (const [m, u] of [['POST', '/api/tokens/call'], ['GET', '/api/queue'], ['POST', '/api/tokens/complete'], ['POST', '/api/counter/close'], ['GET', '/api/admin/staff']]) {
      assert.equal((await api(m, u, m === 'GET' ? undefined : {})).status, 401, `${m} ${u}`);
    }
  });
  test('wrong password and unknown user get the same answer', async () => {
    const a = await login('ram', 'wrong'), b = await login('nobody', 'wrong');
    assert.equal(a.status, 401); assert.equal(b.status, 401); assert.equal(a.body.error, b.body.error);
  });
  test('correct login returns a token and the assigned counter', async () => {
    const r = await login('ram'); assert.equal(r.status, 200); assert.equal(r.data.staff.counter_name, 'Counter 1');
    T.ram = r.data.token; T.sita = (await login('sita')).data.token; T.admin = (await login('admin')).data.token;
  });
  test('the database has no password stored in readable form', async () => {
    const [row] = await q("SELECT password_hash FROM staff WHERE username='ram'"); assert.match(row.password_hash, /^\$2[aby]\$/);
  });
  test('counter staff cannot use admin routes', async () => {
    assert.equal((await api('GET', '/api/admin/staff', undefined, T.ram)).status, 403);
    assert.equal((await api('GET', '/api/admin/report', undefined, T.ram)).status, 403);
  });
});

describe('daily reset', () => {
  test('a citizen left from an earlier day is closed when the server starts', async () => {
    const [t] = await q("SELECT status FROM tokens WHERE token_number='A-099'"); assert.equal(t.status, 'NO_SHOW');
  });
});

describe('token numbers and queue position (the bugs from the review)', () => {
  let made;
  test('25 citizens at the same moment: every number is unique, A-001 to A-025, no gaps', async () => {
    made = await Promise.all(Array.from({ length: 25 }, (_, i) => newCitizen(i)));
    assert.ok(made.every((m) => m.status === 201));
    const nums = made.map((m) => m.data.token_number).sort();
    assert.equal(new Set(nums).size, 25);
    assert.equal(nums[0], 'A-001'); assert.equal(nums[24], 'A-025'); assert.match(nums[7], /^A-\d{3}$/);
  });
  test('the database refuses a duplicate number even if the code were wrong', async () => {
    await assert.rejects(db.execute("INSERT INTO tokens (token_number, token_date, citizen_name, citizen_phone, service_id) VALUES ('A-001', CURDATE(), 'x', '9800000000', 1)"), /Duplicate/);
  });
  test('queue position counts only people still waiting', async () => {
    const byNum = Object.fromEntries(made.map((m) => [m.data.token_number, m.data]));
    assert.equal(byNum['A-001'].queue_position, 1);
    const last = (await api('GET', '/api/tokens/' + byNum['A-025'].token_id)).data;
    assert.equal(last.position, 25); assert.equal(last.ahead, 24);
  });
  test('invalid input is rejected', async () => {
    assert.equal((await api('POST', '/api/tokens', { citizen_name: 'X', citizen_phone: '123', service_id: 1 })).status, 400);
    assert.equal((await api('POST', '/api/tokens', { citizen_name: '', citizen_phone: '9800000000', service_id: 1 })).status, 400);
    assert.equal((await api('POST', '/api/tokens', { citizen_name: 'X', citizen_phone: '9800000000', service_id: 99 })).status, 400);
  });
  test('the public status page shows no name or phone number', async () => {
    const s = (await api('GET', '/api/tokens/' + made[0].data.token_id)).data;
    assert.equal(s.citizen_name, undefined); assert.equal(s.citizen_phone, undefined);
  });
});

describe('calling citizens', () => {
  let ramTok, sitaTok;
  test('two counters calling at the same instant never get the same citizen', async () => {
    const [a, b] = await Promise.all([api('POST', '/api/tokens/call', {}, T.ram), api('POST', '/api/tokens/call', {}, T.sita)]);
    assert.equal(a.status, 200); assert.equal(b.status, 200);
    assert.notEqual(a.data.token_number, b.data.token_number);
    assert.deepEqual([a.data.token_number, b.data.token_number].sort(), ['A-001', 'A-002']);   // longest waiting first, any service
    ramTok = a.data; sitaTok = b.data;
  });
  test('the counter comes from the employee account, not from the browser', async () => {
    const [row] = await q('SELECT counter_id, staff_id FROM tokens WHERE token_id=?', [ramTok.token_id]);
    assert.equal(row.counter_id, 1);
    assert.equal((await api('POST', '/api/tokens/call', { counter_id: 3 }, T.ram)).status, 409);   // still serving, and counter 3 was ignored
  });
  test('a citizen sees which counter called them', async () => {
    const s = (await api('GET', '/api/tokens/' + ramTok.token_id)).data; assert.equal(s.status, 'CALLED'); assert.equal(s.counter_name, 'Counter 1');
  });
  test('an employee cannot finish another employee\'s citizen', async () => {
    assert.equal((await api('POST', '/api/tokens/complete', { token_id: sitaTok.token_id }, T.ram)).status, 403);
  });
  test('recall works three times, then staff are told to mark a no-show', async () => {
    for (let i = 1; i <= 3; i++) assert.equal((await api('POST', '/api/tokens/recall', { token_id: ramTok.token_id }, T.ram)).data.recalls, i);
    const r = await api('POST', '/api/tokens/recall', { token_id: ramTok.token_id }, T.ram);
    assert.equal(r.status, 409); assert.match(r.body.message, /no-show/i);
  });
  test('cannot close the counter or log out while serving', async () => {
    assert.equal((await api('POST', '/api/counter/close', {}, T.ram)).status, 409);
    assert.equal((await api('POST', '/api/auth/logout', {}, T.ram)).status, 409);
  });
  test('"complete and call next" finishes one citizen and calls the next in one step', async () => {
    const r = await api('POST', '/api/tokens/complete', { token_id: ramTok.token_id, call_next: true }, T.ram);
    assert.equal(r.status, 200); assert.equal(r.data.next.token_number, 'A-003');
    assert.equal((await q('SELECT status FROM tokens WHERE token_id=?', [ramTok.token_id]))[0].status, 'COMPLETED');
    ramTok = r.data.next;
  });
  test('no-show is recorded', async () => {
    const r = await api('POST', '/api/tokens/no-show', { token_id: sitaTok.token_id }, T.sita);
    assert.equal(r.status, 200); assert.equal((await q('SELECT status FROM tokens WHERE token_id=?', [sitaTok.token_id]))[0].status, 'NO_SHOW');
  });
  test('a citizen who leaves while being served frees the counter', async () => {
    assert.equal((await api('POST', '/api/tokens/' + ramTok.token_id + '/cancel')).status, 200);
    assert.equal((await q('SELECT status FROM counters WHERE counter_id=1'))[0].status, 'OPEN');
  });
});

describe('breaks and open counters', () => {
  test('a closed counter cannot call, and is not counted when estimating waits', async () => {
    assert.equal((await api('POST', '/api/counter/close', {}, T.ram)).status, 200);
    assert.equal((await api('POST', '/api/tokens/call', {}, T.ram)).status, 409);
    assert.equal((await api('GET', '/api/summary')).data.open_counters, 1);
    assert.equal((await api('POST', '/api/counter/open', {}, T.ram)).status, 200);
    assert.equal((await api('GET', '/api/summary')).data.open_counters, 2);
  });
  test('a counter whose screen stopped checking in is treated as closed', async () => {
    await db.execute('UPDATE counters SET last_seen = NOW() - INTERVAL 5 MINUTE WHERE counter_id = 1');
    assert.equal((await api('GET', '/api/summary')).data.open_counters, 1);
    await api('GET', '/api/queue', undefined, T.ram);                                  // staff screen checks in again
    assert.equal((await api('GET', '/api/summary')).data.open_counters, 2);
  });
  test('the wait estimate is the time of the people ahead divided by the open counters', async () => {
    const [last] = await q("SELECT token_id FROM tokens WHERE token_number='A-025' AND token_date=CURDATE()");
    const [{ total }] = await q("SELECT SUM(s.estimated_duration_minutes) total FROM tokens w JOIN services s USING (service_id) WHERE w.status='WAITING' AND w.token_id < ?", [last.token_id]);
    assert.equal((await api('GET', '/api/tokens/' + last.token_id)).data.est_wait_minutes, Math.ceil(Number(total) / 2));
  });
  test('with no counter open the estimate is "unknown" (null), not a wrong number', async () => {
    await api('POST', '/api/auth/logout', {}, T.ram); await api('POST', '/api/auth/logout', {}, T.sita);
    const [last] = await q("SELECT token_id FROM tokens WHERE token_number='A-025' AND token_date=CURDATE()");
    assert.equal((await api('GET', '/api/tokens/' + last.token_id)).data.est_wait_minutes, null);
    T.ram = (await login('ram')).data.token; T.sita = (await login('sita')).data.token;
  });
});

describe('waiting-room display board', () => {
  test('shows counters and next numbers, and no personal data', async () => {
    const r = await api('GET', '/api/board'); assert.equal(r.status, 200);
    assert.equal(r.data.counters.length, 3); assert.ok(r.data.next.length > 0 && r.data.next.length <= 6);
    assert.match(r.data.next[0], /^A-\d{3}$/); assert.ok(!JSON.stringify(r.data).includes('Citizen'));
  });
  test('shows who is being served at which counter', async () => {
    const c = await api('POST', '/api/tokens/call', {}, T.ram);
    const board = (await api('GET', '/api/board')).data;
    assert.equal(board.counters.find((x) => x.name === 'Counter 1').token_number, c.data.token_number);
    assert.equal(board.counters.find((x) => x.name === 'Counter 3').state, 'CLOSED');
    await api('POST', '/api/tokens/complete', { token_id: c.data.token_id }, T.ram);
  });
});

describe('admin', () => {
  let newId;
  test('creates an employee with a fixed counter', async () => {
    const r = await api('POST', '/api/admin/staff', { full_name: 'Hari Thapa', username: 'hari', password: PW, role: 'STAFF', counter_id: 3 }, T.admin);
    assert.equal(r.status, 201); newId = r.data.staff_id;
    assert.equal((await login('hari')).data.staff.counter_name, 'Counter 3');
  });
  test('refuses a taken username, a taken counter, a weak password and a bad username', async () => {
    const base = { full_name: 'X', username: 'someone', password: PW, role: 'STAFF' };
    assert.equal((await api('POST', '/api/admin/staff', { ...base, username: 'hari' }, T.admin)).status, 409);
    assert.equal((await api('POST', '/api/admin/staff', { ...base, counter_id: 1 }, T.admin)).status, 409);
    assert.equal((await api('POST', '/api/admin/staff', { ...base, password: 'short' }, T.admin)).status, 400);
    assert.equal((await api('POST', '/api/admin/staff', { ...base, username: 'has space' }, T.admin)).status, 400);
  });
  test('resets a password: the new one works and the old one stops', async () => {
    assert.equal((await api('PATCH', '/api/admin/staff/' + newId, { password: 'BrandNew#456' }, T.admin)).status, 200);
    assert.equal((await login('hari', PW)).status, 401); assert.equal((await login('hari', 'BrandNew#456')).status, 200);
  });
  test('disabling an account takes effect at once, even for someone already logged in', async () => {
    const tok = (await login('hari', 'BrandNew#456')).data.token;
    assert.equal((await api('GET', '/api/queue', undefined, tok)).status, 200);
    assert.equal((await api('PATCH', '/api/admin/staff/' + newId, { is_active: false }, T.admin)).status, 200);
    assert.equal((await api('GET', '/api/queue', undefined, tok)).status, 401);
    assert.equal((await login('hari', 'BrandNew#456')).status, 401);
    assert.equal((await q('SELECT counter_id FROM staff WHERE staff_id=?', [newId]))[0].counter_id, null);   // counter freed for someone else
  });
  test('an admin cannot lock the system by disabling or demoting themselves', async () => {
    const [{ staff_id }] = await q("SELECT staff_id FROM staff WHERE username='admin'");
    assert.equal((await api('PATCH', '/api/admin/staff/' + staff_id, { is_active: false }, T.admin)).status, 400);
    assert.equal((await api('PATCH', '/api/admin/staff/' + staff_id, { role: 'STAFF' }, T.admin)).status, 400);
  });
  test('an employee cannot be moved while serving a citizen', async () => {
    const c = await api('POST', '/api/tokens/call', {}, T.sita);
    const [{ staff_id }] = await q("SELECT staff_id FROM staff WHERE username='sita'");
    assert.equal((await api('PATCH', '/api/admin/staff/' + staff_id, { counter_id: 3 }, T.admin)).status, 409);
    await api('POST', '/api/tokens/complete', { token_id: c.data.token_id }, T.sita);
  });
  test('the daily report adds up and shows who served', async () => {
    const r = (await api('GET', '/api/admin/report', undefined, T.admin)).data;
    const s = r.summary;
    assert.equal(s.issued, 25); assert.ok(s.completed >= 3 && s.no_show >= 1 && s.cancelled === 1);
    assert.equal(s.issued, s.completed + s.no_show + s.cancelled + s.waiting + s.serving);
    assert.ok(r.per_staff.some((p) => p.full_name === 'Ram Kumar' && p.counter_name === 'Counter 1'));
    assert.ok(r.tokens.length > 0 && r.tokens[0].citizen_name === undefined && r.tokens[0].citizen_phone === undefined);
  });
  test('the activity log records who did what', async () => {
    const log = (await api('GET', '/api/admin/audit', undefined, T.admin)).data;
    const has = (action, who) => log.some((l) => l.action === action && (!who || l.staff_name === who));
    assert.ok(has('LOGIN', 'Ram Kumar')); assert.ok(has('CALL', 'Ram Kumar')); assert.ok(has('COMPLETE', 'Ram Kumar'));
    assert.ok(has('NO_SHOW', 'Sita Sharma')); assert.ok(has('LOGIN_FAILED')); assert.ok(has('STAFF_CREATE', 'Office Admin'));
    assert.ok(has('STAFF_UPDATE', 'Office Admin'));
    assert.ok(!JSON.stringify(log).includes(PW));                      // passwords are never logged
  });
});
