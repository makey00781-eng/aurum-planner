'use strict';

/* ══════════════════════════════════════════════════════════
   AURUM — премиальный планировщик
   ══════════════════════════════════════════════════════════ */

const STORE_KEY = 'aurum.planner.v1';

const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const WEEKDAYS = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const WEEKDAYS_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

const PRIO = {
  high: { label: 'Важно' },
  medium: { label: 'Обычно' },
  low: { label: 'Идея' }
};

const CHECK_SVG = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m5.5 12.5 4.2 4.2L18.5 8" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const TRASH_SVG = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4.5 7h15M9.5 7V4.8h5V7M6.8 7l.8 12.2h8.8L17.2 7M10.3 10.5v5.5M13.7 10.5v5.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const MOON_SVG = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20 14.2A8.5 8.5 0 0 1 9.8 4a8.5 8.5 0 1 0 10.2 10.2Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';
const SUN_SVG = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="4.1" stroke="currentColor" stroke-width="1.4"/><path d="M12 2.6v2.1M12 19.3v2.1M2.6 12h2.1M19.3 12h2.1M5.4 5.4l1.5 1.5M17.1 17.1l1.5 1.5M18.6 5.4l-1.5 1.5M6.9 17.1l-1.5 1.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';

/* ─────────────── Helpers ─────────────── */
const $ = (sel, root = document) => root.querySelector(sel);

const pad2 = (n) => String(n).padStart(2, '0');
const key = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const fromKey = (s) => {
  const [y, m, d] = String(s).split('-').map(Number);
  return new Date(y, m - 1, d);
};
const todayKey = () => key(new Date());
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7));

const dayDiff = (a, b) => Math.round((fromKey(a) - fromKey(b)) / 86400000);

function isoWeek(date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dayNum + 3);
  const firstThu = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const fd = (firstThu.getUTCDay() + 6) % 7;
  firstThu.setUTCDate(firstThu.getUTCDate() - fd + 3);
  return 1 + Math.round((d - firstThu) / (7 * 86400000));
}

/* ─────────────── State ─────────────── */
let state;
let cursor = new Date();
let selected = todayKey();
let view = 'month';
let query = '';

function loadState() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.tasks)) return null;
    data.tasks = data.tasks.filter((t) => t && typeof t.title === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.date));
    return data;
  } catch (err) {
    return null;
  }
}

function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ version: 1, theme: state.theme, tasks: state.tasks }));
  } catch (err) {
    /* приватный режим — просто работаем без сохранения */
  }
}

function seedState() {
  const now = new Date();
  const at = (offset) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    return key(d);
  };
  const mk = (offset, time, title, priority, done = false) => ({
    id: uid(), title, date: at(offset), time, priority: priority, done, demo: true
  });

  return {
    theme: 'dark',
    tasks: [
      mk(0, '07:30', 'Утренняя тренировка', 'high', true),
      mk(0, '11:00', 'Созвон с командой', 'high'),
      mk(0, '15:00', 'Ревью макета лендинга', 'medium'),
      mk(0, '19:30', 'Ужин в La Reserve', 'low'),
      mk(1, '10:00', 'Стратегическая сессия', 'high'),
      mk(1, '18:00', 'Забрать часы из сервиса', 'medium'),
      mk(2, '09:00', 'Оплатить счета', 'medium'),
      mk(4, '12:30', 'Ланч с инвестором', 'high'),
      mk(4, '', 'Забронировать билеты в Вену', 'low'),
      mk(-1, '16:00', 'Квартальный отчёт', 'high', true),
      mk(-3, '', 'Продлить страховку', 'low', true),
      mk(-3, '11:00', 'Встреча с юристом', 'medium', true),
      mk(-6, '19:00', 'Дегустация в винотеке', 'low', true),
      mk(6, '10:00', 'Планёрка по бюджету', 'medium')
    ]
  };
}

/* ─────────────── DOM ─────────────── */
const app = $('#app');
const calendar = $('#calendar');
const weekdays = $('#weekdays');
const agendaList = $('#agendaList');
const monthView = $('#monthView');
const agendaView = $('#agendaView');
const panel = $('#panel');
const backdrop = $('#backdrop');
const taskList = $('#taskList');
const taskForm = $('#taskForm');
const taskTitle = $('#taskTitle');
const taskTime = $('#taskTime');
const taskPriority = $('#taskPriority');
const searchInput = $('#search');
const toastEl = $('#toast');
const themeToggle = $('#themeToggle');

