-- Run this once in MySQL Workbench (select the token_management_system schema first)
USE token_management_system;

ALTER TABLE tokens
  MODIFY COLUMN status ENUM('WAITING','CALLED','COMPLETED','NO_SHOW','CANCELLED') DEFAULT 'WAITING',
  ADD COLUMN recalls INT NOT NULL DEFAULT 0;

-- Faster queue lookups
CREATE INDEX idx_tokens_queue ON tokens (service_id, status, created_at);
