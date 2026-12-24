-- Run ONCE on an existing database, after 001 and 002.
-- (A brand new database does not need this: database.sql already includes it.)
USE token_management_system;

-- Staff are deactivated instead of deleted, so old tokens still show who served them.
ALTER TABLE staff ADD COLUMN is_active TINYINT(1) NOT NULL DEFAULT 1;

-- Who did what, and when. The application only ever adds rows here.
CREATE TABLE audit_log (
  log_id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  happened_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  staff_id INT NULL,
  action VARCHAR(40) NOT NULL,
  target VARCHAR(100) NULL,
  details VARCHAR(255) NULL,
  KEY idx_audit_time (happened_at),
  KEY idx_audit_staff (staff_id)
);