const headEyebrow = $('#headEyebrow');
const headTitle = $('#headTitle');
const panelDay = $('#panelDay');
const panelMon = $('#panelMon');
const panelWeekday = $('#panelWeekday');
const panelFull = $('#panelFull');
const panelProgressLabel = $('#panelProgressLabel');
const panelProgressPct = $('#panelProgressPct');
const panelBar = $('#panelBar');

const tcWeek = $('#tcWeek');
const tcDay = $('#tcDay');
const tcMonth = $('#tcMonth');
const tcNote = $('#tcNote');
const ringValue = $('#ringValue');
const ringLabel = $('#ringLabel');
const scMonth = $('#scMonth');
const scPct = $('#scPct');
const scBar = $('#scBar');
const scTotal = $('#scTotal');
const scDone = $('#scDone');
const scLeft = $('#scLeft');
const ttIcon = $('#ttIcon');
const ttLabel = $('#ttLabel');

/* ─────────────── Utils ─────────────── */
const monthKey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;

function monthTasks(d) {
  const p = monthKey(d);
  return state.tasks.filter((t) => t.date.startsWith(p));
}

function sortTasks(list) {
  return list.slice().sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    const at = a.time || '00:00';
    const bt = b.time || '00:00';
    if (at !== bt) return at < bt ? -1 : 1;
    return a.title.localeCompare(b.title, 'ru');
  });
}

const matches = (t) => !query || t.title.toLowerCase().includes(query);

function setRing(el, pct) {
  const r = 31;
  const c = 2 * Math.PI * r;
  const safe = Math.max(0, Math.min(100, pct));
  el.style.strokeDasharray = String(c);
  el.style.strokeDashoffset = String(c * (1 - safe / 100));
}

function relLabel(k) {
  const d = fromKey(k);
  const diff = dayDiff(k, todayKey());
  if (diff === 0) return `Сегодня · ${WEEKDAYS[d.getDay()]}`;
  if (diff === 1) return `Завтра · ${WEEKDAYS[d.getDay()]}`;
  if (diff === -1) return `Вчера · ${WEEKDAYS[d.getDay()]}`;
  return cap(WEEKDAYS[d.getDay()]);
}

function relDay(k) {
  const diff = dayDiff(k, todayKey());
  if (diff === 0) return 'Сегодня';
  if (diff === 1) return 'Завтра';
  if (diff === -1) return 'Вчера';
  return cap(WEEKDAYS[fromKey(k).getDay()]);
}

function shortDate(k) {
  const d = fromKey(k);
  return `${d.getDate()} ${MONTHS_GEN[d.getMonth()]}`;
}

/* ─────────────── Toast ─────────────── */
let toastTimer = 0;

function toast(message, action) {
  clearTimeout(toastTimer);
  toastEl.innerHTML = `<span>${esc(message)}</span>`;
  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      action.onClick();
      toastEl.classList.remove('show');
    });
    toastEl.appendChild(btn);
  }
  toastEl.classList.add('show');
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), action ? 5200 : 2400);
}

/* ─────────────── Theme ─────────────── */
function applyTheme() {
  const dark = state.theme !== 'light';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  ttIcon.innerHTML = dark ? MOON_SVG : SUN_SVG;
  ttLabel.textContent = dark ? 'Тёмная тема' : 'Светлая тема';
  themeToggle.setAttribute('aria-label', dark ? 'Включить светлую тему' : 'Включить тёмную тему');
}

/* ─────────────── Render ─────────────── */
function render() {
  renderHeader();
  renderCalendar();
  renderAgenda();
  renderPanel();
  renderSidebar();
  renderNav();
}

function renderNav() {
  app.dataset.view = view;
  const isMonth = view === 'month';
  monthView.hidden = !isMonth;
  agendaView.hidden = isMonth;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.view === view);
    btn.setAttribute('aria-current', btn.dataset.view === view ? 'page' : 'false');
  });
}

function renderHeader() {
  if (view === 'month') {
    headEyebrow.textContent = `Календарь · ${cursor.getFullYear()}`;
    headTitle.textContent = MONTHS[cursor.getMonth()];
  } else {
    headEyebrow.textContent = 'Ближайшие 30 дней';
    headTitle.textContent = 'Повестка';
  }
}

