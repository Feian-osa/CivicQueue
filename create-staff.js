require('dotenv').config();
const bcrypt = require('bcrypt');
const mysql = require('mysql2/promise');

(async () => {
  const [, , username, password, fullName = 'Staff', role = 'STAFF'] = process.argv;
  if (!username || !password || password.length < 8 || !['STAFF', 'ADMIN'].includes(role)) {
    console.log('Usage: node create-staff.js <username> <password, min 8 chars> "<Full Name>" [STAFF|ADMIN]');
    process.exit(1);
  }
  const hash = await bcrypt.hash(password, 12);
  const db = await mysql.createConnection({
    host: process.env.DB_HOST, user: process.env.DB_USER,
    password: process.env.DB_PASSWORD, database: process.env.DB_NAME
  });
  await db.execute(
    `INSERT INTO staff (full_name, username, password_hash, role) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE full_name = VALUES(full_name), password_hash = VALUES(password_hash), role = VALUES(role)`,
    [fullName, username, hash, role]);
  console.log(`Saved ${username} (${role})`);
  await db.end();
})();