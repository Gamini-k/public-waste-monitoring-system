(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const user = window.api.user();
  const page = document.body.dataset.page;
  const notify = (message, type = 'success') => {
    const box = $('#message');
    if (!box) return;
    box.textContent = message;
    box.className = `notice ${type}`;
    box.hidden = false;
  };
  const escapeHtml = (value = '') => String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
  const date = (value) => new Date(value).toLocaleString();
  const mapLink = (lat, lng) => `https://www.google.com/maps?q=${encodeURIComponent(`${lat},${lng}`)}`;
  const statusLabel = (status) => status.replaceAll('_', ' ');
  const requireUser = (...roles) => {
    if (!window.api.token() || !user) { location.href = 'login.html'; return false; }
    if (roles.length && !roles.includes(user.role)) { location.href = 'dashboard.html'; return false; }
    return true;
  };
  const getLocation = () => new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('This browser does not support GPS location.'));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ latitude: coords.latitude, longitude: coords.longitude }),
      (error) => reject(new Error(error.code === 1 ? 'Location permission is required to submit this proof.' : 'Could not get your location. Enable GPS and try again.')),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
    );
  });
  const card = (complaint, options = {}) => {
    const assignments = complaint.assignments || [];
    const active = assignments.find((item) => !['reassigned', 'completed', 'rejected'].includes(item.status)) || assignments[0];
    const completion = complaint.completion_photos?.[0];
    const assignmentControls = options.admin && options.workers
      ? `<form class="assign-form" data-id="${complaint.id}"><label>Assign worker<select name="workerId" required><option value="">Choose worker</option>${options.workers.map((worker) => `<option value="${worker.id}">${escapeHtml(worker.profiles?.full_name || worker.profiles?.email || worker.id)}</option>`).join('')}</select></label><button class="button small" type="submit">Assign / reassign</button></form>`
      : '';
    const proofForm = options.worker && ['assigned', 'in_progress'].includes(complaint.status)
      ? `<form class="completion-form stack" data-id="${complaint.id}">${complaint.status === 'assigned' ? '<button class="button secondary small start-task" type="button">Start task</button>' : ''}<label>After-cleaning photo<input type="file" name="photo" accept="image/jpeg,image/png,image/webp" required></label><button class="button small" type="submit">Capture GPS & submit proof</button></form>`
      : '';
    const reopenButton = options.admin && complaint.status === 'rejected'
      ? `<button class="button secondary small reopen-complaint" data-id="${complaint.id}" type="button">Reopen complaint</button>`
      : '';
    const reviewLink = options.user && complaint.status === 'awaiting_review'
      ? `<a class="button small" href="review.html?id=${encodeURIComponent(complaint.id)}">Review completed work</a>`
      : '';
    return `<article class="complaint-card">
      <div class="card-top"><span class="badge ${escapeHtml(complaint.status)}">${escapeHtml(statusLabel(complaint.status))}</span><time>${escapeHtml(date(complaint.created_at))}</time></div>
      <p>${escapeHtml(complaint.description)}</p>
      <div class="photo-pair"><a href="${escapeHtml(complaint.photo_url)}" target="_blank" rel="noopener"><img src="${escapeHtml(complaint.photo_url)}" alt="Reported garbage"></a>
        ${completion ? `<a href="${escapeHtml(completion.photo_url)}" target="_blank" rel="noopener"><img src="${escapeHtml(completion.photo_url)}" alt="Worker completion proof"></a>` : ''}</div>
      <p class="meta">Reported GPS: <a href="${mapLink(complaint.latitude, complaint.longitude)}" target="_blank" rel="noopener">${complaint.latitude}, ${complaint.longitude} · Open map</a></p>
      ${active?.profiles ? `<p class="meta">Worker: ${escapeHtml(active.profiles.full_name || active.profiles.email)}</p>` : ''}
      ${completion ? `<p class="meta">Worker GPS: <a href="${mapLink(completion.latitude, completion.longitude)}" target="_blank" rel="noopener">${completion.latitude}, ${completion.longitude} · Open map</a> · ${escapeHtml(date(completion.created_at))}</p>` : ''}
      ${complaint.reviews?.length ? `<div class="history"><strong>Feedback history</strong>${complaint.reviews.map((review) => `<p>${escapeHtml(review.decision)}${review.reason ? `: ${escapeHtml(review.reason)}` : ''} · ${escapeHtml(date(review.created_at))}</p>`).join('')}</div>` : ''}
      ${assignmentControls}${reopenButton}${proofForm}${reviewLink}</article>`;
  };
  const loadNotifications = async () => {
    const target = $('#notifications');
    if (!target || !user) return;
    const items = await window.api.request('/notifications');
    target.innerHTML = items.length ? items.map((item) => `<li class="${item.read_at ? 'read' : ''}"><span>${escapeHtml(item.message)}</span><small>${escapeHtml(date(item.created_at))}</small>${item.complaint_id ? `<a href="review.html?id=${encodeURIComponent(item.complaint_id)}">Open</a>` : ''}<button class="text-button mark-read" data-id="${item.id}" ${item.read_at ? 'disabled' : ''}>Mark read</button></li>`).join('') : '<li>No notifications yet.</li>';
    $$('.mark-read', target).forEach((button) => button.addEventListener('click', async () => {
      try { await window.api.request(`/notifications/${button.dataset.id}/read`, { method: 'PATCH' }); await loadNotifications(); }
      catch (error) { notify(error.message, 'error'); }
    }));
  };

  if (page === 'login' || page === 'register') {
    $('#auth-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const payload = Object.fromEntries(form.entries());
      const button = $('button[type=submit]', event.currentTarget);
      button.disabled = true;
      try {
        if (page === 'register') {
          await window.api.json('/auth/register', 'POST', payload);
          notify('Account created. Sign in to continue. If email confirmation is enabled, verify your inbox first.');
          setTimeout(() => { location.href = 'login.html'; }, 1800);
        } else {
          const result = await window.api.json('/auth/login', 'POST', payload);
          const requested = new URLSearchParams(location.search).get('role');
          if (requested === 'admin' && result.user.role !== 'admin') throw new Error('This account does not have administrator access.');
          if (requested === 'worker' && result.user.role !== 'worker') throw new Error('This account is not registered as a worker.');
          localStorage.setItem('waste_access_token', result.accessToken);
          localStorage.setItem('waste_user', JSON.stringify(result.user));
          location.href = result.user.role === 'admin' ? 'admin.html' : result.user.role === 'worker' ? 'worker.html' : 'dashboard.html';
        }
      } catch (error) { notify(error.message, 'error'); }
      finally { button.disabled = false; }
    });
  }

  if (page === 'report') {
    if (!requireUser('user')) return;
    $('#report-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const button = $('button[type=submit]', form);
      button.disabled = true;
      try {
        notify('Requesting your current GPS location…');
        const locationData = await getLocation();
        const data = new FormData(form);
        data.set('latitude', locationData.latitude);
        data.set('longitude', locationData.longitude);
        await window.api.request('/complaints', { method: 'POST', body: data });
        form.reset();
        notify('Complaint submitted. The administration team has been notified.');
      } catch (error) { notify(error.message, 'error'); }
      finally { button.disabled = false; }
    });
  }

  if (['dashboard', 'admin', 'worker'].includes(page)) {
    const allowed = page === 'admin' ? ['admin'] : page === 'worker' ? ['worker'] : ['user'];
    if (!requireUser(...allowed)) return;
    $('#welcome').textContent = `Welcome, ${user.full_name}`;
    const load = async () => {
      try {
        const [complaints, workers] = await Promise.all([
          window.api.request('/complaints'),
          page === 'admin' ? window.api.request('/admin/workers') : Promise.resolve([])
        ]);
        if (page === 'admin') {
          const summary = await window.api.request('/admin/summary');
          $('#stats').innerHTML = [['Users', summary.users], ['Workers', summary.workers], ['Complaints', summary.total], ['Active', summary.pending], ['Completed', summary.completed], ['Rejected', summary.rejected]]
            .map(([label, count]) => `<div class="stat"><strong>${count}</strong><span>${label}</span></div>`).join('');
        }
        $('#complaints').innerHTML = complaints.length ? complaints.map((item) => card(item, {
          admin: page === 'admin', workers, worker: page === 'worker', user: page === 'dashboard'
        })).join('') : '<div class="empty-state">No complaints to show yet.</div>';
        $$('.assign-form').forEach((form) => form.addEventListener('submit', async (event) => {
          event.preventDefault();
          try {
            await window.api.json(`/complaints/${form.dataset.id}/assign`, 'POST', { workerId: new FormData(form).get('workerId') });
            notify('Worker assignment saved and notifications sent.');
            await load();
          } catch (error) { notify(error.message, 'error'); }
        }));
        $$('.completion-form').forEach((form) => form.addEventListener('submit', async (event) => {
          event.preventDefault();
          const button = $('button[type=submit]', form);
          button.disabled = true;
          try {
            notify('Capturing your current GPS location…');
            const gps = await getLocation();
            const data = new FormData(form);
            data.set('latitude', gps.latitude);
            data.set('longitude', gps.longitude);
            await window.api.request(`/complaints/${form.dataset.id}/complete`, { method: 'POST', body: data });
            notify('Completion proof submitted for user review.');
            await load();
          } catch (error) { notify(error.message, 'error'); }
          finally { button.disabled = false; }
        }));
        $$('.start-task').forEach((button) => button.addEventListener('click', async () => {
          try {
            await window.api.request(`/complaints/${button.closest('.completion-form').dataset.id}/start`, { method: 'POST' });
            notify('Task marked in progress.');
            await load();
          } catch (error) { notify(error.message, 'error'); }
        }));
        $$('.reopen-complaint').forEach((button) => button.addEventListener('click', async () => {
          try {
            await window.api.json(`/complaints/${button.dataset.id}/status`, 'PATCH', { status: 'pending' });
            notify('Complaint reopened.');
            await load();
          } catch (error) { notify(error.message, 'error'); }
        }));
      } catch (error) { notify(error.message, 'error'); }
    };
    load();
    loadNotifications().catch((error) => notify(error.message, 'error'));
    $('#refresh')?.addEventListener('click', load);
  }

  if (page === 'review') {
    if (!requireUser('user')) return;
    const form = $('#review-form');
    const complaintId = new URLSearchParams(location.search).get('id');
    if (!complaintId) { notify('Open a complaint from your dashboard to review it.', 'error'); return; }
    window.api.request(`/complaints/${encodeURIComponent(complaintId)}`).then((item) => {
      $('#review-complaint').innerHTML = card(item, { user: true });
    }).catch((error) => notify(error.message, 'error'));
    form?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(form).entries());
      try {
        const result = await window.api.json(`/complaints/${encodeURIComponent(complaintId)}/review`, 'POST', values);
        notify(result.message);
        form.reset();
      } catch (error) { notify(error.message, 'error'); }
    });
  }

  $$('.logout').forEach((button) => button.addEventListener('click', () => window.api.logout()));
  $$('.account-name').forEach((element) => { if (user) element.textContent = user.full_name; });
  if (user && $('#account')) $('#account').textContent = `${user.full_name} · ${user.role}`;
})();