function renderCalendar() {
  const monthPrefix = monthKey(cursor);
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const offset = (first.getDay() + 6) % 7;
  const start = new Date(first.getFullYear(), first.getMonth(), first.getDate() - offset);
  const today = todayKey();
  const byDate = new Map();

  for (const t of state.tasks) {
    if (!byDate.has(t.date)) byDate.set(t.date, []);
    byDate.get(t.date).push(t);
  }

  const cells = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const k = key(d);
    const all = byDate.get(k) || [];
    const list = sortTasks(all.filter(matches));
    const total = all.length;
    const done = all.filter((t) => t.done).length;
    const cls = ['day'];
    if (monthKey(d) !== monthPrefix) cls.push('is-other');
    if (k === today) cls.push('is-today');
    if (k === selected) cls.push('is-selected');
    if (query && list.length) cls.push('is-match');

    const miniHtml = list.slice(0, 2).map((t) =>
      `<span class="mini${t.done ? ' is-done' : ''}"><i class="p-dot" data-p="${t.priority}"></i><span class="t">${esc(t.title)}</span></span>`
    ).join('') + (list.length > 2 ? `<span class="mini-more">+${list.length - 2}</span>` : '');

    const dotsHtml = list.slice(0, 4).map((t) =>
      `<span class="dot${t.done ? ' is-done' : ''}" data-p="${t.priority}"></span>`
    ).join('');

    const label = `${d.getDate()} ${MONTHS_GEN[d.getMonth()]}${total ? `, задач: ${total}` : ', задач нет'}`;

    cells.push(`<button type="button" class="${cls.join(' ')}" data-date="${k}" aria-label="${label}"${k === selected ? ' aria-current="date"' : ''}>
      <span class="day-head">
        <span class="day-num">${d.getDate()}</span>
        ${total > 0 && done === total ? '<span class="day-check" aria-hidden="true">✓</span>' : ''}
      </span>
      <span class="day-tasks">${miniHtml}</span>
      <span class="day-dots">${dotsHtml}</span>
    </button>`);
  }

  calendar.innerHTML = cells.join('');
  calendar.classList.toggle('is-filtering', Boolean(query));
}

function taskItem(t) {
  const meta = [];
  if (t.time) meta.push(`<span class="meta-time">${esc(t.time)}</span>`);
  meta.push(`<span class="pill" data-p="${t.priority}">${PRIO[t.priority] ? PRIO[t.priority].label : 'Обычно'}</span>`);

  return `<li class="task${t.done ? ' done' : ''}" data-id="${t.id}" data-priority="${t.priority}">
    <button type="button" class="task-check" data-action="toggle" aria-pressed="${t.done}" aria-label="${t.done ? 'Снять отметку' : 'Отметить выполненной'}" title="${t.done ? 'Снять отметку' : 'Выполнено'}">${CHECK_SVG}</button>
    <div class="task-body">
      <p class="task-title" title="Двойной клик — изменить">${esc(t.title)}</p>
      <div class="task-meta">${meta.join('')}</div>
    </div>
    <button type="button" class="task-del" data-action="delete" aria-label="Удалить задачу" title="Удалить">${TRASH_SVG}</button>
  </li>`;
}

function renderPanel() {
  const d = fromKey(selected);
  const list = sortTasks(state.tasks.filter((t) => t.date === selected));
  const total = list.length;
  const done = list.filter((t) => t.done).length;
  const pct = total ? Math.round((done / total) * 100) : 0;

  panelDay.textContent = d.getDate();
  panelMon.textContent = MONTHS_SHORT[d.getMonth()];
  panelWeekday.textContent = relLabel(selected);
  panelFull.textContent = `${d.getDate()} ${MONTHS_GEN[d.getMonth()]} ${d.getFullYear()}`;

  if (!total) {
    panelProgressLabel.textContent = 'Задач пока нет';
  } else if (done === total) {
    panelProgressLabel.textContent = `Все задачи выполнены — ${total}`;
  } else {
    panelProgressLabel.textContent = `Выполнено ${done} из ${total}`;
  }
  panelProgressPct.textContent = `${pct}%`;
  panelBar.style.width = `${pct}%`;

  taskList.innerHTML = total
    ? list.map(taskItem).join('')
    : `<li class="empty"><span class="orn" aria-hidden="true">✦</span><p>День свободен</p><small>Внесите первое дело — и день обретёт форму.</small></li>`;
}

