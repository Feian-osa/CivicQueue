-- Run ONCE in MySQL Workbench, AFTER update-database.sql (the first update).
USE token_management_system;

-- 1. Each employee has one fixed counter, and a counter belongs to only one employee.
ALTER TABLE staff
  ADD COLUMN counter_id INT NULL,
  ADD UNIQUE KEY uq_staff_counter (counter_id),
  ADD CONSTRAINT fk_staff_counter FOREIGN KEY (counter_id) REFERENCES counters (counter_id) ON DELETE SET NULL;

-- 2. A counter counts as "open" only while its staff screen keeps checking in.
ALTER TABLE counters ADD COLUMN last_seen DATETIME NULL;

-- 3. Daily token numbers such as A-017 (the number restarts every day).
CREATE TABLE token_sequence (
  seq_date DATE NOT NULL PRIMARY KEY,
  last_number INT NOT NULL
);
ALTER TABLE tokens ADD COLUMN token_date DATE NULL;
UPDATE tokens SET token_date = COALESCE(DATE(created_at), CURDATE()) WHERE token_id > 0;
ALTER TABLE tokens
  MODIFY COLUMN token_date DATE NOT NULL,
  ADD UNIQUE KEY uq_token_per_day (token_date, token_number);

-- 4. Put your existing staff member at Counter 1 (change the name or counter as needed).
UPDATE staff SET counter_id = 1 WHERE username = 'ram_staff';
