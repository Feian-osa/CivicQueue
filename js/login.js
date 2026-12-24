(() => {
  const api = window.CQ_API;
  const $ = (s) => document.querySelector(s);

  const already = api.session();
  if (already) { location.replace(already.role === 'ADMIN' ? 'admin.html' : 'staff.html'); return; }   // already logged in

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
      const who = await api.login(username, password);
      location.replace(who.role === 'ADMIN' ? 'admin.html' : 'staff.html');
    } catch (ex) {
      err.textContent = ex.message || 'Could not log in. Try again.'; err.hidden = false;
      $('#password').value = ''; $('#password').focus();
    } finally {
      btn.disabled = false; btn.textContent = 'Log in';
    }
  });
})();