function renderAgenda() {
  const start = fromKey(todayKey());
  const groups = [];

  for (let i = 0; i < 30; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const k = key(d);
    const list = sortTasks(state.tasks.filter((t) => t.date === k && matches(t)));
    if (list.length) groups.push({ k, d, list });
  }

  if (!groups.length) {
    agendaList.innerHTML = `<div class="agenda-empty">
      <span class="orn" aria-hidden="true">✦ ✦ ✦</span>
      <p>${query ? 'Ничего не найдено' : 'Повестка пуста'}</p>
      <small>${query ? 'Попробуйте другой запрос.' : 'Добавьте задачи — они появятся здесь по дням.'}</small>
    </div>`;
    return;
  }

  agendaList.innerHTML = groups.map(({ k, d, list }) => {
    const done = list.filter((t) => t.done).length;
    return `<section class="agenda-day">
      <header class="agenda-head">
        <h3 class="agenda-date">${relDay(k)}</h3>
        <span class="agenda-sub">${d.getDate()} ${MONTHS_GEN[d.getMonth()]} · ${done}/${list.length}</span>
      </header>
      <ul class="agenda-tasks">${list.map(taskItem).join('')}</ul>
    </section>`;
  }).join('');
}

function renderSidebar() {
  const today = new Date();
  const todayTasks = state.tasks.filter((t) => t.date === todayKey());
  const doneToday = todayTasks.filter((t) => t.done).length;
  const pct = todayTasks.length ? Math.round((doneToday / todayTasks.length) * 100) : 0;

  tcDay.textContent = today.getDate();
  tcMonth.textContent = MONTHS_GEN[today.getMonth()];
  tcWeek.textContent = `${cap(WEEKDAYS[today.getDay()])} · ${isoWeek(today)} нед.`;
  setRing(ringValue, pct);
  ringLabel.textContent = `${pct}%`;
  tcNote.textContent = todayTasks.length
    ? `${doneToday} из ${todayTasks.length} задач выполнено`
    : 'На сегодня задач нет';

  const list = monthTasks(cursor);
  const done = list.filter((t) => t.done).length;
  const left = list.length - done;
  const mPct = list.length ? Math.round((done / list.length) * 100) : 0;

  scMonth.textContent = MONTHS[cursor.getMonth()];
  scPct.textContent = `${mPct}%`;
  scBar.style.width = `${mPct}%`;
  scTotal.textContent = String(list.length);
  scDone.textContent = String(done);
  scLeft.textContent = String(left);
}

/* ─────────────── Actions ─────────────── */
function touchTask(task) {
  if (!task) return;
  task.updatedAt = Date.now();
  task.dirty = true;
  if (task.demo) delete task.demo;
}

function notifySync() {
  if (window.AurumSync) window.AurumSync.onLocalChange();
}

function setView(next) {
  if (next !== 'month' && next !== 'agenda') return;
  view = next;
  if (view === 'agenda') closePanel();
  render();
}

function shiftMonth(delta) {
  if (view !== 'month') {
    view = 'month';
  }
  const cur = cursor;
  const target = new Date(cur.getFullYear(), cur.getMonth() + delta, 1);
  cursor = target;

  const sel = fromKey(selected);
  if (monthKey(sel) !== monthKey(target)) {
    const maxDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    selected = key(new Date(target.getFullYear(), target.getMonth(), Math.min(sel.getDate(), maxDay)));
  }
  render();
}

function goToday() {
  const now = new Date();
  cursor = new Date(now.getFullYear(), now.getMonth(), 1);
  selected = todayKey();
  view = 'month';
  render();
}

function selectDate(k) {
  selected = k;
  const d = fromKey(k);
  if (monthKey(d) !== monthKey(cursor)) {
    cursor = new Date(d.getFullYear(), d.getMonth(), 1);
  }
  render();
  if (window.matchMedia('(max-width: 1120px)').matches) openPanel();
}

function openPanel() {
  panel.classList.add('open');
  backdrop.classList.add('is-visible');
}

function closePanel() {
  panel.classList.remove('open');
  backdrop.classList.remove('is-visible');
}

function focusForm() {
  if (window.matchMedia('(max-width: 1120px)').matches) openPanel();
  taskForm.scrollIntoView({ block: 'nearest' });
  taskTitle.focus();
}

function toggleTask(id) {
  const task = state.tasks.find((t) => t.id === id);
  if (!task) return;
  task.done = !task.done;
  touchTask(task);
  save();
  render();
  notifySync();
  if (task.done) {
    const dayTasks = state.tasks.filter((t) => t.date === task.date);
    if (dayTasks.length > 1 && dayTasks.every((t) => t.done)) {
      toast(`${shortDate(task.date)}: все задачи выполнены ✦`);
    }
  }
}

