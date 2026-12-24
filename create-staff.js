require('dotenv').config();
const bcrypt = require('bcrypt');
const mysql = require('mysql2/promise');

// Usage: node create-staff.js <username> <password> "<Full Name>" [STAFF|ADMIN] ["Counter 1"]
(async () => {
  const [, , username, password, fullName = 'Staff', role = 'STAFF', counterName] = process.argv;
  if (!username || !password || password.length < 8 || !['STAFF', 'ADMIN'].includes(role)) {
    console.log('Usage: node create-staff.js <username> <password, min 8 chars> "<Full Name>" [STAFF|ADMIN] ["Counter 1"]');
    process.exit(1);
  }
  const db = await mysql.createConnection({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT) || 3306, user: process.env.DB_USER,
    password: process.env.DB_PASSWORD, database: process.env.DB_NAME
  });
  try {
    let counterId = null;
    if (counterName) {
      const [c] = await db.execute('SELECT counter_id FROM counters WHERE counter_number = ?', [counterName]);
      if (!c.length) {
        const [all] = await db.execute('SELECT counter_number FROM counters ORDER BY counter_id');
        console.log(`There is no counter called "${counterName}". Available: ${all.map((x) => x.counter_number).join(', ')}`);
        process.exit(1);
      }
      counterId = c[0].counter_id;
    }
    // A counter can belong to only one employee. Check first, so nobody else's account is touched.
    if (counterId) {
      const [taken] = await db.execute('SELECT username FROM staff WHERE counter_id = ? AND username <> ?', [counterId, username]);
      if (taken.length) {
        console.log(`${counterName} already belongs to ${taken[0].username}. Each counter can have only one employee.`);
        process.exit(1);
      }
    }
    const hash = await bcrypt.hash(password, 12);
    const [existing] = await db.execute('SELECT staff_id FROM staff WHERE username = ?', [username]);
    if (existing.length) {     // same username again: update the password / name / role (and counter if one is given)
      await db.execute(
        `UPDATE staff SET full_name = ?, password_hash = ?, role = ?, counter_id = COALESCE(?, counter_id) WHERE staff_id = ?`,
        [fullName, hash, role, counterId, existing[0].staff_id]);
    } else {
      await db.execute(
        'INSERT INTO staff (full_name, username, password_hash, role, counter_id) VALUES (?, ?, ?, ?, ?)',
        [fullName, username, hash, role, counterId]);
    }
    console.log(`Saved ${username} (${role})${counterName ? ' at ' + counterName : ''}`);
    if (role === 'STAFF' && !counterName && !existing.length) {
      console.log('Note: no counter given. This person cannot call tokens until one is assigned.');
    }
  } finally {
    await db.end();
  }
})();
