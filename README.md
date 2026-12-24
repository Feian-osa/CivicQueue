``markdown
# CivicQueue

A queue and token management system for a government service office. Citizens take a numbered token on their phone or on an office tablet, watch their place in line, and are called to a counter. Counter staff serve citizens one at a time, and an admin manages employees and reviews the day.

Built as a DBMS course project using **Node.js**, **Express**, and **MySQL**, with plain **HTML/CSS/JavaScript** on the front end.

## What Changed from the Initial Prototype

The initial prototype used a basic 4-table database (`services`, `counters`, `staff`, `tokens`) with a placeholder staff password, no counter ownership, and basic token statuses (`WAITING`, `CALLED`, `COMPLETED`, `NO_SHOW`). The final version adds:

- **Queue & Daily Numbering (`001` & `002` migrations)**
  - Daily resetting token numbers (e.g., `A-017`) powered by a new `token_sequence` table and a `token_date` column with a unique `(token_date, token_number)` constraint.
  - Combined single-line FIFO queue with `CANCELLED` status support, a `recalls` counter (auto no-show after 3 recalls), and a composite queue index (`idx_tokens_queue`).
- **Fixed Counters & Live Heartbeats (`002` migration)**
  - One-to-one counter assignments via `staff.counter_id` (unique foreign key to `counters`).
  - Live counter presence via `counters.last_seen` (90-second heartbeat), so crashed or closed screens are no longer counted when estimating wait times.
- **Admin, Soft-Deactivation & Audit Logging (`003` migration)**
  - New `admin.html` dashboard to add employees, assign counters, reset passwords, view daily reports, and inspect activity logs.
  - `staff.is_active` flag so employees are deactivated instead of deleted, preserving historical token records.
  - New `audit_log` table recording logins, failed logins, token actions, counter open/close events, and admin changes.
- **Security & Auth Overhaul**
  - Replaced placeholder password hashes with real `bcrypt` hashing and 8-hour `JWT` sessions with role checks (`STAFF` / `ADMIN`).
  - Removed hardcoded database credentials from `server.js`; all secrets now live in a git-ignored `.env` file.
  - Added parameterized SQL queries, rate limiting, and personal-data stripping on public/display endpoints.
- **UX, Kiosk & Testing**
  - Added `index.html?kiosk=1` shared-tablet kiosk mode, English/Nepali (`js/lang.js`), text sizing, high contrast, and printable tickets.
  - Added an automated HTTP test suite (`npm test`) that validates concurrency, permissions, privacy, and cleanup against an isolated `_test` database.

## Screens

| Screen | File | Who uses it |
|---|---|---|
| **Get a token** | `index.html` | Citizens, on their own phone or an office tablet. English and Nepali, text size and high contrast. |
| **Kiosk mode** | `index.html?kiosk=1` | A shared office tablet. Remembers nothing between citizens, prints a ticket, resets itself. |
| **Counter screen** | `staff.html` | One employee per counter. Call next, complete, no-show, recall, take a break. |
| **Waiting-room board** | `display.html` | A TV in the waiting room: who is being served at which counter, and who is next. |
| **Admin** | `admin.html` | Add employees, assign counters, reset passwords, disable accounts, daily report, activity log. |
| **Login** | `login.html` | Staff and admins. |

### How a visit works

1. The citizen picks a service and gets a token such as `A-017`. Numbers restart every day.
2. Everyone waits in **one combined line**. A counter always takes the person who has waited longest, whatever the service.
3. The citizen's phone shows their place and estimated wait, and rings when it is their turn. The waiting-room board shows the same.
4. The employee presses **Complete & call next**. After 3 recalls without an answer, the citizen is marked a **no-show**.
5. An employee going on a break presses **Close counter**. The system stops counting that counter when it estimates waits.

### Rules the system enforces

- **One employee, one fixed counter.** The counter comes from who is logged in, never from the browser.
- A counter counts as open only while its employee's screen keeps checking in (90 seconds), so a crashed computer is not counted.
- An employee cannot close the counter or log out while serving someone, and cannot finish another employee's citizen.
- Tokens left over from an earlier day are closed automatically when the server starts and every hour.
- Disabling an account takes effect immediately, even for someone who is already logged in.
- The system always keeps at least one active admin.

### Roles

| Can do | Citizen | STAFF | ADMIN |
|---|:-:|:-:|:-:|
| Take, follow and cancel own token | yes | | |
| Call, complete, no-show, recall at own counter | | yes | |
| Close or reopen own counter | | yes | |
| See the queue | | own counter | yes |
| Close another employee's token | | | yes |
| Add, edit, disable employees; reports; activity log | | | yes |