function deleteTask(id) {
  const idx = state.tasks.findIndex((t) => t.id === id);
  if (idx < 0) return;
  const removed = state.tasks.splice(idx, 1)[0];
  if (window.AurumSync) window.AurumSync.onLocalDelete(removed);
  save();
  render();
  toast('Задача удалена', {
    label: 'Отменить',
    onClick: () => {
      state.tasks.splice(Math.min(idx, state.tasks.length), 0, removed);
      touchTask(removed);
      if (window.AurumSync) window.AurumSync.onLocalRestore(removed);
      save();
      render();
    }
  });
}

function beginEdit(id, el) {
  const task = state.tasks.find((t) => t.id === id);
  if (!task) return;

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'inline-edit';
  input.maxLength = 120;
  input.value = task.title;
  el.replaceWith(input);
  input.focus();
  input.select();

  let finished = false;
  const commit = () => {
    if (finished) return;
    finished = true;
    const value = input.value.trim();
    if (value && value !== task.title) {
      task.title = value;
      touchTask(task);
      save();
      render();
      notifySync();
    } else {
      render();
    }
  };
  const cancel = () => {
    if (finished) return;
    finished = true;
    render();
  };

  input.addEventListener('blur', commit);
  input.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Enter') {
      ev.preventDefault();
      input.blur();
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      cancel();
    }
  });
}

/* ─────────────── Wiring ─────────────── */
function init() {
  state = loadState() || seedState();
  if (!state.theme) state.theme = 'dark';
  applyTheme();

  const now = new Date();
  cursor = new Date(now.getFullYear(), now.getMonth(), 1);
  selected = todayKey();

  weekdays.innerHTML = WEEKDAYS_SHORT.map((w) => `<span>${w}</span>`).join('');

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.view));
  });

  calendar.addEventListener('click', (e) => {
    const cell = e.target.closest('.day');
    if (cell) selectDate(cell.dataset.date);
  });

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const li = btn.closest('.task');
    if (!li) return;
    if (btn.dataset.action === 'toggle') toggleTask(li.dataset.id);
    if (btn.dataset.action === 'delete') deleteTask(li.dataset.id);
  });

  const onEdit = (e) => {
    const title = e.target.closest('.task-title');
    if (!title) return;
    const li = title.closest('.task');
    if (li) beginEdit(li.dataset.id, title);
  };
  taskList.addEventListener('dblclick', onEdit);
  agendaList.addEventListener('dblclick', onEdit);

  $('#prevBtn').addEventListener('click', () => shiftMonth(-1));
  $('#nextBtn').addEventListener('click', () => shiftMonth(1));
  $('#todayBtn').addEventListener('click', goToday);
  $('#newTaskBtn').addEventListener('click', focusForm);
  $('#panelClose').addEventListener('click', closePanel);
  backdrop.addEventListener('click', closePanel);

  taskForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = taskTitle.value.trim();
    if (!title) {
      taskTitle.focus();
      return;
    }
    const task = {
      id: uid(),
      title,
      date: selected,
      time: taskTime.value || '',
      priority: taskPriority.value,
      done: false,
      updatedAt: Date.now(),
      dirty: true
    };
    state.tasks.push(task);
    save();
    render();
    taskTitle.value = '';
    taskTime.value = '';
    taskTitle.focus();
    notifySync();
    toast(`Добавлено на ${shortDate(selected)}`);
  });

  searchInput.addEventListener('input', (e) => {
    query = e.target.value.trim().toLowerCase();
    renderCalendar();
    renderAgenda();
  });

  themeToggle.addEventListener('click', () => {
    state.theme = state.theme === 'light' ? 'dark' : 'light';
    applyTheme();
    save();
    toast(state.theme === 'light' ? 'Светлая тема' : 'Тёмная тема');
  });

  document.addEventListener('keydown', (e) => {
    const el = document.activeElement;
    const typing = el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA');

    if (e.key === 'Escape') {
      if (el === searchInput && searchInput.value) {
        searchInput.value = '';
        query = '';
        renderCalendar();
        renderAgenda();
      }
      if (typing) el.blur();
      closePanel();
      return;
    }
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;

    switch (e.key) {
      case 'ArrowLeft':
        shiftMonth(-1);
        break;
      case 'ArrowRight':
        shiftMonth(1);
        break;
      case 't':
      case 'T':
      case 'е':
      case 'Е':
        goToday();
        break;
      case 'n':
      case 'N':
      case 'т':
      case 'Т':
        e.preventDefault();
        focusForm();
        break;
      case '/':
        e.preventDefault();
        searchInput.focus();
        break;
      default:
        break;
    }
  });

  window.addEventListener('resize', () => {
    if (!window.matchMedia('(max-width: 1120px)').matches) closePanel();
  });

  render();
}

document.addEventListener('DOMContentLoaded', init);
