/* ══════════════════════════════════════════════════════════
   AURUM × Google Календарь через Google Apps Script
   Без Google Cloud и OAuth: приложение общается с веб-приложением
   Apps Script по JSONP. Скрипт работает в вашем аккаунте.
   ══════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  const CONFIG = Object.assign({
    calendarName: 'AURUM',
    reminderMinutes: 15
  }, window.AURUM_CONFIG || {});

  const KEYS = {
    url: 'aurum.apps.url',
    secret: 'aurum.apps.secret',
    calendar: 'aurum.apps.calendarId',
    last: 'aurum.apps.lastSync',
    trash: 'aurum.apps.trash'
  };

  const PRIO_LABEL = { high: 'Важно', medium: 'Обычно', low: 'Идея' };

  const st = {
    url: '',
    secret: '',
    calendarId: '',
    calendar: CONFIG.calendarName,
    lastSync: 0,
    status: 'off',
    error: '',
    formError: '',
    busy: false,
    modalOpen: false,
    editCreds: false,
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

  function lastSyncText() {
    if (!st.lastSync) return 'ещё не синхронизировалось';
    const diff = Date.now() - st.lastSync;
    if (diff < 60000) return 'только что';
    if (diff < 3600000) return `${Math.round(diff / 60000)} мин назад`;
    const d = new Date(st.lastSync);
    return `сегодня, ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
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

  /* ─────────────── JSONP transport ─────────────── */
  function jsonp(action, payload) {
    return new Promise((resolve, reject) => {
      if (!st.url || !st.secret) {
        reject(new Error('Сначала подключите скрипт Google'));
        return;
      }

      const cb = '__aurum_cb_' + Math.random().toString(36).slice(2, 10);
      const params = new URLSearchParams({
        action: action,
        token: st.secret,
        callback: cb,
        _: String(Date.now())
      });
      if (payload !== undefined) params.set('payload', JSON.stringify(payload));

      const script = document.createElement('script');
      let done = false;

      const cleanup = () => {
        clearTimeout(timer);
        try { delete window[cb]; } catch (err) { window[cb] = undefined; }
        if (script.parentNode) script.parentNode.removeChild(script);
      };

      const fail = (message) => {
        if (done) return;
        done = true;
        cleanup();
        reject(new Error(message));
      };

      const timer = window.setTimeout(() => {
        fail('Google не ответил за 25 секунд. Проверьте URL и доступ «Anyone».');
      }, 25000);

      window[cb] = (data) => {
        if (done) return;
        done = true;
        cleanup();
        if (data && data.ok) resolve(data);
        else reject(new Error((data && data.error) || 'Скрипт вернул ошибку'));
      };

      script.async = true;
      script.onerror = () => fail('Не удалось загрузить скрипт. Проверьте URL веб-приложения.');
      const sep = st.url.indexOf('?') === -1 ? '?' : '&';
      script.src = st.url + sep + params.toString();
      document.head.appendChild(script);
    });
  }

  /* ─────────────── Mapping ─────────────── */
  function toEvent(task) {
    const timed = Boolean(task.time);
    const priority = PRIO_LABEL[task.priority] ? task.priority : 'medium';

    const event = {
      id: task.googleId || undefined,
      summary: task.title,
      description: 'AURUM · ' + PRIO_LABEL[priority] + (task.done ? ' · выполнено' : ''),
      extendedProperties: {
        private: {
          aurum: '1',
          aurumId: task.id,
          priority: priority,
          done: task.done ? '1' : '0'
        }
      }
    };

    if (timed) {
      event.start = { dateTime: `${task.date}T${task.time}:00` };
      event.end = { dateTime: addMinutes(task.date, task.time, 30) };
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

  function applyRemote(items) {
    const tasks = state.tasks;
    const detectDeletes = st.lastSync > 0;
    const seen = new Set();
    const byGoogle = new Map();
    for (const task of tasks) if (task.googleId) byGoogle.set(task.googleId, task);

    for (const event of items) {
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
    const result = await jsonp('save', { event: toEvent(task) });
    const event = result.event;
    if (!event || !event.id) throw new Error('Скрипт не вернул событие');

    task.googleId = event.id;
    task.etag = event.etag || '';
    task.updatedAt = event.updated ? (Date.parse(event.updated) || Date.now()) : Date.now();
    task.dirty = false;
  }

  async function pushLocal() {
    const pending = state.tasks.filter((t) => t.dirty || !t.googleId);
    for (const task of pending) {
      await pushTask(task);
    }
  }

  async function flushTombstones() {
    for (const id of [...tombstones]) {
      await jsonp('delete', { id: id });
    }
    saveTrash();
  }

  function pruneTombstones(items) {
    if (!tombstones.size) return;
    const alive = new Set(items.map((e) => e.id));
    let changed = false;
    for (const id of [...tombstones]) {
      if (!alive.has(id)) {
        tombstones.delete(id);
        changed = true;
      }
    }
    if (changed) saveTrash();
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

  /* ─────────────── Sync ─────────────── */
  function setStatus(status) {
    st.status = status;
    updateBadge();
    renderModal();
  }

  function handleError(err, silent) {
    console.warn('[AURUM · Google]', err);
    st.status = 'error';
    st.error = (err && err.message) || 'Неизвестная ошибка синхронизации';
    updateBadge();
    renderModal();
    if (!silent) toast(st.error);
  }

  async function syncNow(options = {}) {
    const silent = Boolean(options.silent);
    if (st.busy) return false;
    if (!st.url || !st.secret) {
      setStatus('off');
      return false;
    }

    st.busy = true;
    st.error = '';
    setStatus('syncing');

    try {
      await flushTombstones();

      const data = await jsonp('list');
      const items = Array.isArray(data.items) ? data.items : [];

      applyRemote(items);
      pruneTombstones(items);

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
      return true;
    } catch (err) {
      st.busy = false;
      save();
      handleError(err, silent);
      return false;
    }
  }

  async function connect(options = {}) {
    if (!st.url || !st.secret) {
      st.editCreds = true;
      setStatus('off');
      return;
    }

    setStatus('syncing');

    try {
      const info = await jsonp('status');
      const calendarId = info.calendarId || '';

      if (st.calendarId && calendarId && st.calendarId !== calendarId) {
        resetGoogleLinks();
      }
      st.calendarId = calendarId;
      if (calendarId) write(KEYS.calendar, calendarId);
      st.calendar = info.calendar || CONFIG.calendarName;

      const ok = await syncNow({ silent: true });
      if (ok && !options.silent) {
        toast('Google подключён — задачи синхронизируются');
      }
    } catch (err) {
      handleError(err, options.silent);
    }
  }

  function schedule(ms) {
    if (!st.url || !st.secret) return;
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
      auth: 'проверить',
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
      off: ['Не подключено', 'Скрипт Google ещё не подключён.'],
      auth: ['Нужно проверить', 'Адрес и секрет сохранены — осталось проверить связь.'],
      syncing: ['Синхронизация…', 'Обмениваемся задачами с Google Календарём.'],
      ok: ['Подключено', 'Последняя синхронизация: ' + lastSyncText() + ' · ' + st.calendar],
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

  function credsForm() {
    return `<form class="sync-form" data-sync-form novalidate>
      <label class="sync-field">
        <span>Адрес веб-приложения</span>
        <input id="scriptUrlInput" type="text" value="${escapeHtml(st.url)}" placeholder="https://script.google.com/macros/s/.../exec" autocomplete="off" spellcheck="false">
      </label>
      <label class="sync-field">
        <span>Секретный код</span>
        <input id="scriptSecretInput" type="text" value="${escapeHtml(st.secret)}" placeholder="секрет из функции setup" autocomplete="off" spellcheck="false">
      </label>
      ${st.formError ? `<p class="sync-form-error">${escapeHtml(st.formError)}</p>` : ''}
      <p class="sync-hint">URL заканчивается на <code>/exec</code>. Секрет показывает функция <code>setup</code>.</p>
      <div class="sync-actions">
        <button class="btn-gold" type="submit">Проверить и подключить</button>
        ${st.url ? '<button class="btn-outline" type="button" data-act="cancel-edit">Отмена</button>' : ''}
      </div>
    </form>`;
  }

  function actionsForStatus() {
    if (st.status === 'auth') {
      return `<div class="sync-actions">
        <button class="btn-gold" type="button" data-act="connect">Проверить и подключить</button>
        <button class="btn-outline" type="button" data-act="edit-creds">Изменить</button>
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
      <div class="sync-links"><button class="sync-link" type="button" data-act="edit-creds">Изменить адрес и секрет</button></div>`;
    }
    if (st.status === 'error') {
      return `<div class="sync-actions">
        <button class="btn-gold" type="button" data-act="connect">Повторить</button>
        <button class="btn-outline" type="button" data-act="edit-creds">Изменить</button>
      </div>`;
    }
    return '';
  }

  function setupDetails() {
    return `<details class="sync-details">
      <summary>Как подключить скрипт Google</summary>
      <ol>
        <li>Откройте <b>script.google.com</b> → <b>New project</b>.</li>
        <li>Удалите стандартный код и вставьте <b>Code.gs</b> из папки приложения.</li>
        <li>Сохраните, выберите функцию <b>setup</b> и нажмите <b>Run</b>; разрешите доступ к Календарю.</li>
        <li>В журнале выполнения скопируйте строку <b>Секрет: …</b>.</li>
        <li><b>Deploy → New deployment → Web app</b>: Execute as <b>Me</b>, Who has access <b>Anyone</b> → <b>Deploy</b>.</li>
        <li>Скопируйте URL, заканчивающийся на <code>/exec</code>, и вставьте сюда вместе с секретом.</li>
      </ol>
      <p class="sync-hint">В Project Settings → Time zone выберите <b>Europe/Minsk</b>.</p>
    </details>`;
  }

  function notes() {
    return `<div class="sync-notes">
      <p><b>Напоминания.</b> За 15 минут для задач со временем; задачи без времени создаются как события на весь день. Напоминания присылает Google Календарь.</p>
      <p><b>Доступ.</b> Скрипт работает в вашем Google-аккаунте и использует отдельный календарь «${escapeHtml(CONFIG.calendarName)}».</p>
      <p><b>Приватность.</b> Адрес и секрет хранятся в этом браузере. Не публикуйте секрет — он даёт доступ к вашему календарю.</p>
    </div>`;
  }

  function renderModal() {
    if (!st.modalOpen || !els.body) return;
    const scroll = els.body.scrollTop;
    let html = statusCard();

    if (st.editCreds || !st.url || !st.secret) {
      html += credsForm();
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
  }

  function closeModal() {
    if (!els.modal) return;
    st.modalOpen = false;
    els.modal.hidden = true;
    document.body.classList.remove('modal-open');
    if (st.lastFocus && st.lastFocus.focus) st.lastFocus.focus();
  }

  function normalizeUrl(value) {
    let url = String(value || '').trim();
    if (!url) return '';
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    return url.replace(/\/+$/, '');
  }

  function isScriptUrl(url) {
    return /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/(exec|dev)$/.test(url) ||
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/.+$/.test(url);
  }

  function submitCreds(event) {
    event.preventDefault();
    const urlInput = els.body.querySelector('#scriptUrlInput');
    const secretInput = els.body.querySelector('#scriptSecretInput');
    const url = normalizeUrl(urlInput ? urlInput.value : '');
    const secret = secretInput ? secretInput.value.trim() : '';

    if (!isScriptUrl(url)) {
      st.formError = 'Нужен URL веб-приложения Apps Script, заканчивающийся на /exec.';
      renderModal();
      return;
    }
    if (secret.length < 8) {
      st.formError = 'Секрет слишком короткий — скопируйте его из функции setup.';
      renderModal();
      return;
    }

    st.url = url;
    st.secret = secret;
    st.formError = '';
    st.editCreds = false;
    write(KEYS.url, url);
    write(KEYS.secret, secret);
    setStatus('auth');
    connect({ silent: false });
  }

  function disconnect() {
    remove(KEYS.url);
    remove(KEYS.secret);
    st.url = '';
    st.secret = '';
    st.editCreds = true;
    st.status = 'off';
    st.error = '';
    updateBadge();
    renderModal();
    toast('Синхронизация отключена — задачи остались на месте');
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
      if (act === 'connect') connect({ silent: false });
      if (act === 'sync') syncNow({ silent: false });
      if (act === 'disconnect') disconnect();
      if (act === 'edit-creds') { st.editCreds = true; st.formError = ''; renderModal(); }
      if (act === 'cancel-edit') { st.editCreds = false; st.formError = ''; renderModal(); }
    });

    els.modal.addEventListener('submit', (e) => {
      if (e.target.matches('[data-sync-form]')) submitCreds(e);
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && st.modalOpen) {
        e.stopPropagation();
        closeModal();
      }
    }, true);

    window.addEventListener('focus', () => {
      if (st.url && st.secret && Date.now() - st.lastSync > 60000) syncNow({ silent: true });
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && st.url && st.secret && Date.now() - st.lastSync > 60000) {
        syncNow({ silent: true });
      }
    });
  }

  function startPolling() {
    clearInterval(st.timer);
    st.timer = window.setInterval(() => {
      if (!st.url || !st.secret || st.busy) return;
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

    st.url = read(KEYS.url, '');
    st.secret = read(KEYS.secret, '');
    st.calendarId = read(KEYS.calendar, '');
    st.lastSync = Number(read(KEYS.last, '0')) || 0;

    bindUI();

    if (st.url && st.secret) {
      st.status = 'auth';
      setTimeout(() => connect({ silent: true }), 400);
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
