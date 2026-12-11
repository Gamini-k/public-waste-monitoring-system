(() => {
  const base = window.APP_CONFIG?.API_BASE_URL;
  if (!base) throw new Error('Set APP_CONFIG.API_BASE_URL in frontend/js/config.js.');
  window.api = {
    token() { return localStorage.getItem('waste_access_token'); },
    user() {
      try { return JSON.parse(localStorage.getItem('waste_user')); }
      catch { return null; }
    },
    async request(path, options = {}) {
      const headers = new Headers(options.headers || {});
      if (this.token()) headers.set('Authorization', `Bearer ${this.token()}`);
      if (options.body && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json');
      const response = await fetch(`${base}${path}`, { ...options, headers });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
      return data;
    },
    json(path, method, data) {
      return this.request(path, { method, body: JSON.stringify(data) });
    },
    logout() {
      localStorage.removeItem('waste_access_token');
      localStorage.removeItem('waste_user');
      location.href = 'login.html';
    }
  };
})();
