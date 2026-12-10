/* ══════════════════════════════════════════════════════════
   AURUM × Google Calendar
   Двусторонняя синхронизация с отдельным календарём AURUM.
   ══════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  const CONFIG = Object.assign({
    googleClientId: '',
    reminderMinutes: 15,
    allDayReminderMinutes: 540,
    calendarName: 'AURUM'
  }, window.AURUM_CONFIG || {});

  const SCOPE = 'https://www.googleapis.com/auth/calendar';
  const ROOT = 'https://www.googleapis.com/calendar/v3';

  const KEYS = {
    client: 'aurum.google.clientId',
    calendar: 'aurum.google.calendarId',
    last: 'aurum.google.lastSync',
    trash: 'aurum.google.trash',
    token: 'aurum.google.token',
    expiry: 'aurum.google.expiry'
  };

  const PRIO_LABEL = { high: 'Важно', medium: 'Обычно', low: 'Идея' };

  const TZ = (function () {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Minsk'; }
    catch (err) { return 'Europe/Minsk'; }
  })();

  const st = {
    clientId: '',
    calendarId: '',
    token: '',
    expiry: 0,
    lastSync: 0,
    status: 'off',
    error: '',
    formError: '',
    busy: false,
    modalOpen: false,
    editClient: false,
    silent: false,
    gis: null,
    debounce: 0,
    timer: 0,
    lastFocus: null
  };

  let els = {};
  let tombstones = new Set();

  /* ─────────────── Utils ─────────────── */
  const $ = (sel, root = document) => root.querySelector(sel);
  const pad2 = (n) => String(n).padStart(2, '0');
  const keyOf = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

  function fromKey(s) {
    const [y, m, d] = String(s).split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function addDays(dateStr, n) {
    const d = fromKey(dateStr);
    d.setDate(d.getDate() + n);
    return keyOf(d);
  }

  function addMinutes(dateStr, timeStr, minutes) {
    const [h, m] = String(timeStr).split(':').map(Number);
    const d = fromKey(dateStr);
    d.setHours(h, (m || 0) + minutes, 0, 0);
    return `${keyOf(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:00`;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function read(key, fallback = '') {
    try {
      const value = localStorage.getItem(key);
      return value === null ? fallback : value;
    } catch (err) { return fallback; }
  }

  function write(key, value) {
    try { localStorage.setItem(key, value); } catch (err) { /* ignore */ }
  }

  function remove(key) {
    try { localStorage.removeItem(key); } catch (err) { /* ignore */ }
  }

  function readSession(key, fallback = '') {
    try {
      const value = sessionStorage.getItem(key);
      return value === null ? fallback : value;
    } catch (err) { return fallback; }
  }

  function writeSession(key, value) {
    try { sessionStorage.setItem(key, value); } catch (err) { /* ignore */ }
  }

  function removeSession(key) {
    try { sessionStorage.removeItem(key); } catch (err) { /* ignore */ }
  }

  function lastSyncText() {
    if (!st.lastSync) return 'ещё не синхронизировалось';
    const diff = Date.now() - st.lastSync;
    if (diff < 60000) return 'только что';
    if (diff < 3600000) return `${Math.round(diff / 60000)} мин назад`;
    const d = new Date(st.lastSync);
    return `сегодня, ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
  }

  class ApiError extends Error {
    constructor(message, status) {
      super(message);
      this.name = 'ApiError';
      this.status = status || 0;
    }
  }

  /* ─────────────── Tombstones ─────────────── */
  function loadTrash() {
    try {
      const raw = JSON.parse(read(KEYS.trash, '[]'));
      tombstones = new Set(Array.isArray(raw) ? raw.filter((x) => typeof x === 'string') : []);
    } catch (err) {
      tombstones = new Set();
    }
  }

  function saveTrash() {
    write(KEYS.trash, JSON.stringify([...tombstones]));
  }

  /* ─────────────── Google API ─────────────── */
  function clearToken() {
    st.token = '';
    st.expiry = 0;
    removeSession(KEYS.token);
    removeSession(KEYS.expiry);
  }

  function restoreToken() {
    const token = readSession(KEYS.token);
    const expiry = Number(readSession(KEYS.expiry, '0')) || 0;
    if (token && expiry > Date.now() + 30000) {
      st.token = token;
      st.expiry = expiry;
      return true;
    }
    if (token) clearToken();
    return false;
  }

  function loadGis() {
    if (window.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
    if (st.gis) return st.gis;
    st.gis = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => {
        st.gis = null;
        reject(new Error('Не удалось загрузить Google Sign-In. Проверьте интернет.'));
      };
      document.head.appendChild(script);
    });
    return st.gis;
  }

  function requestToken() {
    if (location.protocol === 'file:') {
      return Promise.reject(new Error('Google-вход не работает из локального файла. Откройте приложение по адресу http(s).'));
    }
    return loadGis().then(() => new Promise((resolve, reject) => {
      let settled = false;
      let timer = 0;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };
      timer = window.setTimeout(() => finish(new Error('Вход через Google не завершён. Разрешите всплывающие окна и попробуйте снова.')), 90000);

      let client;
      try {
        client = google.accounts.oauth2.initTokenClient({
          client_id: st.clientId,
          scope: SCOPE,
          callback: (resp) => {
            if (!resp || resp.error || !resp.access_token) {
              finish(new Error((resp && resp.error_description) || 'Google не выдал доступ'));
              return;
            }
            st.token = resp.access_token;
            const expires = Number(resp.expires_in) || 3600;
            st.expiry = Date.now() + Math.max(120, expires - 60) * 1000;
            writeSession(KEYS.token, st.token);
            writeSession(KEYS.expiry, String(st.expiry));
            finish();
          },
          error_callback: (err) => {
            finish(new Error((err && err.message) || 'Вход через Google отменён'));
          }
        });
      } catch (err) {
        finish(new Error('Проверьте Client ID и адрес приложения: ' + err.message));
        return;
      }
      client.requestAccessToken({ prompt: '' });
    }));
  }

  async function api(path, options = {}) {
    if (!st.token) throw new ApiError('Требуется вход в Google', 401);

    const response = await fetch(ROOT + path, {
      method: options.method || 'GET',
      headers: {
        Authorization: 'Bearer ' + st.token,
        'Content-Type': 'application/json'
      },
      body: options.body ? JSON.stringify(options.body) : undefined
    });

    if (response.status === 401) {
      clearToken();
      throw new ApiError('Сессия Google истекла — войдите снова', 401);
    }
    if (response.status === 404 && (options.method || 'GET') === 'DELETE') return null;
    if (response.status === 410) return null;

    if (!response.ok) {
      let message = response.status + ' ' + response.statusText;
      try {
        const data = await response.json();
        if (data && data.error && data.error.message) message = data.error.message;
      } catch (err) { /* ignore */ }
      throw new ApiError(message, response.status);
    }

    if (response.status === 204) return null;
    try { return await response.json(); } catch (err) { return null; }
  }

  async function ensureCalendar() {
    const previous = st.calendarId;

    if (st.calendarId) {
      try {
        const calendar = await api('/calendars/' + encodeURIComponent(st.calendarId));
        if (calendar && calendar.id) return;
      } catch (err) {
        if (err.status !== 404) throw err;
        st.calendarId = '';
      }
    }

    const list = await api('/users/me/calendarList?maxResults=250&minAccessRole=owner');
    const name = CONFIG.calendarName;
    const found = (list.items || []).find((c) => c.summary === name || c.summaryOverride === name);

    let id;
    if (found) {
      id = found.id;
    } else {
      const created = await api('/calendars', {
        method: 'POST',
        body: {
          summary: name,
          timeZone: TZ,
          description: 'Задачи приложения AURUM · синхронизация'
        }
      });
      id = created.id;
    }

    st.calendarId = id;
    write(KEYS.calendar, id);

    const hasRemoteLinks = (state.tasks || []).some((t) => t.googleId);
    if (hasRemoteLinks && previous !== id) resetGoogleLinks();
  }

  function resetGoogleLinks() {
    for (const task of state.tasks) {
      if (task.googleId) {
        delete task.googleId;
        delete task.etag;
        task.dirty = true;
      }
    }
    st.lastSync = 0;
    remove(KEYS.last);
  }

  async function fetchEvents() {
    const items = [];
    let pageToken = '';
    let truncated = false;

    do {
      const params = new URLSearchParams({
        timeMin: '2000-01-01T00:00:00Z',
        timeMax: '2100-01-01T00:00:00Z',
        maxResults: '2500',
        singleEvents: 'true',
        showDeleted: 'false',
        privateExtendedProperty: 'aurum=1'
      });
      if (pageToken) params.set('pageToken', pageToken);

      const data = await api('/calendars/' + encodeURIComponent(st.calendarId) + '/events?' + params.toString());
      items.push(...(data.items || []));
      pageToken = data.nextPageToken || '';
      if (items.length >= 5000) { truncated = true; break; }
    } while (pageToken);

    return { items, truncated };
  }

  /* ─────────────── Mapping ─────────────── */
  function toEvent(task) {
    const timed = Boolean(task.time);
    const priority = PRIO_LABEL[task.priority] ? task.priority : 'medium';
    const event = {
      summary: task.title,
      description: 'AURUM · ' + PRIO_LABEL[priority] + (task.done ? ' · выполнено' : ''),
      extendedProperties: {
        private: {
          aurum: '1',
          aurumId: task.id,
          priority: priority,
          done: task.done ? '1' : '0'
        }
      },
      reminders: {
        useDefault: false,
        overrides: [{
          method: 'popup',
          minutes: timed ? CONFIG.reminderMinutes : CONFIG.allDayReminderMinutes
        }]
      },
      transparency: task.done ? 'transparent' : 'opaque',
      colorId: task.done ? '8' : (priority === 'high' ? '11' : priority === 'low' ? '9' : '5')
    };

    if (timed) {
      event.start = { dateTime: `${task.date}T${task.time}:00`, timeZone: TZ };
      event.end = { dateTime: addMinutes(task.date, task.time, 30), timeZone: TZ };
    } else {
      event.start = { date: task.date };
      event.end = { date: addDays(task.date, 1) };
    }

    return event;
  }

  function toTask(event) {
    const priv = (event.extendedProperties && event.extendedProperties.private) || {};
    const start = event.start || {};
    let date = '';
    let time = '';

    if (start.date) {
      date = start.date;
    } else if (start.dateTime) {
      const parsed = new Date(start.dateTime);
      if (Number.isNaN(parsed.getTime())) return null;
      date = keyOf(parsed);
      time = `${pad2(parsed.getHours())}:${pad2(parsed.getMinutes())}`;
    } else {
      return null;
    }

    return {
      id: priv.aurumId || ('g' + event.id),
      googleId: event.id,
      title: event.summary || 'Без названия',
      date: date,
      time: time,
      priority: PRIO_LABEL[priv.priority] ? priv.priority : 'medium',
      done: priv.done === '1',
      updatedAt: event.updated ? (Date.parse(event.updated) || Date.now()) : Date.now(),
      etag: event.etag || '',
      dirty: false
    };
  }

  function applyRemote(payload) {
    const tasks = state.tasks;
    const detectDeletes = st.lastSync > 0 && !payload.truncated;
    const seen = new Set();
    const byGoogle = new Map();
    for (const task of tasks) if (task.googleId) byGoogle.set(task.googleId, task);

    for (const event of payload.items) {
      if (tombstones.has(event.id)) continue;
      const remote = toTask(event);
      if (!remote) continue;
      seen.add(event.id);

      let local = byGoogle.get(event.id);
      if (!local) local = tasks.find((t) => t.id === remote.id);

      if (!local) {
        tasks.push(remote);
        continue;
      }

      local.googleId = event.id;
      const localIsNewer = local.dirty && (local.updatedAt || 0) > remote.updatedAt;
      if (localIsNewer) continue;

      local.title = remote.title;
      local.date = remote.date;
      local.time = remote.time;
      local.priority = remote.priority;
      local.done = remote.done;
      local.updatedAt = remote.updatedAt;
      local.etag = remote.etag;
      local.dirty = false;
    }

    if (detectDeletes) {
      for (let i = tasks.length - 1; i >= 0; i--) {
        const task = tasks[i];
        if (!task.googleId || seen.has(task.googleId) || tombstones.has(task.googleId)) continue;
        if (task.dirty) {
          task.googleId = '';
          delete task.etag;
        } else {
          tasks.splice(i, 1);
        }
      }
    }
  }

  async function pushTask(task) {
    const cal = encodeURIComponent(st.calendarId);
    const body = toEvent(task);
    let result;

    if (task.googleId) {
      result = await api(`/calendars/${cal}/events/${encodeURIComponent(task.googleId)}`, {
        method: 'PATCH',
        body
      });
    } else {
      result = await api(`/calendars/${cal}/events`, { method: 'POST', body });
    }

    if (result && result.id) {
      task.googleId = result.id;
      task.etag = result.etag || '';
      task.updatedAt = result.updated ? (Date.parse(result.updated) || Date.now()) : Date.now();
      task.dirty = false;
    }
  }

  async function pushLocal() {
    const pending = state.tasks.filter((t) => t.dirty || !t.googleId);
    for (const task of pending) {
      try {
        await pushTask(task);
      } catch (err) {
        if (err.status === 404 && task.googleId) {
          task.googleId = '';
          delete task.etag;
          await pushTask(task);
        } else {
          throw err;
        }
      }
    }
  }

  async function flushTombstones() {
    const cal = encodeURIComponent(st.calendarId);
    for (const id of [...tombstones]) {
      try {
        await api(`/calendars/${cal}/events/${encodeURIComponent(id)}`, { method: 'DELETE' });
      } catch (err) {
        if (err.status !== 404 && err.status !== 410) throw err;
      }
    }
    saveTrash();
  }

  /* ─────────────── Sync ─────────────── */
  function setStatus(status) {
    st.status = status;
    updateBadge();
    renderModal();
  }

  function handleError(err, silent) {
    console.warn('[AURUM · Google]', err);
    const message = (err && err.message) || 'Неизвестная ошибка синхронизации';
    if (err && err.status === 401) {
      clearToken();
      st.status = 'auth';
      st.error = 'Сессия Google истекла — войдите снова.';
    } else {
      st.status = 'error';
      st.error = message;
    }
    updateBadge();
    renderModal();
    if (!silent) toast(st.error);
  }

  async function syncNow(options = {}) {
    const silent = Boolean(options.silent);
    st.silent = silent;

    if (st.busy) return;
    if (!st.token) {
      setStatus('auth');
      return;
    }

    st.busy = true;
    st.error = '';
    setStatus('syncing');

    try {
      await ensureCalendar();
      await flushTombstones();

      const payload = await fetchEvents();
      applyRemote(payload);

      // Снимаем надгробия только когда события точно больше нет в выдаче.
      if (tombstones.size) {
        const alive = new Set(payload.items.map((e) => e.id));
        let changed = false;
        for (const id of [...tombstones]) {
          if (!alive.has(id)) {
            tombstones.delete(id);
            changed = true;
          }
        }
        if (changed) saveTrash();
      }

      // Демонстрационные задачи не переносим в Google и убираем после первой синхронизации.
      if (state.tasks.some((t) => t.demo)) {
        state.tasks = state.tasks.filter((t) => !t.demo);
      }

      await pushLocal();

      st.lastSync = Date.now();
      write(KEYS.last, String(st.lastSync));
      st.busy = false;
      save();
      render();
      setStatus('ok');
      if (!silent) toast('Синхронизировано с Google');
    } catch (err) {
      st.busy = false;
      save();
      handleError(err, silent);
    }
  }

  function schedule(ms) {
    if (!st.token) return;
    clearTimeout(st.debounce);
    st.debounce = window.setTimeout(() => syncNow({ silent: true }), ms);
  }

  function onLocalChange() {
    if (st.busy) {
      clearTimeout(st.debounce);
      st.debounce = window.setTimeout(() => syncNow({ silent: true }), 2500);
      return;
    }
    schedule(1800);
  }

  function onLocalDelete(task) {
    if (task && task.googleId) {
      tombstones.add(task.googleId);
      saveTrash();
    }
    schedule(1200);
  }

  function onLocalRestore(task) {
    if (task && task.googleId) {
      tombstones.delete(task.googleId);
      saveTrash();
    }
    schedule(1200);
  }

  /* ─────────────── UI ─────────────── */
  function updateBadge() {
    if (!els.state || !els.dot) return;
    const labels = {
      off: 'не настроено',
      auth: 'войти',
      syncing: 'синхронизация',
      ok: 'подключено',
      error: 'ошибка'
    };
    els.state.textContent = labels[st.status] || 'не настроено';
    els.dot.dataset.state = st.status;
    els.btn.dataset.state = st.status;
    els.btn.title = st.status === 'ok'
      ? `Google Календарь · ${lastSyncText()}`
      : 'Google Календарь: ' + (labels[st.status] || '');
  }

  function statusCard() {
    const map = {
      off: ['Не подключено', 'Задачи пока хранятся только в этом браузере.'],
      auth: ['Нужен вход', 'Client ID сохранён — осталось разрешить доступ к Google.'],
      syncing: ['Синхронизация…', 'Обмениваемся задачами с Google Календарём.'],
      ok: ['Подключено', 'Последняя синхронизация: ' + lastSyncText()],
      error: ['Ошибка', st.error || 'Не удалось синхронизироваться.']
    };
    const info = map[st.status] || map.off;
    return `<div class="sync-status" data-state="${st.status}">
      <span class="sync-dot" data-state="${st.status}" aria-hidden="true"></span>
      <div class="sync-status-text">
        <b>${escapeHtml(info[0])}</b>
        <small>${escapeHtml(info[1])}</small>
      </div>
    </div>`;
  }

  function clientForm() {
    return `<form class="sync-form" data-sync-form novalidate>
      <label class="sync-field">
        <span>OAuth Client ID</span>
        <input id="clientIdInput" type="text" value="${escapeHtml(st.clientId)}" placeholder="…apps.googleusercontent.com" autocomplete="off" spellcheck="false">
      </label>
      ${st.formError ? `<p class="sync-form-error">${escapeHtml(st.formError)}</p>` : ''}
      <p class="sync-hint">Это публичный идентификатор из Google Cloud Console, не секрет.</p>
      <div class="sync-actions">
        <button class="btn-gold" type="submit">Сохранить Client ID</button>
        ${st.clientId ? '<button class="btn-outline" type="button" data-act="cancel-edit">Отмена</button>' : ''}
      </div>
    </form>`;
  }

  function actionsForStatus() {
    if (st.status === 'auth') {
      return `<div class="sync-actions">
        <button class="btn-gold" type="button" data-act="connect">Войти через Google</button>
        <button class="btn-outline" type="button" data-act="edit-client">Изменить Client ID</button>
      </div>`;
    }
    if (st.status === 'syncing') {
      return `<div class="sync-actions"><button class="btn-gold" type="button" disabled>Синхронизация…</button></div>`;
    }
    if (st.status === 'ok') {
      return `<div class="sync-actions">
        <button class="btn-gold" type="button" data-act="sync">Синхронизировать</button>
        <button class="btn-outline" type="button" data-act="disconnect">Отключить</button>
      </div>
      <div class="sync-links"><button class="sync-link" type="button" data-act="edit-client">Изменить Client ID</button></div>`;
    }
    if (st.status === 'error') {
      const primary = st.token
        ? '<button class="btn-gold" type="button" data-act="sync">Повторить</button>'
        : '<button class="btn-gold" type="button" data-act="connect">Войти через Google</button>';
      const reauth = st.token
        ? '<button class="btn-outline" type="button" data-act="connect">Войти заново</button>'
        : '';
      return `<div class="sync-actions">${primary}${reauth}</div>
      <div class="sync-links"><button class="sync-link" type="button" data-act="edit-client">Изменить Client ID</button></div>`;
    }
    return '';
  }

  function setupDetails() {
    const origin = location.protocol === 'file:' ? '' : location.origin;
    return `<details class="sync-details">
      <summary>Как получить Client ID</summary>
      <ol>
        <li>Откройте <b>console.cloud.google.com</b> и создайте проект.</li>
        <li>APIs &amp; Services → Library → <b>Google Calendar API</b> → Enable.</li>
        <li>OAuth consent screen → External → Testing → добавьте свой аккаунт в Test users.</li>
        <li>Credentials → Create credentials → OAuth client ID → Web application.</li>
        <li>В Authorized JavaScript origins добавьте адрес приложения${origin ? `: <code>${escapeHtml(origin)}</code>` : ''}. Для локальной проверки подойдёт <code>http://localhost:8000</code>.</li>
        <li>Скопируйте Client ID сюда и войдите в Google.</li>
      </ol>
    </details>`;
  }

  function notes() {
    return `<div class="sync-notes">
      <p><b>Напоминания.</b> За ${CONFIG.reminderMinutes} минут до задачи; для задач без времени — в 09:00. Их присылает Google Календарь.</p>
      <p><b>Доступ.</b> Приложение работает с отдельным календарём «${escapeHtml(CONFIG.calendarName)}» и не изменяет остальные календари. Google при авторизации запрашивает доступ к календарям — это ограничение его API.</p>
      <p><b>Приватность.</b> Токен доступа хранится только в текущей вкладке и исчезает при её закрытии.</p>
      <p><a class="sync-doc" href="GOOGLE-SETUP.md" target="_blank" rel="noopener">Подробная инструкция по настройке →</a></p>
    </div>`;
  }

  function renderModal() {
    if (!st.modalOpen || !els.body) return;
    const isFile = location.protocol === 'file:';
    const scroll = els.body.scrollTop;
    let html = '';

    if (isFile) {
      html += `<div class="sync-warn">
        <b>Приложение открыто из файла</b>
        <p>Google-вход работает только по адресу <b>http(s)</b>. Разместите папку на GitHub Pages или Netlify — либо запустите локальный сервер. Для телефона нужен публичный HTTPS-адрес.</p>
      </div>`;
    }

    html += statusCard();

    if (st.editClient || !st.clientId) {
      html += clientForm();
    } else {
      html += actionsForStatus();
    }

    html += setupDetails();
    html += notes();

    els.body.innerHTML = html;
    els.body.scrollTop = scroll;
  }

  function openModal() {
    if (!els.modal) return;
    st.modalOpen = true;
    st.lastFocus = document.activeElement;
    st.formError = '';
    els.modal.hidden = false;
    document.body.classList.add('modal-open');
    renderModal();
    const close = $('[data-sync-close]', els.modal);
    if (close) close.focus();
    if (st.clientId) loadGis().catch(() => { /* пользователь увидит ошибку при входе */ });
  }

  function closeModal() {
    if (!els.modal) return;
    st.modalOpen = false;
    els.modal.hidden = true;
    document.body.classList.remove('modal-open');
    if (st.lastFocus && st.lastFocus.focus) st.lastFocus.focus();
  }

  async function connect() {
    if (!st.clientId) {
      st.editClient = true;
      renderModal();
      return;
    }
    if (location.protocol === 'file:') {
      st.status = 'error';
      st.error = 'Google-вход не работает из файла. Откройте приложение по http(s).';
      updateBadge();
      renderModal();
      return;
    }

    st.error = '';
    setStatus('syncing');

    try {
      await requestToken();
      await ensureCalendar();
      await syncNow({ silent: true });
      toast('Google Календарь подключён');
    } catch (err) {
      handleError(err, false);
    }
  }

  function disconnect() {
    clearToken();
    st.error = '';
    setStatus('auth');
    toast('Google отключён — задачи остались на месте');
  }

  function submitClientId(event) {
    event.preventDefault();
    const input = els.body.querySelector('#clientIdInput');
    const value = input ? input.value.trim() : '';
    if (!value) {
      st.formError = 'Вставьте Client ID из Google Cloud Console.';
      renderModal();
      return;
    }
    if (!/\.apps\.googleusercontent\.com$/i.test(value)) {
      st.formError = 'Похоже, это не Client ID: он оканчивается на .apps.googleusercontent.com';
      renderModal();
      return;
    }
    st.clientId = value;
    st.formError = '';
    st.editClient = false;
    write(KEYS.client, value);
    st.status = st.token ? 'ok' : 'auth';
    updateBadge();
    renderModal();
    toast('Client ID сохранён');
  }

  function bindUI() {
    els.btn.addEventListener('click', openModal);

    els.modal.addEventListener('click', (e) => {
      if (e.target.closest('[data-sync-close]')) {
        closeModal();
        return;
      }
      const action = e.target.closest('[data-act]');
      if (!action) return;
      const act = action.dataset.act;
      if (act === 'connect') connect();
      if (act === 'sync') syncNow();
      if (act === 'disconnect') disconnect();
      if (act === 'edit-client') { st.editClient = true; st.formError = ''; renderModal(); }
      if (act === 'cancel-edit') { st.editClient = false; st.formError = ''; renderModal(); }
    });

    els.modal.addEventListener('submit', (e) => {
      if (e.target.matches('[data-sync-form]')) submitClientId(e);
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && st.modalOpen) {
        e.stopPropagation();
        closeModal();
      }
    }, true);

    window.addEventListener('focus', () => {
      if (st.token && Date.now() - st.lastSync > 60000) syncNow({ silent: true });
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && st.token && Date.now() - st.lastSync > 60000) {
        syncNow({ silent: true });
      }
    });
  }

  function startPolling() {
    clearInterval(st.timer);
    st.timer = window.setInterval(() => {
      if (!st.token || st.busy) return;
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - st.lastSync < 60000) return;
      syncNow({ silent: true });
    }, 90000);
  }

  function init() {
    els = {
      btn: document.getElementById('googleBtn'),
      dot: document.getElementById('syncDot'),
      state: document.getElementById('syncState'),
      modal: document.getElementById('syncModal'),
      body: document.getElementById('syncBody')
    };
    if (!els.btn || !els.modal) return;

    loadTrash();

    st.clientId = read(KEYS.client, '') || CONFIG.googleClientId || '';
    st.calendarId = read(KEYS.calendar, '');
    st.lastSync = Number(read(KEYS.last, '0')) || 0;

    bindUI();

    const hasToken = restoreToken();
    if (st.clientId && hasToken) {
      st.status = 'ok';
      setTimeout(() => syncNow({ silent: true }), 500);
    } else if (st.clientId) {
      st.status = 'auth';
    } else if (hasToken) {
      clearToken();
      st.status = 'off';
    } else {
      st.status = 'off';
    }

    updateBadge();
    startPolling();
  }

  window.AurumSync = {
    init: init,
    open: openModal,
    syncNow: syncNow,
    onLocalChange: onLocalChange,
    onLocalDelete: onLocalDelete,
    onLocalRestore: onLocalRestore
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
