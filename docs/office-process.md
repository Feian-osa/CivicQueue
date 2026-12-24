# The real office process

> **Status: to be completed after visiting an office.** This page must describe what really
> happens today, written from what you saw and heard, not from what the system assumes.
> Sections marked **[TO FILL]** need your own observations. Do not invent entries.

## 1. Visit details  **[TO FILL]**

| | |
|---|---|
| Office visited | |
| Date and time of visit | |
| Who you spoke to (role, not name) | |
| How long you observed | |
| Photos / sketches kept (no faces, no personal documents) | |

## 2. How people are served today  **[TO FILL]**

Describe the journey of one citizen from the door to the exit, step by step.

1. How does a citizen arrive and find the right place?
2. How is the order of service decided today (paper slip, shouting numbers, first come first served, someone at the door)?
3. How does a citizen know it is their turn?
4. What happens at the counter, and what documents are checked?
5. What happens when a citizen is not present when called?
6. What happens when a counter employee leaves (lunch, prayer, toilet, meeting)?
7. How does the office handle elderly, disabled, or urgent cases?
8. What is recorded at the end of the day, and by whom?

Draw the flow here (photo of a sketch is fine): `docs/process-diagram.jpg`

## 3. Numbers to collect  **[TO FILL]**

| Question | Your observation |
|---|---|
| Counters open at the same time | |
| Services offered, and how they differ in time | |
| Citizens per day (ordinary / busiest day) | |
| Opening hours and busiest hours | |
| Average time at a counter, per service (time at least 10 citizens) | |
| Longest wait you saw | |
| Does each employee always sit at the same counter? | |
| Does every counter handle every service? | |
| How many employees would need accounts? | |
| Are there computers, a TV, a printer, and internet at the counters? | |

## 4. Problems the staff and citizens described  **[TO FILL]**

| Problem | Who said it | How often |
|---|---|---|
| | | |

## 5. What the system assumes (to confirm at the visit)

These rules come from the project owner's description of the office, not from an observation yet.
For each one, write **Confirmed**, **Wrong** (and what is true), or **Partly**.

| Assumption built into the system | Result |
|---|---|
| Every employee has one fixed counter and never uses another | |
| Every counter can serve every service, so one combined line is fair | |
| When an employee needs a break they close their counter | |
| After finishing, the employee immediately calls the next citizen | |
| A citizen who does not come after 3 recalls is a no-show | |
| Tokens not served by the end of the day are cancelled, and numbers start again next morning | |
| Citizens have smartphones, or an office tablet and printer is needed | |
| Citizens need Nepali as well as English | |
| A waiting-room screen is wanted | |
| An admin (office head) needs a daily report and a record of who did what | |

## 6. Findings that change the system  **[TO FILL]**

| Finding from the visit | Change made to the system |
|---|---|
| | |

## 7. How the system maps to the office

| Office need | Where it is in the system |
|---|---|
| Fair order of service | One combined line, longest wait first (`/api/tokens/call`) |
| Citizens know when to go | Phone alert, waiting-room board (`display.html`) |
| Staff breaks | Close / reopen counter |
| Absent citizens | Recall up to 3 times, then no-show |
| End of day | Old tokens closed automatically; numbers restart daily |
| Accountability | One account per employee, activity log (`admin.html`) |
| Management overview | Daily report (`admin.html`) |
