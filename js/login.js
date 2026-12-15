(() => {
  const api = window.CQ_API;
  const $ = (s) => document.querySelector(s);

  if (api.session()) { location.replace('staff.html'); return; }   // already logged in

  $('#show').onchange = (e) => { $('#password').type = e.target.checked ? 'text' : 'password'; };

  $('#login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = $('#username').value.trim(), password = $('#password').value;
    const err = $('#error'), btn = $('#submit');
    if (!username || !password) {
      err.textContent = 'Enter your username and password.'; err.hidden = false; return;
    }
    btn.disabled = true; btn.textContent = 'Logging in…'; err.hidden = true;
    try {
      await api.login(username, password);
      location.replace('staff.html');
    } catch (ex) {
      err.textContent = ex.message || 'Could not log in. Try again.'; err.hidden = false;
      $('#password').value = ''; $('#password').focus();
    } finally {
      btn.disabled = false; btn.textContent = 'Log in';
    }
  });
})();