## Setup

You need **Node.js 18 or newer** and **MySQL 8**.

```bash
git clone <this repository>
cd CivicQueue
npm install

```

**1. Create a database user (do not use `root`)**

```sql
CREATE USER 'civicqueue'@'localhost' IDENTIFIED BY 'choose-a-strong-password';
GRANT ALL PRIVILEGES ON token_management_system.* TO 'civicqueue'@'localhost';
GRANT ALL PRIVILEGES ON token_management_test.*   TO 'civicqueue'@'localhost';  -- only needed for the tests

```

**2. Create the database.** Run `database.sql` in MySQL Workbench (or `mysql -u civicqueue -p < database.sql`).

**3. Settings.** Copy `.env.example` to `.env` and fill it in. `.env` is never committed.

```bash
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"   # paste the output as JWT_SECRET

```

**4. Create the first admin**, then start the server:

```bash
node create-staff.js admin "ChooseAStrongPassword" "Your Name" ADMIN
node server.js

```

**5. Open the pages** with VS Code Live Server (or any web server) and set `USE_MOCK: false` in `js/config.js`. Log in at `login.html` as the admin, then add employees on the **Employees** tab and give each one a counter.

Command-line alternative for an employee:

```bash
node create-staff.js sita "TheirPassword" "Sita Sharma" STAFF "Counter 2"

```

### Updating an existing database

Do not run `database.sql` again (it deletes data). Run the files in `migrations/` that you have not run yet, in order: `001`, `002`, `003`.

### Try it without a database

With `USE_MOCK: true` (the default in `js/config.js`) everything runs on fake data stored in the browser. Demo logins, all with password `demo1234`: `ram_staff` (Counter 1), `sita_staff` (Counter 2), `office_admin` (no counter). The admin page needs the real server.

## Tests

```bash
npm test

```

This builds a **separate** database (`token_management_test`, created from `database.sql` and deleted afterwards), starts the real server against it, and checks over HTTP:

* 25 citizens registering at the same instant get 25 different numbers (`A-001` to `A-025`)
* two counters calling at the same instant never get the same citizen
* queue position and wait estimate are correct
* every staff and admin route refuses anonymous visitors, and staff cannot use admin routes
* no-show, recall limit, breaks, logout rules, daily clean-up of old tokens
* the display board and the public status page contain no personal data
* admin actions (add employee, counter conflicts, password reset, disabling) and the activity log

The tests refuse to run unless the test database name ends in `_test`, so they cannot touch your real data.

## Security

* Passwords are stored only as bcrypt hashes. Login tokens expire after 8 hours.
* Secrets live in `.env`, which is git-ignored. **No password is in the code.** (Earlier versions had one in `server.js`. It was removed and the database password was changed.)
* Role and "active" status are read from the database on every request.
* All database queries use parameters, so user input cannot change a query.
* Failed logins and public routes are rate-limited.
* The public status page and the display board show only token numbers, never names or phone numbers. The daily report shows no citizen details.
* An activity log records logins, failed logins, calls, completions, no-shows, recalls, counter open/close, and every admin change. Passwords are never logged.

## Project layout

```
server.js            the whole API
create-staff.js      create or update an employee from the command line
database.sql         complete schema for a new installation
migrations/          changes for databases created by older versions
tests/               automated tests (npm test)
docs/                office-process.md: notes from the real office
index.html staff.html admin.html display.html login.html   the screens
style.css            all styling
js/                  config.js, api.js (all server calls + demo mode), lang.js (English/Nepali text),
                     customer.js, staff.js, admin.js, display.js, login.js

```

## Requirements from the real office

What the office actually does today (current process, volumes, counters, services, peak times, problems) is recorded in [\`docs/office-process.md\`]\([https://www.google.com/search?q=docs/office-process.md](https://www.google.com/search?q=docs/office-process.md)). The rules above come from the project owner's description and are marked there as \*to be confirmed\* during the office visit.

## Known limitations

* The pages are opened with a development server (Live Server). For real use the API server should also serve the pages.
* Sending SMS is not built. The "SMS me" option is stored but nothing is sent.
* A citizen's token can be looked up or cancelled by anyone who guesses its number. It shows only a position, never personal data.
* If an employee's computer crashes while serving someone, that citizen stays "being served" until the employee logs in again or an admin closes the token.
* Counters and services are changed in the database; the admin screen manages employees only.

```

```
