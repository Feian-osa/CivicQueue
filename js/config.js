// Change these to match your setup.
window.CQ_CONFIG = {
  // true  = runs with fake data stored in your browser (no backend needed)
  // false = talks to your Express server
  USE_MOCK: false,
  API_BASE: 'http://localhost:3000',   // use '' if Express serves these files itself
  POLL_MS: 5000,                       // how often the citizen/staff screens refresh

  // Shared office tablet (open index.html?kiosk=1):
  KIOSK_RESET_SECONDS: 30,   // how long a ticket stays on screen before the next citizen can start
  KIOSK_IDLE_SECONDS: 120,   // clear a half-filled form after this much inactivity

  COUNTERS: [
    { id: 1, name: 'Counter 1' },
    { id: 2, name: 'Counter 2' },
    { id: 3, name: 'Counter 3' }
  ]
};