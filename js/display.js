// Waiting-room screen: big, read-only, refreshes by itself. Shows token numbers only, never names.
(() => {
  const C = window.CQ_CONFIG, api = window.CQ_API;
  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const st = { seen: null, sig: '', sound: false, audio: null };
  const IDLE = { FREE: 'Free · खाली', CLOSED: 'Closed · बन्द' };

  // "A-017" read aloud as "A 0 1 7"
  const spell = (n) => n.replace('-', ' ').replace(/\d/g, (d) => d + ' ').trim();

  function chime() {
    const a = st.audio; if (!a) return;
    [880, 660, 880].forEach((f, i) => {
      const o = a.createOscillator(), g = a.createGain(), at = a.currentTime + i * 0.25;
      o.frequency.value = f; g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(0.3, at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.2);
      o.connect(g); g.connect(a.destination); o.start(at); o.stop(at + 0.22);
    });
  }
  function announce(c) {
    const text = `Token ${spell(c.token_number)}, please go to ${c.name}`;
    $('#live').textContent = ''; setTimeout(() => { $('#live').textContent = text; }, 50);
    if (!st.sound) return;
    try { chime(); } catch (_) {}
    if ('speechSynthesis' in window) {
      const u = new SpeechSynthesisUtterance(text); u.lang = 'en';
      setTimeout(() => { speechSynthesis.cancel(); speechSynthesis.speak(u); }, 900);
    }
  }

  function render(b) {
    const sig = JSON.stringify(b);
    if (sig === st.sig) return;              // nothing changed: leave the screen (and the highlight) alone
    st.sig = sig;
    const cards = b.counters.map((c) => {
      const card = el('div', `b-card ${c.state.toLowerCase()}`);
      card.append(el('div', 'b-cname', c.name), el('div', 'b-token', c.token_number || '—'),
        el('div', 'b-state', c.state === 'SERVING' ? 'Please go to this counter · कृपया यो काउन्टरमा जानुहोस्' : IDLE[c.state]));
      if (st.seen && c.token_number && st.seen[c.name] !== c.token_number) { card.classList.add('flash'); announce(c); }
      return card;
    });
    $('#counters').replaceChildren(...cards);
    st.seen = Object.fromEntries(b.counters.map((c) => [c.name, c.token_number]));   // the first load announces nothing

    $('#next').replaceChildren(...b.next.map((n) => el('li', null, n)));
    $('#waiting').textContent = b.waiting;
  }

  async function refresh() {
    try { render(await api.board()); $('#offline').hidden = true; }
    catch (_) { $('#offline').hidden = false; }
  }
  function clock() { $('#clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }

  $('#sound').onclick = () => {                  // browsers only allow sound after a tap
    st.sound = !st.sound;
    $('#sound').setAttribute('aria-pressed', String(st.sound));
    $('#sound').textContent = st.sound ? 'Sound on' : 'Turn on sound';
    if (st.sound) {
      try { st.audio = st.audio || new (window.AudioContext || window.webkitAudioContext)(); st.audio.resume(); chime(); } catch (_) {}
    }
  };
  clock(); setInterval(clock, 1000);
  refresh(); setInterval(refresh, Math.min(C.POLL_MS || 3000, 3000));
  window.addEventListener('storage', (e) => { if (e.key === window.CQ_MOCK_KEY) refresh(); });
})();
