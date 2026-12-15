// Change these to match your setup.
window.CQ_CONFIG = {
  // true  = runs with fake data stored in your browser (no backend needed)
  // false = talks to your Express server
  USE_MOCK: false,
  API_BASE: 'http://localhost:3000',   // use '' if Express serves these files itself
  POLL_MS: 5000,                       // how often the citizen/staff screens refresh

  COUNTERS: [
    { id: 1, name: 'Counter 1' },
    { id: 2, name: 'Counter 2' },
    { id: 3, name: 'Counter 3' }
  ]
};