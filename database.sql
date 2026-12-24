-- CivicQueue database: complete schema for a NEW installation.
--
--   * This file matches the code in this repository. It already contains every change
--     that the files in /migrations apply, so a new computer only needs this one file.
--   * Running it again DELETES all data (it drops and recreates every table).
--   * It creates no staff accounts. Create the first admin with:
--       node create-staff.js admin "ChooseAStrongPassword" "Your Name" ADMIN
--
-- Existing database from an older version? Do not run this file. Run the files in
-- /migrations that you have not run yet, in order (001, 002, 003).

CREATE DATABASE IF NOT EXISTS token_management_system CHARACTER SET utf8mb4;
USE token_management_system;

SET FOREIGN_KEY_CHECKS = 0;

DROP TABLE IF EXISTS `audit_log`;
CREATE TABLE `audit_log` (
  `log_id` bigint NOT NULL AUTO_INCREMENT,
  `happened_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `staff_id` int DEFAULT NULL,
  `action` varchar(40) NOT NULL,
  `target` varchar(100) DEFAULT NULL,
  `details` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`log_id`),
  KEY `idx_audit_time` (`happened_at`),
  KEY `idx_audit_staff` (`staff_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
DROP TABLE IF EXISTS `counters`;
CREATE TABLE `counters` (
  `counter_id` int NOT NULL AUTO_INCREMENT,
  `counter_number` varchar(20) NOT NULL,
  `status` enum('OPEN','CLOSED','BUSY') DEFAULT 'CLOSED',
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  `last_seen` datetime DEFAULT NULL,
  PRIMARY KEY (`counter_id`),
  UNIQUE KEY `counter_number` (`counter_number`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
DROP TABLE IF EXISTS `services`;
CREATE TABLE `services` (
  `service_id` int NOT NULL AUTO_INCREMENT,
  `service_name` varchar(100) NOT NULL,
  `estimated_duration_minutes` int DEFAULT '15',
  `is_active` tinyint(1) DEFAULT '1',
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`service_id`),
  UNIQUE KEY `service_name` (`service_name`),
  CONSTRAINT `services_chk_1` CHECK ((`estimated_duration_minutes` > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
DROP TABLE IF EXISTS `staff`;
CREATE TABLE `staff` (
  `staff_id` int NOT NULL AUTO_INCREMENT,
  `full_name` varchar(100) NOT NULL,
  `username` varchar(50) NOT NULL,
  `password_hash` varchar(255) NOT NULL,
  `role` enum('STAFF','ADMIN') DEFAULT 'STAFF',
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  `counter_id` int DEFAULT NULL,
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  PRIMARY KEY (`staff_id`),
  UNIQUE KEY `username` (`username`),
  UNIQUE KEY `uq_staff_counter` (`counter_id`),
  CONSTRAINT `fk_staff_counter` FOREIGN KEY (`counter_id`) REFERENCES `counters` (`counter_id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
DROP TABLE IF EXISTS `token_sequence`;
CREATE TABLE `token_sequence` (
  `seq_date` date NOT NULL,
  `last_number` int NOT NULL,
  PRIMARY KEY (`seq_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
DROP TABLE IF EXISTS `tokens`;
CREATE TABLE `tokens` (
  `token_id` bigint NOT NULL AUTO_INCREMENT,
  `token_number` varchar(20) NOT NULL,
  `citizen_name` varchar(100) NOT NULL,
  `citizen_phone` varchar(15) NOT NULL,
  `status` enum('WAITING','CALLED','COMPLETED','NO_SHOW','CANCELLED') DEFAULT 'WAITING',
  `service_id` int NOT NULL,
  `counter_id` int DEFAULT NULL,
  `staff_id` int DEFAULT NULL,
  `created_at` datetime DEFAULT CURRENT_TIMESTAMP,
  `called_at` datetime DEFAULT NULL,
  `completed_at` datetime DEFAULT NULL,
  `recalls` int NOT NULL DEFAULT '0',
  `token_date` date NOT NULL,
  PRIMARY KEY (`token_id`),
  UNIQUE KEY `uq_token_per_day` (`token_date`,`token_number`),
  KEY `fk_tokens_services` (`service_id`),
  KEY `fk_tokens_counters` (`counter_id`),
  KEY `fk_tokens_staff` (`staff_id`),
  KEY `idx_tokens_queue` (`service_id`,`status`,`created_at`),
  CONSTRAINT `fk_tokens_counters` FOREIGN KEY (`counter_id`) REFERENCES `counters` (`counter_id`) ON DELETE SET NULL,
  CONSTRAINT `fk_tokens_services` FOREIGN KEY (`service_id`) REFERENCES `services` (`service_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_tokens_staff` FOREIGN KEY (`staff_id`) REFERENCES `staff` (`staff_id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

SET FOREIGN_KEY_CHECKS = 1;

-- Starting data: the services offered and the counters in the office.
-- Counters start closed. A counter opens when its employee logs in.
INSERT INTO services (service_id, service_name, estimated_duration_minutes) VALUES
  (1, 'New Driving License', 20),
  (2, 'License Renewal', 15),
  (3, 'Document Verification', 10);

INSERT INTO counters (counter_id, counter_number, status) VALUES
  (1, 'Counter 1', 'CLOSED'),
  (2, 'Counter 2', 'CLOSED'),
  (3, 'Counter 3', 'CLOSED');
