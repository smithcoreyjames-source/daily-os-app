// ─── Auth ─────────────────────────────────────────────────────────────────────
async function logout() {
  await fetch('/api/auth/logout', { method: 'POST' });
  window.location.href = '/login';
}

// ─── State ───────────────────────────────────────────────────────────────────
let tasks = [], projects = [], focus = [], workouts = [], briefs = [];
let podcasts = [], podcastCatalog = [], podcastLibrary = [];
let podcastGenerating = false;
let podcastGenerateError = null;
let podcastLibrarySaveState = { savingId: null, error: null };
let podcastJob = null;
let podcastAudioRegeneratingId = null;
let calendarData = null; // null = loading, object with status field = loaded
let weatherData = null;  // null = loading, object = loaded, {error:true} = failed
let newsData = null;     // null = loading, array = loaded
let taskSort = { col: 'score', dir: -1 };
let taskFilters = { search: '', business: '', status: '', deepWork: '' };
let taskSelectionMode = false;
let selectedTaskIds = [];
const FOCUS_SLOT_COUNT = 10;

// drag state
let draggedTaskId = null;
let focusDragSlot = null;
let dragScrollTimer = null;

// ─── Quotes ──────────────────────────────────────────────────────────────────
const QUOTES = [
  { text: "You don't have to be great to start, but you have to start to be great.", attr: "The Slight Edge" },
  { text: "Simple disciplines practiced every day lead inevitably to big success.", attr: "The Slight Edge" },
  { text: "Plant your seeds of success consistently, every single day.", attr: "The Slight Edge" },
  { text: "What's the ONE Thing you can do such that by doing it everything else will be easier or unnecessary?", attr: "The One Thing" },
  { text: "Success is built sequentially. One thing at a time.", attr: "The One Thing" },
  { text: "Extraordinary results are determined by how narrow you can make your focus.", attr: "The One Thing" },
  { text: "Eat a live frog first thing in the morning and nothing worse will happen to you the rest of the day.", attr: "Eat That Frog" },
  { text: "The key to reaching high levels of performance is to develop the lifelong habit of tackling your major task first thing each morning.", attr: "Eat That Frog" },
  { text: "Every minute you spend in planning saves 10 minutes in execution.", attr: "Eat That Frog" },
];

function dailyQuote() {
  const d = new Date();
  const dayOfYear = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 86400000);
  return QUOTES[dayOfYear % QUOTES.length];
}

// ─── Utilities ───────────────────────────────────────────────────────────────
const $ = id => document.getElementById(id);
const app = () => $('app');
const today = () => {
  const d = new Date();
  return d.getFullYear() + '-' +
    String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
};

function scoreTask(t) {
  return (t.urgency * 2) + (t.importance * 2) + t.goalAlignment;
}

// Enhanced score used for priority suggestions (adds due date + status signals)
function suggestScore(t) {
  let score = scoreTask(t);
  if (t.dueDate) {
    const todayStr = today();
    const msPerDay = 1000 * 60 * 60 * 24;
    const daysUntil = Math.ceil(
      (new Date(t.dueDate + 'T00:00:00') - new Date(todayStr + 'T00:00:00')) / msPerDay
    );
    if (daysUntil <= 0)      score += 10;
    else if (daysUntil <= 1) score += 7;
    else if (daysUntil <= 3) score += 4;
    else if (daysUntil <= 7) score += 2;
  }
  if (t.status === 'In Progress') score += 3;
  return score;
}

function suggestPriorities() {
  const eligible = tasks.filter(t => t.status !== 'Done' && t.status !== 'Waiting');
  return eligible
    .map(t => ({ ...t, _s: suggestScore(t) }))
    .sort((a, b) => b._s - a._s)
    .slice(0, FOCUS_SLOT_COUNT);
}

function focusSlotNumbers() {
  return Array.from({ length: FOCUS_SLOT_COUNT }, (_, i) => i + 1);
}

function getFocusSlotTone(n) {
  if (n === 1) return 'frog';
  if (n >= 2 && n <= 4) return 'green';
  return 'yellow';
}

function getFocusSlotLabel(n) {
  if (n === 1) return '🐸 Frog';
  return `#${n}`;
}

function bizClass(b) {
  if (!b) return '';
  const l = b.toLowerCase();
  if (l.includes('mighty') || l.includes('unybrands')) return 'biz-mp';
  if (l.includes('invested') || l.includes('alliance')) return 'biz-ia';
  if (l.includes('untethered')) return 'biz-ut';
  if (l.includes('family') || l.includes('personal')) return 'biz-fam';
  if (l.includes('home')) return 'biz-home';
  if (l.includes('system')) return 'biz-sys';
  return '';
}

function priorityBadge(p) {
  const map = { High: 'badge-red', Medium: 'badge-yellow', Low: 'badge-green' };
  return `<span class="badge ${map[p] || 'badge-gray'}">${p || '-'}</span>`;
}

function statusBadge(s) {
  const map = { Ready: 'badge-green', Done: 'badge-gray', Waiting: 'badge-yellow', 'In Progress': 'badge-blue' };
  return `<span class="badge ${map[s] || 'badge-gray'}">${s || '-'}</span>`;
}

function scoreClass(s) {
  if (s >= 18) return 'score-high';
  if (s >= 13) return 'score-med';
  return 'score-low';
}

function fmtDate(d) {
  if (!d) return '-';
  const [y, m, day] = d.split('-');
  return `${m}/${day}/${y}`;
}

function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}

function fmtCompletedAt(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) +
    ' · ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}

function isOverdue(d) {
  return d && d < today();
}

function completedToday(t) {
  return t.completedAt && t.completedAt.startsWith(today());
}

function getSelectedTaskIds() {
  return selectedTaskIds.filter(id => tasks.some(t => t.id === id));
}

function isTaskSelected(id) {
  return getSelectedTaskIds().includes(id);
}

function setTaskSelectionMode(enabled) {
  taskSelectionMode = !!enabled;
  if (!taskSelectionMode) selectedTaskIds = [];
}

function toggleTaskSelectionMode() {
  setTaskSelectionMode(!taskSelectionMode);
  navigate();
}

function toggleTaskSelection(id) {
  const next = new Set(getSelectedTaskIds());
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selectedTaskIds = [...next];
  navigate();
}

function setSelectedTaskIds(ids) {
  selectedTaskIds = [...new Set((ids || []).filter(Boolean))];
  if (!selectedTaskIds.length) taskSelectionMode = false;
  navigate();
}

function toggleSelectVisibleTasks(ids) {
  const current = new Set(getSelectedTaskIds());
  const selectable = [...new Set((ids || []).filter(Boolean))];
  const allSelected = selectable.length && selectable.every(id => current.has(id));
  if (allSelected) {
    selectable.forEach(id => current.delete(id));
  } else {
    selectable.forEach(id => current.add(id));
  }
  selectedTaskIds = [...current];
  taskSelectionMode = selectedTaskIds.length > 0 || taskSelectionMode;
  if (!selectedTaskIds.length && !allSelected) taskSelectionMode = false;
  navigate();
}

function renderTaskBulkToolbar(visibleIds, opts = {}) {
  const selected = getSelectedTaskIds();
  const visible = [...new Set((visibleIds || []).filter(Boolean))];
  const activeSelectedTasks = selected
    .map(id => tasks.find(t => t.id === id))
    .filter(t => t && t.status !== 'Done');
  const allVisibleSelected = visible.length && visible.every(id => selected.includes(id));
  const countLabel = `${selected.length} selected`;
  const showSelectAll = opts.showSelectAll !== false && visible.length > 1;

  return `<div class="bulk-toolbar${selected.length ? ' bulk-toolbar-active' : ''}">
    <div class="bulk-toolbar-copy">
      <span class="bulk-toolbar-kicker">Bulk select</span>
      <span class="bulk-toolbar-count">${countLabel}</span>
    </div>
    <div class="bulk-toolbar-actions">
      ${showSelectAll ? `<button class="btn btn-ghost btn-sm" onclick='toggleSelectVisibleTasks(${JSON.stringify(visible)})'>${allVisibleSelected ? 'Clear visible' : 'Select visible'}</button>` : ''}
      <button class="btn btn-ghost btn-sm" onclick="bulkMarkDone()" ${activeSelectedTasks.length ? '' : 'disabled'}>Mark done</button>
      <button class="btn btn-danger btn-sm" onclick="bulkDeleteTasks()" ${selected.length ? '' : 'disabled'}>Delete</button>
      <button class="btn btn-ghost btn-sm" onclick="toggleTaskSelectionMode()">Done</button>
    </div>
  </div>`;
}

function renderTaskSelectControl(id, label = '') {
  return `<label class="task-select-control" title="Select task">
    <input type="checkbox" ${isTaskSelected(id) ? 'checked' : ''} onclick="event.stopPropagation()" onchange="toggleTaskSelection('${id}')" />
    ${label ? `<span>${label}</span>` : ''}
  </label>`;
}

// ─── API ─────────────────────────────────────────────────────────────────────
async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: body ? JSON.stringify(body) : undefined
  });

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (!res.ok) {
    const message = (data && typeof data === 'object' && data.error) ? data.error : `Request failed (${res.status})`;
    throw new Error(message);
  }

  return data;
}

async function loadAll() {
  const safeGet = url => api('GET', url).catch(() => []);
  [tasks, projects, focus, workouts, briefs, podcasts, podcastCatalog, podcastLibrary] = await Promise.all([
    safeGet('/api/tasks'),
    safeGet('/api/projects'),
    safeGet('/api/focus'),
    safeGet('/api/workouts'),
    safeGet('/api/briefs'),
    safeGet('/api/podcast/episodes'),
    safeGet('/api/podcast/catalog'),
    safeGet('/api/podcast/library'),
  ]);
}

async function loadCalendar() {
  try {
    calendarData = await api('GET', '/api/calendar');
  } catch (e) {
    calendarData = { status: 'error', message: e.message };
  }
}

async function loadWeather() {
  try {
    weatherData = await api('GET', '/api/weather');
  } catch (e) {
    weatherData = { error: true };
  }
}

async function loadNews() {
  try {
    newsData = await api('GET', '/api/news');
  } catch (e) {
    newsData = [];
  }
}

// ─── Router ──────────────────────────────────────────────────────────────────
const routes = {
  '#dashboard': renderDashboard,
  '#focus': renderFocus,
  '#tasks': renderTasks,
  '#projects': renderProjects,
  '#workout': renderWorkout,
  '#briefs': renderBriefs,
  '#podcast': renderPodcastLibrary,
};

function navigate() {
  const hash = location.hash || '#dashboard';
  document.querySelectorAll('.nav-links a').forEach(a => {
    a.classList.toggle('active', a.getAttribute('href') === hash);
  });
  // Close hamburger menu on navigation
  const nav = document.getElementById('nav');
  if (nav) nav.classList.remove('nav-open');
  const fn = routes[hash] || renderDashboard;
  fn();
}

window.addEventListener('hashchange', navigate);
window.addEventListener('dragover', e => {
  if (draggedTaskId) {
    window.__dragPointerY = e.clientY;
    startDragAutoScroll();
  }
});
window.addEventListener('drop', stopDragAutoScroll);
window.addEventListener('dragend', stopDragAutoScroll);

// ─── Drag-and-Drop: Tasks → Focus Slots ──────────────────────────────────────
function onTaskDragStart(e, id) {
  draggedTaskId = id;
  e.dataTransfer.effectAllowed = 'copy';
  e.dataTransfer.setData('text/plain', id);
  setTimeout(() => {
    const row = document.querySelector(`.task-row[data-id="${id}"]`);
    if (row) row.classList.add('dragging');
  }, 0);
}

function startDragAutoScroll() {
  if (dragScrollTimer) return;
  dragScrollTimer = setInterval(() => {
    if (!draggedTaskId) return;
    const y = window.__dragPointerY;
    if (typeof y !== 'number') return;
    const edge = 90;
    const maxStep = 18;
    if (y < edge) {
      const intensity = (edge - y) / edge;
      window.scrollBy(0, -Math.max(6, Math.round(maxStep * intensity)));
    } else if (y > window.innerHeight - edge) {
      const intensity = (y - (window.innerHeight - edge)) / edge;
      window.scrollBy(0, Math.max(6, Math.round(maxStep * intensity)));
    }
  }, 16);
}

function stopDragAutoScroll() {
  if (dragScrollTimer) {
    clearInterval(dragScrollTimer);
    dragScrollTimer = null;
  }
  window.__dragPointerY = null;
}

function onTaskDragEnd(e) {
  document.querySelectorAll('.task-row.dragging').forEach(r => r.classList.remove('dragging'));
  stopDragAutoScroll();
}

function onFocusSlotDragOver(e, n) {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  const slot = $('focus-slot-' + n);
  if (slot) slot.classList.add('drop-zone-active');
}

function onFocusSlotDragLeave(n) {
  const slot = $('focus-slot-' + n);
  if (slot) slot.classList.remove('drop-zone-active');
}

function openFocusTaskPicker(slot) {
  const options = tasks
    .filter(t => t.status !== 'Done')
    .sort((a, b) => suggestScore(b) - suggestScore(a))
    .slice(0, 12);

  const bizOptions = [...new Set([...tasks.map(x => x.business), 'Mighty Paw / Unybrands','Invested Alliance','Untethered','Family / Personal','Home','Systems'])].filter(Boolean).sort();

  showModal(`Add to Today's Focus · Slot ${slot}`, `
    <div id="focus-quick-add" style="margin-bottom:14px;padding-bottom:14px;border-bottom:1px solid var(--border)">
      <div style="font-size:12px;font-weight:600;letter-spacing:0.5px;color:var(--muted);text-transform:uppercase;margin-bottom:8px">Quick Add New Task</div>
      <form id="focus-quick-form" style="display:flex;flex-direction:column;gap:8px">
        <input class="form-input" name="title" placeholder="What just came up?" required style="font-size:14px" />
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <input class="form-input" name="business" list="fqp-biz-list" placeholder="Business" style="flex:1;min-width:120px" />
          <datalist id="fqp-biz-list">${bizOptions.map(b => `<option value="${b}">`).join('')}</datalist>
          <select class="form-select" name="urgency" style="flex:1;min-width:120px">
            <option value="3">Urgency: 3</option>
            <option value="5">5 - Critical</option>
            <option value="4">4 - High</option>
            <option value="2">2 - Low</option>
            <option value="1">1 - Minimal</option>
          </select>
          <button type="submit" class="btn btn-primary btn-sm" style="width:100%">Create & Focus</button>
        </div>
      </form>
    </div>
    <div style="font-size:12px;font-weight:600;letter-spacing:0.5px;color:var(--muted);text-transform:uppercase;margin-bottom:8px">Or Pick Existing Task</div>
    <div class="focus-picker-list">
      ${options.length ? options.map(t => `
        <button class="focus-pick-btn" onclick="pickFocusTask('${t.id}', ${slot})">
          <span class="focus-pick-title">${t.title}</span>
          <span class="focus-pick-meta ${bizClass(t.business)}">${t.business || 'No business'}${t.project ? ` · ${t.project}` : ''}</span>
        </button>
      `).join('') : '<div class="empty">No active tasks available.</div>'}
    </div>
  `);

  document.getElementById('focus-quick-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const urgency = parseInt(fd.get('urgency')) || 3;
    const payload = {
      title: fd.get('title'),
      business: fd.get('business') || '',
      project: '',
      urgency: urgency,
      importance: Math.min(urgency + 1, 5),
      goalAlignment: 3,
      effort: 'M',
      dueDate: today(),
      status: 'In Progress',
      needsDeepWork: false,
      delegatable: false,
    };
    const created = await api('POST', '/api/tasks', payload);
    tasks = await api('GET', '/api/tasks');
    await addTaskToFocus(created.id, slot);
    closeModal();
  };
}

async function pickFocusTask(id, slot) {
  await addTaskToFocus(id, slot);
  closeModal();
}

async function addTaskToFocus(id, slotOverride = null) {
  const task = tasks.find(t => t.id === id);
  if (!task) return;
  const todayStr = today();
  const existing = focus.find(f => f.date === todayStr) || { date: todayStr };
  const slot = slotOverride || focusSlotNumbers().find(n => !existing['priority' + n]) || 1;
  const updated = {
    ...existing,
    ['priority' + slot]: task.title,
    ['priority' + slot + 'Done']: false,
    ['priority' + slot + 'CompletedAt']: null,
  };
  await api('POST', '/api/focus', updated);
  focus = await api('GET', '/api/focus');
  if (location.hash === '#focus') renderFocus();
  else renderDashboard();
}

async function onFocusSlotDrop(e, n) {
  e.preventDefault();
  const slot = $('focus-slot-' + n);
  if (slot) slot.classList.remove('drop-zone-active');
  const id = draggedTaskId || e.dataTransfer.getData('text/plain');
  if (!id) return;
  await addTaskToFocus(id, n);
  draggedTaskId = null;
  stopDragAutoScroll();
}

async function autoSuggestFocus() {
  const todayStr = today();
  const existing = focus.find(f => f.date === todayStr) || { date: todayStr };
  const suggestions = suggestPriorities();
  const updated = { ...existing };
  let si = 0;
  for (const n of focusSlotNumbers()) {
    if (!updated['priority' + n] && suggestions[si]) {
      updated['priority' + n] = suggestions[si].title;
      si++;
    }
  }
  await api('POST', '/api/focus', updated);
  focus = await api('GET', '/api/focus');
  renderDashboard();
}

// ─── Drag-and-Drop: Reorder Focus Priorities ──────────────────────────────────
function onPriorityDragStart(e, slot) {
  focusDragSlot = slot;
  e.dataTransfer.effectAllowed = 'move';
  setTimeout(() => {
    const card = document.querySelector(`.priority-card[data-slot="${slot}"]`);
    if (card) card.classList.add('dragging-card');
  }, 0);
}

function onPriorityDragOver(e, slot) {
  e.preventDefault();
  if (focusDragSlot === null || focusDragSlot === slot) return;
  e.dataTransfer.dropEffect = 'move';
  const card = document.querySelector(`.priority-card[data-slot="${slot}"]`);
  if (card) card.classList.add('drag-over');
}

function onPriorityDragLeave(slot) {
  const card = document.querySelector(`.priority-card[data-slot="${slot}"]`);
  if (card) card.classList.remove('drag-over');
}

async function onPriorityDrop(e, targetSlot) {
  e.preventDefault();
  document.querySelectorAll('.priority-card').forEach(c => {
    c.classList.remove('drag-over', 'dragging-card');
  });
  if (focusDragSlot === null || focusDragSlot === targetSlot) return;
  const todayStr = today();
  const existing = focus.find(f => f.date === todayStr) || { date: todayStr };
  const updated = { ...existing };
  const srcKey = 'priority' + focusDragSlot;
  const dstKey = 'priority' + targetSlot;
  const tmpVal  = updated[srcKey];
  updated[srcKey] = updated[dstKey] || '';
  updated[dstKey] = tmpVal || '';
  const tmpDone = updated[srcKey + 'Done'];
  const tmpAt   = updated[srcKey + 'CompletedAt'];
  updated[srcKey + 'Done']        = updated[dstKey + 'Done'] || false;
  updated[srcKey + 'CompletedAt'] = updated[dstKey + 'CompletedAt'] || null;
  updated[dstKey + 'Done']        = tmpDone || false;
  updated[dstKey + 'CompletedAt'] = tmpAt   || null;
  focusDragSlot = null;
  await api('POST', '/api/focus', updated);
  focus = await api('GET', '/api/focus');
  renderFocus();
}

// ─── Podcast System ───────────────────────────────────────────────────────────

function podcastCategoryBadge(cat) {
  const labels = { 'business': 'Business', 'mindset': 'Mindset', 'investing': 'Investing', 'personal-growth': 'Personal Growth', 'leadership': 'Leadership' };
  const classes = { 'business': 'badge-blue', 'mindset': 'badge-green', 'investing': 'badge-yellow', 'personal-growth': 'badge-orange', 'leadership': 'badge-purple' };
  return `<span class="badge ${classes[cat] || 'badge-gray'}">${labels[cat] || cat}</span>`;
}

function findTodaysActivePodcast() {
  const todayStr = today();
  const active = [...podcasts].filter(p => (p.status || 'active') !== 'archived');

  const exact = active
    .filter(p => p.date === todayStr)
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))[0];
  if (exact) return exact;

  const fallback = active
    .filter(p => {
      if (!p.createdAt) return false;
      const d = new Date(p.createdAt);
      const local = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      return local === todayStr;
    })
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))[0];

  return fallback || null;
}

function renderPodcastDashCard() {
  const todayEp = findTodaysActivePodcast();

  if (podcastGenerating) {
    return `<div class="card">
      <div class="podcast-dash-header">
        <div class="card-title" style="margin-bottom:0">Today's Podcast</div>
        <span class="badge badge-yellow">Generating...</span>
      </div>
      <div class="podcast-generating">
        <div class="podcast-spinner"></div>
        <div class="podcast-gen-text">${renderPodcastProgressMessage()}<br>
          <span style="color:var(--muted);font-size:12px">This can take a few minutes depending on script + audio generation.</span>
        </div>
      </div>
    </div>`;
  }

  if (podcastGenerateError) {
    return `<div class="card">
      <div class="podcast-dash-header">
        <div class="card-title" style="margin-bottom:0">Today's Podcast</div>
        <span class="badge badge-red">Error</span>
      </div>
      <div class="podcast-error">
        <div style="font-size:13px;color:var(--red);margin-bottom:12px">${podcastGenerateError}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-sm btn-primary" onclick="generatePodcastEpisode()">Try Again</button>
          <button class="btn btn-ghost btn-sm" onclick="generatePodcastEpisode(null, true)">Generate Another</button>
          <button class="btn btn-ghost btn-sm" onclick="openBookPicker()">Pick a Book</button>
        </div>
      </div>
    </div>`;
  }

  if (todayEp) {
    return `<div class="card">
      <div class="podcast-dash-header">
        <div class="card-title" style="margin-bottom:0">Today's Podcast</div>
        <a href="#podcast" class="btn btn-ghost btn-sm">Library →</a>
      </div>
      <div class="podcast-ep-badge-row">
        ${podcastCategoryBadge(todayEp.category)}
        <span class="podcast-duration">⏱ ${todayEp.duration || '~12 min'}</span>
      </div>
      <div class="podcast-ep-title-lg">${todayEp.title}</div>
      <div class="podcast-ep-book">${todayEp.bookTitle} &nbsp;·&nbsp; ${todayEp.author}</div>
      <div class="podcast-ep-summary">${todayEp.summary}</div>
      ${todayEp.audioFilePath ? `
        <div class="podcast-player-wrap">
          <audio controls preload="metadata" class="podcast-audio" src="${todayEp.audioFilePath}">
            Your browser doesn't support audio.
          </audio>
        </div>
      ` : `
        <div class="podcast-no-audio">
          <span style="color:var(--muted);font-size:12px">Audio not available</span>
          <button class="btn btn-ghost btn-sm" onclick="viewEpisodeScript('${todayEp.id}')">Read Script</button>
        </div>
      `}
    </div>`;
  }

  // No episode today
  return `<div class="card">
    <div class="podcast-dash-header">
      <div class="card-title" style="margin-bottom:0">Today's Podcast</div>
      <a href="#podcast" class="btn btn-ghost btn-sm">Library →</a>
    </div>
    <div class="podcast-empty-state">
      <div class="podcast-empty-icon">🎙️</div>
      <div class="podcast-empty-text">No episode generated yet for today.</div>
      <div class="podcast-empty-actions">
        <button class="btn btn-primary" onclick="generatePodcastEpisode()">Generate Episode</button>
        <button class="btn btn-ghost btn-sm" onclick="generatePodcastEpisode(null, true)">Generate Another</button>
        <button class="btn btn-ghost btn-sm" onclick="openBookPicker()">Pick a Book</button>
      </div>
    </div>
  </div>`;
}

async function refreshPodcastViews() {
  [podcasts, podcastCatalog, podcastLibrary] = await Promise.all([
    api('GET', '/api/podcast/episodes'),
    api('GET', '/api/podcast/catalog'),
    api('GET', '/api/podcast/library'),
  ]);

  if (!location.hash || location.hash === '#dashboard') {
    const s = $('podcast-dash-section');
    if (s) s.innerHTML = renderPodcastDashCard();
    else renderDashboard();
  } else if (location.hash === '#podcast') {
    renderPodcastLibrary();
  }
}

function renderPodcastProgressMessage() {
  if (!podcastJob) return 'Generating episode...';
  if (podcastJob.stage === 'script') return 'Writing script...';
  if (podcastJob.stage === 'audio') return 'Generating audio...';
  return podcastJob.message || 'Generating episode...';
}

async function pollPodcastJob(jobId) {
  for (let i = 0; i < 120; i++) {
    const job = await api('GET', `/api/podcast/jobs/${jobId}`);
    podcastJob = job;

    if (job.status === 'completed') {
      podcastGenerating = false;
      podcastGenerateError = null;
      podcastJob = null;
      podcasts = await api('GET', '/api/podcast/episodes');
      renderDashboard();
      if (location.hash === '#podcast') renderPodcastLibrary();
      return job;
    }

    if (job.status === 'failed') {
      podcastGenerating = false;
      podcastGenerateError = job.error || job.message || 'Generation failed - check server logs';
      podcastJob = null;
      await refreshPodcastViews();
      return job;
    }

    if (!location.hash || location.hash === '#dashboard') {
      const s = $('podcast-dash-section');
      if (s) s.innerHTML = renderPodcastDashCard();
    } else if (location.hash === '#podcast') {
      renderPodcastLibrary();
    }

    await new Promise(resolve => setTimeout(resolve, 3000));
  }

  podcastGenerating = false;
  podcastGenerateError = 'Generation is still running, but the page stopped waiting. Refresh in a moment to check status.';
  podcastJob = null;
  await refreshPodcastViews();
}

async function generatePodcastEpisode(bookId, force = false) {
  podcastGenerateError = null;
  podcastGenerating = true;
  podcastJob = { status: 'queued', stage: 'queued', message: force ? 'Queued to generate another episode...' : 'Queued for generation...' };

  if (!location.hash || location.hash === '#dashboard') {
    const s = $('podcast-dash-section');
    if (s) s.innerHTML = renderPodcastDashCard();
  } else if (location.hash === '#podcast') {
    renderPodcastLibrary();
  }

  try {
    const payload = { force: !!force };
    if (bookId) payload.bookId = bookId;
    const job = await api('POST', '/api/podcast/generate-start', payload);
    if (job.error) throw new Error(job.error);
    podcastJob = job;
    await pollPodcastJob(job.id);
  } catch (err) {
    podcastGenerating = false;
    podcastJob = null;
    podcastGenerateError = err.message || 'Generation failed - check server logs';
    await refreshPodcastViews();
  }
}

function openBookPicker() {
  const categories = ['mindset', 'business', 'investing', 'personal-growth', 'leadership'];
  const catLabels = { 'mindset': 'Mindset', 'business': 'Business', 'investing': 'Investing', 'personal-growth': 'Personal Growth', 'leadership': 'Leadership' };

  showModal('Pick a Book', `
    <div style="max-height:62vh;overflow-y:auto;padding-right:4px">
      ${categories.map(cat => {
        const books = podcastCatalog.filter(b => b.category === cat);
        if (!books.length) return '';
        return `
          <div style="margin-bottom:20px">
            <div style="font-size:11px;font-weight:700;letter-spacing:0.7px;text-transform:uppercase;color:var(--muted);margin-bottom:8px">${catLabels[cat] || cat}</div>
            ${books.map(b => `
              <button class="podcast-book-pick-btn" onclick="generatePodcastEpisode('${b.id}');closeModal()">
                <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">
                  <div>
                    <div style="font-weight:600;font-size:13px">${b.title}</div>
                    <div style="font-size:12px;color:var(--muted);margin-top:2px">${b.author}</div>
                  </div>
                  ${b.selectionExplanation?.rank === 1 ? '<span class="badge badge-green">Top pick</span>' : ''}
                </div>
                ${renderPodcastSelectionExplanation(b.selectionExplanation, true)}
              </button>
            `).join('')}
          </div>`;
      }).join('')}
    </div>
  `);
}

function viewEpisodeScript(id) {
  const ep = podcasts.find(p => p.id === id);
  if (!ep) return;
  showModal(ep.title, `
    <div style="max-height:68vh;overflow-y:auto">
      <div style="color:var(--muted);font-size:12px;margin-bottom:16px">${ep.bookTitle} &nbsp;·&nbsp; ${ep.author} &nbsp;·&nbsp; ${fmtDate(ep.date)}</div>
      <div style="white-space:pre-wrap;font-size:13px;line-height:1.75;color:var(--text)">${ep.script || 'No script available.'}</div>
    </div>
  `);
}

async function deletePodcastEpisode(id) {
  if (!confirm('Delete this episode? This cannot be undone.')) return;
  await api('DELETE', `/api/podcast/episodes/${id}`);
  podcasts = await api('GET', '/api/podcast/episodes');
  if (location.hash === '#podcast') renderPodcastLibrary();
}

async function regeneratePodcastAudio(id) {
  if (podcastAudioRegeneratingId) return;
  podcastAudioRegeneratingId = id;

  try {
    podcastGenerateError = null;
    if (location.hash === '#podcast') renderPodcastLibrary();
    await api('POST', `/api/podcast/episodes/${id}/regenerate-audio`, {});
    podcastAudioRegeneratingId = null;
    await refreshPodcastViews();
  } catch (err) {
    podcastAudioRegeneratingId = null;
    podcastGenerateError = err.message || 'Audio regeneration failed - check server logs';
    if (location.hash === '#podcast') renderPodcastLibrary();
  }
}

async function updatePodcastStatus(id, status) {
  try {
    await api('POST', `/api/podcast/episodes/${id}/status`, { status });
    await refreshPodcastViews();
  } catch (err) {
    podcastGenerateError = err.message || 'Podcast status update failed';
    if (location.hash === '#podcast') renderPodcastLibrary();
  }
}

function renderEpisodeCard(ep) {
  return `
    <div class="card">
      <div class="podcast-ep-card-header">
        <div>
          ${podcastCategoryBadge(ep.category)}
          <span class="podcast-ep-date">${fmtDate(ep.date)}</span>
          <span class="podcast-duration">⏱ ${ep.duration || '~12 min'}</span>
          ${(ep.status || 'active') === 'archived' ? `<span class="badge badge-gray" style="margin-left:8px">Archived</span>` : ''}
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          ${(ep.status || 'active') === 'archived'
            ? `<button class="btn btn-ghost btn-sm" onclick="updatePodcastStatus('${ep.id}', 'active')">Restore</button>`
            : `<button class="btn btn-ghost btn-sm" onclick="updatePodcastStatus('${ep.id}', 'archived')">Mark Done</button>`}
          <button class="btn btn-ghost btn-sm" onclick="deletePodcastEpisode('${ep.id}')" style="color:var(--muted)">Delete</button>
        </div>
      </div>
      <div class="podcast-ep-title-lg">${ep.title}</div>
      <div class="podcast-ep-book">${ep.bookTitle} &nbsp;·&nbsp; <span style="color:var(--muted)">${ep.author}</span></div>
      <div class="podcast-ep-summary" style="margin-top:8px">${ep.summary}</div>
      ${renderPodcastSelectionExplanation(ep.selectionExplanation, true)}
      ${ep.tags && ep.tags.length ? `
        <div class="podcast-tags">
          ${ep.tags.slice(0, 5).map(t => `<span class="podcast-tag">${t}</span>`).join('')}
        </div>
      ` : ''}
      ${ep.audioFilePath ? `
        <div class="podcast-player-wrap">
          <audio controls preload="metadata" class="podcast-audio" src="${ep.audioFilePath}">
            Your browser doesn't support audio.
          </audio>
        </div>
      ` : `
        <div class="podcast-no-audio" style="margin-top:12px">
          <span style="color:var(--muted);font-size:12px">Audio unavailable${ep.audioError ? ' - ' + ep.audioError.slice(0, 120) : ''}</span>
        </div>
      `}
      ${ep.script ? `
        <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-ghost btn-sm" onclick="viewEpisodeScript('${ep.id}')">📄 Read Script</button>
          ${!ep.audioFilePath ? `<button class="btn btn-sm" onclick="regeneratePodcastAudio('${ep.id}')"${podcastAudioRegeneratingId ? ' disabled' : ''}>${podcastAudioRegeneratingId === ep.id ? '⏳ Regenerating...' : '🔊 Regenerate Audio'}</button>` : ''}
          <a class="btn btn-ghost btn-sm" href="#dashboard">Show on Dashboard</a>
        </div>
      ` : ''}
    </div>`;
}

function podcastUsageLabel(entry) {
  if (!entry.usageCount) return 'Unused';
  const lastUsed = entry.lastUsed ? fmtDate(String(entry.lastUsed).slice(0, 10)) : 'unknown';
  return `${entry.usageCount} episode${entry.usageCount === 1 ? '' : 's'} · Last ${lastUsed}`;
}

function renderPodcastSelectionExplanation(explanation, compact = false) {
  if (!explanation) return '';
  const reasons = Array.isArray(explanation.reasons) ? explanation.reasons.slice(0, compact ? 2 : 4) : [];
  const rank = explanation.rank ? `#${explanation.rank}` : '—';
  const toneClass = explanation.poolStatus === 'inactive'
    ? 'podcast-selection-tone-muted'
    : explanation.rank === 1
      ? 'podcast-selection-tone-top'
      : explanation.poolStatus === 'recently-deprioritized'
        ? 'podcast-selection-tone-warn'
        : '';

  return `
    <div class="podcast-selection-card ${compact ? 'podcast-selection-card-compact' : ''} ${toneClass}">
      <div class="podcast-selection-summary-row">
        <div class="podcast-selection-summary">${explanation.summary || 'Selection details unavailable.'}</div>
        <div class="podcast-selection-metrics">
          <span class="podcast-selection-rank">Rank ${rank}</span>
          <span class="podcast-selection-score">Score ${Math.round(explanation.score || 0)}</span>
        </div>
      </div>
      ${reasons.length ? `
        <ul class="podcast-selection-list">
          ${reasons.map(reason => `<li>${reason}</li>`).join('')}
        </ul>
      ` : ''}
    </div>`;
}

function renderPodcastLibraryAdmin() {
  const total = podcastLibrary.length;
  const activeCount = podcastLibrary.filter(item => item.active !== false).length;
  const inactiveCount = total - activeCount;
  const usedCount = podcastLibrary.filter(item => item.usageCount > 0).length;
  const saveError = podcastLibrarySaveState.error;

  return `
    <div class="section">
      <div class="card">
        <div class="podcast-admin-header">
          <div>
            <div class="card-title" style="margin-bottom:6px">Managed Podcast Library</div>
            <div class="podcast-admin-subtitle">Tune the generation pool directly in Daily OS. Priority and relevance guide selection. Inactive books stay in history but drop out of the active catalog.</div>
          </div>
          <div class="podcast-admin-stats">
            <span class="badge badge-blue">${total} total</span>
            <span class="badge badge-green">${activeCount} active</span>
            <span class="badge badge-gray">${inactiveCount} inactive</span>
            <span class="badge badge-yellow">${usedCount} used</span>
          </div>
        </div>
        ${saveError ? `<div class="podcast-admin-error">${saveError}</div>` : ''}
        <div class="podcast-admin-list">
          ${podcastLibrary.map(entry => `
            <div class="podcast-admin-row ${entry.active === false ? 'podcast-admin-row-inactive' : ''}">
              <div class="podcast-admin-main">
                <div class="podcast-admin-title-row">
                  <div>
                    <div class="podcast-admin-title">${entry.title}</div>
                    <div class="podcast-admin-meta">${entry.author} · ${podcastCategoryBadge(entry.category)} · <span class="podcast-admin-usage">${podcastUsageLabel(entry)}</span></div>
                  </div>
                  <span class="badge ${entry.active === false ? 'badge-gray' : 'badge-green'}">${entry.active === false ? 'Inactive' : 'Active'}</span>
                </div>
                <div class="podcast-admin-tags">${(entry.tags || []).slice(0, 6).map(tag => `<span class="podcast-tag">${tag}</span>`).join('') || '<span class="podcast-admin-no-tags">No tags</span>'}</div>
                ${renderPodcastSelectionExplanation(entry.selectionExplanation)}
              </div>
              <div class="podcast-admin-controls">
                <label class="podcast-admin-field">
                  <span>Priority</span>
                  <input id="pod-lib-priority-${entry.id}" class="form-input" type="number" min="0" max="100" value="${entry.priority ?? 50}" />
                </label>
                <label class="podcast-admin-field">
                  <span>Relevance</span>
                  <input id="pod-lib-relevance-${entry.id}" class="form-input" type="number" min="0" max="100" value="${entry.relevance ?? 50}" />
                </label>
                <label class="podcast-admin-field podcast-admin-toggle">
                  <span>Active</span>
                  <input id="pod-lib-active-${entry.id}" type="checkbox" ${entry.active !== false ? 'checked' : ''} />
                </label>
                <label class="podcast-admin-field podcast-admin-notes">
                  <span>Notes</span>
                  <textarea id="pod-lib-notes-${entry.id}" class="form-textarea" placeholder="Why keep this high or low in rotation?">${entry.notes || ''}</textarea>
                </label>
                <div class="podcast-admin-actions">
                  <button class="btn btn-sm" onclick="savePodcastLibraryEntry('${entry.id}')" ${podcastLibrarySaveState.savingId === entry.id ? 'disabled' : ''}>${podcastLibrarySaveState.savingId === entry.id ? 'Saving...' : 'Save'}</button>
                </div>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    </div>`;
}

function renderPodcastLibrary() {
  const sorted = [...podcasts].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  const activeEpisodes = sorted.filter(ep => (ep.status || 'active') !== 'archived');
  const archivedEpisodes = sorted.filter(ep => (ep.status || 'active') === 'archived');

  app().innerHTML = `
    <div class="page-header">
      <div>
        <div class="page-title">Podcast Library</div>
        <div class="page-subtitle">${activeEpisodes.length} active episodes · ${archivedEpisodes.length} archived · ${podcastLibrary.filter(item => item.active !== false).length} books in rotation</div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <button class="btn btn-ghost btn-sm" onclick="openBookPicker()">Pick a Book</button>
        <button class="btn btn-primary" onclick="generatePodcastEpisode()"${podcastGenerating ? ' disabled' : ''}>
          ${podcastGenerating ? '⏳ Generating...' : '+ Generate Episode'}
        </button>
        <button class="btn btn-ghost btn-sm" onclick="generatePodcastEpisode(null, true)"${podcastGenerating ? ' disabled' : ''}>Generate Another</button>
      </div>
    </div>

    ${podcastGenerating ? `
      <div class="card podcast-gen-banner">
        <div><div class="podcast-spinner-sm"></div>${renderPodcastProgressMessage()} <span style="color:var(--muted)">(can take a few minutes)</span></div>
      </div>
    ` : ''}

    ${podcastGenerateError ? `
      <div class="card" style="border-color:rgba(248,113,113,0.3);margin-bottom:16px">
        <div style="color:var(--red);font-size:13px;margin-bottom:10px">Generation failed: ${podcastGenerateError}</div>
        <button class="btn btn-sm" onclick="generatePodcastEpisode()">Try Again</button>
      </div>
    ` : ''}

    ${activeEpisodes.length === 0 && archivedEpisodes.length === 0 && !podcastGenerating ? `
      <div class="card">
        <div class="podcast-empty-state">
          <div class="podcast-empty-icon">🎙️</div>
          <div class="podcast-empty-text">No episodes yet. Generate your first one above.</div>
          <div style="font-size:12px;color:var(--muted);margin-top:4px">Choose a book or generate a random episode from the curated catalog.</div>
        </div>
      </div>
    ` : `
      ${activeEpisodes.length ? `
        <div class="podcast-library-list">
          ${activeEpisodes.map(ep => renderEpisodeCard(ep)).join('')}
        </div>
      ` : `
        <div class="card" style="margin-bottom:16px">
          <div style="font-size:13px;color:var(--muted)">No active episodes right now.</div>
        </div>
      `}

      ${archivedEpisodes.length ? `
        <div style="margin-top:24px">
          <div class="card-title" style="margin-bottom:12px">Archived</div>
          <div class="podcast-library-list">
            ${archivedEpisodes.map(ep => renderEpisodeCard(ep)).join('')}
          </div>
        </div>
      ` : ''}
    `}

    ${renderPodcastLibraryAdmin()}
  `;
}

async function savePodcastLibraryEntry(id) {
  const entry = podcastLibrary.find(item => item.id === id);
  if (!entry) return;

  const priority = Math.max(0, Math.min(100, Number($(`pod-lib-priority-${id}`)?.value) || 0));
  const relevance = Math.max(0, Math.min(100, Number($(`pod-lib-relevance-${id}`)?.value) || 0));
  const active = !!$(`pod-lib-active-${id}`)?.checked;
  const notes = $(`pod-lib-notes-${id}`)?.value?.trim() || '';

  podcastLibrarySaveState = { savingId: id, error: null };
  renderPodcastLibrary();

  try {
    await api('PUT', `/api/podcast/library/${id}`, { priority, relevance, active, notes });
    podcastLibrarySaveState = { savingId: null, error: null };
    await refreshPodcastViews();
  } catch (err) {
    podcastLibrarySaveState = { savingId: null, error: err.message || 'Failed to save podcast library entry' };
    renderPodcastLibrary();
  }
}

window.generatePodcastEpisode = generatePodcastEpisode;
window.generatePodcastEpisode = generatePodcastEpisode;
window.openBookPicker         = openBookPicker;
window.viewEpisodeScript      = viewEpisodeScript;
window.deletePodcastEpisode   = deletePodcastEpisode;
window.regeneratePodcastAudio = regeneratePodcastAudio;
window.updatePodcastStatus    = updatePodcastStatus;
window.savePodcastLibraryEntry = savePodcastLibraryEntry;
window.openWeatherForecast    = openWeatherForecast;

// ─── Dashboard ───────────────────────────────────────────────────────────────
function buildTodayBrief() {
  const todayStr = today();
  const todayFocus = focus.find(f => f.date === todayStr) || {};
  const ready = tasks.filter(t => t.status !== 'Done');
  const overdue = tasks.filter(t => isOverdue(t.dueDate) && t.status !== 'Done');
  const deepWork = tasks.filter(t => t.needsDeepWork && t.status !== 'Done').sort((a, b) => suggestScore(b) - suggestScore(a));
  const topReady = [...ready].sort((a, b) => suggestScore(b) - suggestScore(a));
  const nextWorkout = woGetNextWorkout();
  const todayWorkout = woGetEntry(todayStr);

  const calendarSummary = (() => {
    if (!calendarData || calendarData.status === 'loading') return 'Calendar is still loading - use your top priorities as the default guide.';
    if (calendarData.status !== 'ok') return 'Calendar connection needs attention, so protect time manually today.';
    const events = calendarData.events || [];
    if (!events.length) return 'Calendar is light today - strong opportunity for focused execution.';
    const upcoming = events.slice(0, 3).map(e => e.summary || 'Untitled event');
    return `Calendar pressure: ${upcoming.join(' · ')}`;
  })();

  const deepWorkWindow = (() => {
    if (!calendarData || calendarData.status !== 'ok' || !Array.isArray(calendarData.focusBlocks) || !calendarData.focusBlocks.length) {
      return deepWork[0] ? `Protect time for ${deepWork[0].title}.` : 'Use any open block for decisive task execution.';
    }
    const best = calendarData.focusBlocks.find(b => b.type === 'deep') || calendarData.focusBlocks[0];
    return `${best.label || 'Best block'}${best.startLabel && best.endLabel ? ` · ${best.startLabel}-${best.endLabel}` : ''}`;
  })();

  const sections = [
    {
      label: 'Top Priority',
      text: todayFocus.priority1 || topReady[0]?.title || 'Set the frog and protect it early.'
    },
    {
      label: 'Next Moves',
      text: [todayFocus.priority2, todayFocus.priority3].filter(Boolean).join(' · ') || topReady.slice(1, 3).map(t => t.title).join(' · ') || 'Keep the board narrow and finish what matters.'
    },
    {
      label: 'Calendar Context',
      text: calendarSummary
    },
    {
      label: 'Primary Risk',
      text: todayFocus.primaryRisk || (overdue[0] ? `Overdue item: ${overdue[0].title}` : 'Reactive noise and context switching.')
    },
    {
      label: 'Best Execution Window',
      text: deepWorkWindow
    },
    {
      label: 'Workout',
      text: todayWorkout?.status === 'completed'
        ? `Already logged: ${WORKOUT_LABELS[todayWorkout.workoutType] || 'Workout complete'}`
        : `Next lift: ${WORKOUT_LABELS[nextWorkout]}`
    }
  ];

  const bottomLine = todayFocus.priority1
    ? `Bottom line: finish ${todayFocus.priority1} before drift takes over.`
    : `Bottom line: choose one high-leverage move and finish it early.`;

  return {
    date: todayStr,
    title: 'Today\'s Brief',
    sections,
    bottomLine,
  };
}

async function ensureTodayBrief() {
  const brief = buildTodayBrief();
  const existing = briefs.find(b => b.date === brief.date);
  const payload = existing
    ? { ...existing, ...brief }
    : { ...brief, createdAt: new Date().toISOString() };
  const saved = await api('POST', '/api/briefs', payload);
  briefs = await api('GET', '/api/briefs');
  return saved;
}

function renderBriefCard(brief, compact = false) {
  if (!brief) return '';
  return `
    <div class="card brief-card${compact ? ' brief-card-compact' : ''}">
      <div class="brief-header-row">
        <div>
          <div class="card-title" style="margin-bottom:6px">${brief.title || 'Today\'s Brief'}</div>
          <div class="brief-date">${fmtDate(brief.date)}</div>
        </div>
        ${compact ? `<button class="btn btn-sm" onclick="location.hash='#briefs'">View Archive</button>` : ''}
      </div>
      <div class="brief-sections">
        ${(brief.sections || []).map(section => `
          <div class="brief-section-line">
            <div class="brief-section-label">${section.label}</div>
            <div class="brief-section-text">${section.text}</div>
          </div>`).join('')}
      </div>
      <div class="brief-bottom-line">${brief.bottomLine || ''}</div>
    </div>`;
}

// ─── Weather Card ─────────────────────────────────────────────────────────────
function weatherIconFor(condition = '') {
  const c = condition.toLowerCase();
  if (c.includes('sun') || c.includes('clear')) return '☀️';
  if (c.includes('part')) return '⛅';
  if (c.includes('cloud') || c.includes('overcast')) return '☁️';
  if (c.includes('rain') || c.includes('shower') || c.includes('drizzle')) return '🌧️';
  if (c.includes('snow') || c.includes('sleet') || c.includes('blizzard')) return '❄️';
  if (c.includes('thunder') || c.includes('storm')) return '⛈️';
  if (c.includes('fog') || c.includes('mist') || c.includes('haze')) return '🌫️';
  return '🌡️';
}

function openWeatherForecast() {
  if (!weatherData || weatherData.error || !weatherData.forecast?.length) return;
  showModal(`10-Day Forecast · ${weatherData.location}`, `
    <div style="font-size:12px;color:var(--muted);margin-bottom:12px">Today stays front and center on the dashboard — this is the full look ahead.</div>
    <div class="forecast-list">
      ${weatherData.forecast.map(day => `
        <div class="forecast-row">
          <div class="forecast-day">
            <div class="forecast-date">${new Date(day.date + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</div>
            <div class="forecast-condition">${weatherIconFor(day.condition)} ${day.condition}</div>
          </div>
          <div class="forecast-stats">
            <span>H ${day.maxF}° / L ${day.minF}°</span>
            <span>💨 ${day.windMph} mph</span>
            <span>🌧️ ${day.precipChance}%</span>
          </div>
        </div>
      `).join('')}
    </div>
  `);
}

function renderWeatherCard() {
  if (!weatherData) {
    return `<div class="card weather-card"><div class="card-title">Weather · Victor, NY 14564</div><div class="live-loading">Fetching conditions...</div></div>`;
  }
  if (weatherData.error) {
    return `<div class="card weather-card"><div class="card-title">Weather · Victor, NY 14564</div><div class="live-unavail">Weather unavailable right now</div></div>`;
  }
  const w = weatherData;
  const condIcon = weatherIconFor(w.condition);
  return `
    <button class="card weather-card weather-card-button" onclick="openWeatherForecast()" title="Open 10-day forecast">
      <div class="card-title">Weather · ${w.location}</div>
      <div class="weather-main">
        <span class="weather-icon">${condIcon}</span>
        <span class="weather-temp">${w.tempF}°</span>
      </div>
      <div class="weather-condition">${w.condition}</div>
      <div class="weather-row">
        <span>H: ${w.maxF}° &nbsp;L: ${w.minF}°</span>
        <span>Feels ${w.feelsLikeF}°</span>
      </div>
      <div class="weather-meta">
        <span>💨 ${w.windMph} mph</span>
        <span>💧 ${w.humidity}%</span>
      </div>
      <div class="weather-forecast-hint">Tap for 10-day forecast</div>
    </button>`;
}

// ─── News Card (Worth Knowing) ────────────────────────────────────────────────
function renderNewsCard() {
  if (!newsData) {
    return `<div class="card news-card"><div class="card-title">Worth Knowing</div><div class="live-loading">Fetching stories...</div></div>`;
  }
  if (!newsData.length) {
    return `<div class="card news-card"><div class="card-title">Worth Knowing</div><div class="live-unavail">No stories available right now</div></div>`;
  }
  return `
    <div class="card news-card">
      <div class="card-title">Worth Knowing</div>
      ${newsData.map(item => `
        <div class="news-item">
          <div class="news-headline">${item.title}</div>
          <span class="news-source">${item.source}</span>
        </div>
      `).join('')}
    </div>`;
}

function renderDashboard() {
  const todayStr = today();
  const todayFocus = focus.find(f => f.date === todayStr) || {};
  const todayBrief = briefs.find(b => b.date === todayStr) || buildTodayBrief();

  const ready    = tasks.filter(t => t.status !== 'Done');
  const doneAll  = tasks.filter(t => t.status === 'Done');
  const doneToday = tasks.filter(completedToday);
  const overdue  = tasks.filter(t => isOverdue(t.dueDate) && t.status !== 'Done');
  const deepWork = tasks.filter(t => t.needsDeepWork && t.status !== 'Done');

  // Top tasks: show the full ready queue by score, then append done-today tasks not already shown
  const topReady = [...ready]
    .sort((a, b) => suggestScore(b) - suggestScore(a));
  const topDoneToday = doneToday
    .sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || ''))
    .slice(0, 4);
  // Merge: ready first, then done-today that aren't already in the ready list
  const topTaskIds = new Set(topReady.map(t => t.id));
  const topTasks = [...topReady, ...topDoneToday.filter(t => !topTaskIds.has(t.id))];

  const byBiz = {};
  ready.forEach(t => { byBiz[t.business] = (byBiz[t.business] || 0) + 1; });
  const bizRows = Object.entries(byBiz).sort((a, b) => b[1] - a[1]);

  const suggestions = suggestPriorities();
  const hasTodayFocus = todayFocus.date;
  const allSlotsSet = hasTodayFocus && focusSlotNumbers().every(n => todayFocus['priority' + n]);
  const topTaskVisibleIds = topTasks.map(t => t.id);

  const topDeep  = [...deepWork].sort((a, b) => suggestScore(b) - suggestScore(a))[0];
  const topQuick = ready.filter(t => t.effort === 'S' && !t.needsDeepWork)
                        .sort((a, b) => suggestScore(b) - suggestScore(a))[0];

  const q = dailyQuote();

  app().innerHTML = `
    <div class="page-header">
      <div>
        <div class="page-title">Dashboard</div>
        <div class="page-subtitle">${new Date().toLocaleDateString('en-US', { weekday:'long', year:'numeric', month:'long', day:'numeric' })}</div>
      </div>
    </div>

    <div class="quote-bar">
      <span class="quote-text">"${q.text}"</span>
      <span class="quote-attr">- ${q.attr}</span>
    </div>

    <div class="section">
      ${renderBriefCard(todayBrief, true)}
    </div>

    <div class="grid-4 section">
      <div class="stat-card">
        <div class="stat-value">${ready.length}</div>
        <div class="stat-label">Open Tasks</div>
      </div>
      <div class="stat-card">
        <div class="stat-value" style="color:var(--red)">${overdue.length}</div>
        <div class="stat-label">Overdue</div>
      </div>
      <div class="stat-card">
        <div class="stat-value" style="color:var(--accent)">${deepWork.length}</div>
        <div class="stat-label">Need Deep Work</div>
      </div>
      <div class="stat-card">
        <div class="stat-value" style="color:var(--green)">${doneToday.length}</div>
        <div class="stat-label">Done Today</div>
      </div>
    </div>

    <div class="grid-2 section">
      <div id="weather-section">${renderWeatherCard()}</div>
      <div id="news-section">${renderNewsCard()}</div>
    </div>

    <div class="grid-2 section">
      <div>
        <div class="card">
          <div class="card-title">By Business Area</div>
          ${bizRows.map(([biz, count]) => `
            <div style="display:flex;align-items:center;justify-content:space-between;padding:7px 0;border-bottom:1px solid var(--border)">
              <span class="${bizClass(biz)}">${biz}</span>
              <span style="font-size:13px;font-weight:600">${count}</span>
            </div>
          `).join('')}
        </div>
      </div>

      <div>
        <div class="card">
          <div class="card-title">Execution Pulse</div>
          <div style="display:grid;gap:10px">
            <div>
              <div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:0.6px">Frog</div>
              <div style="font-size:14px;font-weight:600;margin-top:4px">${todayFocus.priority1 || topReady[0]?.title || 'Set the frog and lock it in.'}</div>
            </div>
            <div>
              <div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:0.6px">Green lane</div>
              <div style="font-size:13px;color:var(--text);margin-top:4px">${[todayFocus.priority2, todayFocus.priority3, todayFocus.priority4].filter(Boolean).join(' · ') || 'Use this lane for smaller urgent work you still want up front.'}</div>
            </div>
            <div>
              <div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:0.6px">Yellow lane</div>
              <div style="font-size:13px;color:var(--text);margin-top:4px">${[todayFocus.priority5, todayFocus.priority6].filter(Boolean).join(' · ') || 'Keep quick wins visible here until they deserve promotion.'}</div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div class="section">
      <div id="cal-section">
        ${renderCalendarHTML(topDeep, topQuick)}
      </div>
    </div>

    <div class="section" id="podcast-dash-section">
      ${renderPodcastDashCard()}
    </div>

    <div class="section">
      <div class="focus-task-board">
        <div class="card focus-lane-card">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;gap:10px;flex-wrap:wrap">
            <div>
              <div class="card-title" style="margin-bottom:0">Today's Focus · ${fmtDate(todayStr)}</div>
              <div class="focus-board-subtitle">Left lane = focus. Right lane = the ranked task pool you can drag from.</div>
            </div>
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
              ${!allSlotsSet ? `<button class="btn btn-ghost" onclick="autoSuggestFocus()" title="Auto-fill open slots with top suggested tasks">⚡ Suggest</button>` : ''}
              <button class="btn btn-sm" onclick="openFocusModal('${todayStr}')">Edit</button>
            </div>
          </div>

          ${!allSlotsSet && suggestions.length ? `
            <div class="suggest-banner">
              <span class="suggest-label">Carl suggests</span>
              <div class="suggest-chips">
                ${suggestions.map(t => `
                  <span class="suggest-chip" title="${t.title} (drag to a slot or click ⚡ Suggest)"
                    draggable="true"
                    ondragstart="onTaskDragStart(event,'${t.id}')"
                    ondragend="onTaskDragEnd(event)">
                    ${t.title}
                  </span>
                `).join('')}
              </div>
            </div>
          ` : ''}

          <div class="focus-lane-groups">
            <div class="focus-lane-group focus-lane-group-frog">
              <div class="focus-lane-group-label">Eat the Frog</div>
              ${[1].map(n => {
                const val = todayFocus['priority' + n];
                const isDone = !!todayFocus['priority' + n + 'Done'];
                const completedAt = todayFocus['priority' + n + 'CompletedAt'];
                return `<div id="focus-slot-${n}"
                  class="focus-slot-row focus-slot-tone-frog${isDone ? ' focus-slot-done' : ''}"
                  ondragover="onFocusSlotDragOver(event,${n})"
                  ondragleave="onFocusSlotDragLeave(${n})"
                  ondrop="onFocusSlotDrop(event,${n})">
                  <span class="focus-slot-num">🐸 Frog</span>
                  <div class="focus-slot-copy">
                    <span class="focus-slot-kicker">Primary task</span>
                    <span class="focus-slot-text${!val ? ' empty' : ''}${isDone ? ' done-text' : ''}">${val || 'Drop the main thing here or use Add Task'}</span>
                  </div>
                  ${isDone
                    ? `<span class="focus-done-stamp">✓ ${fmtTime(completedAt)}</span><button class="btn btn-ghost focus-done-btn" onclick="event.stopPropagation();unmarkFocusDone(${n})" title="Undo">↩</button>`
                    : `<button class="btn btn-ghost focus-slot-action" onclick="event.stopPropagation();openFocusTaskPicker(${n})" title="Add task to this slot">Add Task</button>`}
                  ${val && !isDone ? `<button class="btn btn-ghost focus-done-btn" onclick="event.stopPropagation();markFocusDone(${n})" title="Mark done">✓</button>` : ''}
                </div>`;
              }).join('')}
            </div>

            <div class="focus-lane-group focus-lane-group-green">
              <div class="focus-lane-group-label">Green lane · Priorities 2–4</div>
              ${[2,3,4].map(n => {
                const val = todayFocus['priority' + n];
                const isDone = !!todayFocus['priority' + n + 'Done'];
                const completedAt = todayFocus['priority' + n + 'CompletedAt'];
                return `<div id="focus-slot-${n}"
                  class="focus-slot-row focus-slot-tone-green${isDone ? ' focus-slot-done' : ''}"
                  ondragover="onFocusSlotDragOver(event,${n})"
                  ondragleave="onFocusSlotDragLeave(${n})"
                  ondrop="onFocusSlotDrop(event,${n})">
                  <span class="focus-slot-num">#${n}</span>
                  <div class="focus-slot-copy">
                    <span class="focus-slot-kicker">Green lane</span>
                    <span class="focus-slot-text${!val ? ' empty' : ''}${isDone ? ' done-text' : ''}">${val || 'Drag a smaller urgent task into focus'}</span>
                  </div>
                  ${isDone
                    ? `<span class="focus-done-stamp">✓ ${fmtTime(completedAt)}</span><button class="btn btn-ghost focus-done-btn" onclick="event.stopPropagation();unmarkFocusDone(${n})" title="Undo">↩</button>`
                    : `<button class="btn btn-ghost focus-slot-action" onclick="event.stopPropagation();openFocusTaskPicker(${n})" title="Add task to this slot">Add Task</button>`}
                  ${val && !isDone ? `<button class="btn btn-ghost focus-done-btn" onclick="event.stopPropagation();markFocusDone(${n})" title="Mark done">✓</button>` : ''}
                </div>`;
              }).join('')}
            </div>

            <div class="focus-lane-group focus-lane-group-yellow">
              <div class="focus-lane-group-label">Yellow lane · Priorities 5–10</div>
              ${[5,6,7,8,9,10].map(n => {
                const val = todayFocus['priority' + n];
                const isDone = !!todayFocus['priority' + n + 'Done'];
                const completedAt = todayFocus['priority' + n + 'CompletedAt'];
                return `<div id="focus-slot-${n}"
                  class="focus-slot-row focus-slot-tone-yellow${isDone ? ' focus-slot-done' : ''}"
                  ondragover="onFocusSlotDragOver(event,${n})"
                  ondragleave="onFocusSlotDragLeave(${n})"
                  ondrop="onFocusSlotDrop(event,${n})">
                  <span class="focus-slot-num">#${n}</span>
                  <div class="focus-slot-copy">
                    <span class="focus-slot-kicker">Yellow lane</span>
                    <span class="focus-slot-text${!val ? ' empty' : ''}${isDone ? ' done-text' : ''}">${val || 'Keep visible, then pull forward when needed'}</span>
                  </div>
                  ${isDone
                    ? `<span class="focus-done-stamp">✓ ${fmtTime(completedAt)}</span><button class="btn btn-ghost focus-done-btn" onclick="event.stopPropagation();unmarkFocusDone(${n})" title="Undo">↩</button>`
                    : `<button class="btn btn-ghost focus-slot-action" onclick="event.stopPropagation();openFocusTaskPicker(${n})" title="Add task to this slot">Add Task</button>`}
                  ${val && !isDone ? `<button class="btn btn-ghost focus-done-btn" onclick="event.stopPropagation();markFocusDone(${n})" title="Mark done">✓</button>` : ''}
                </div>`;
              }).join('')}
            </div>
          </div>
        </div>

        <div class="card task-lane-card">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;gap:10px;flex-wrap:wrap">
            <div>
              <div class="card-title" style="margin-bottom:0">All Tasks</div>
              <div class="focus-board-subtitle">Ranked by the existing scoring logic so the next drag target is obvious.</div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end">
              <span class="focus-task-count">${topTasks.length} shown</span>
              <button class="btn btn-ghost btn-sm" onclick="toggleTaskSelectionMode()">${taskSelectionMode ? 'Cancel select' : 'Bulk select'}</button>
            </div>
          </div>
          ${taskSelectionMode ? renderTaskBulkToolbar(topTaskVisibleIds) : ''}
          ${topTasks.map((t, index) => {
            const score = scoreTask(t);
            const isDoneTask = t.status === 'Done';
            return `<div class="task-row focus-task-row${isDoneTask ? ' task-row-done' : ''}" data-id="${t.id}"
              draggable="${!isDoneTask && !taskSelectionMode}"
              ondragstart="${!isDoneTask ? `onTaskDragStart(event,'${t.id}')` : ''}"
              ondragend="onTaskDragEnd(event)">
              ${taskSelectionMode ? renderTaskSelectControl(t.id) : `
                <button class="task-bubble-check${isDoneTask ? ' task-bubble-checked' : ''}" onclick="event.stopPropagation();${isDoneTask ? `quickUndo('${t.id}')` : `quickDone('${t.id}')`}" title="${isDoneTask ? 'Undo' : 'Mark done'}">
                  ${isDoneTask ? '✓' : ''}
                </button>`}
              <span class="task-rank-badge">#${index + 1}</span>
              ${taskSelectionMode ? '' : '<span class="drag-handle" title="Drag to Today\'s Focus">⠿</span>'}
              <span class="score ${scoreClass(score)}">${score}</span>
              <div class="task-row-info">
                <div class="task-row-title${isDoneTask ? ' done-text' : ''}">${t.title}</div>
                <div class="task-row-sub">
                  <span class="${bizClass(t.business)}">${t.business}</span>
                  ${isDoneTask
                    ? ` · <span style="color:var(--accent);font-size:11px">✓ done ${fmtTime(t.completedAt)}</span>`
                    : `${t.dueDate ? ` · Due ${fmtDate(t.dueDate)}${isOverdue(t.dueDate) ? ' <span style="color:var(--red)">OVERDUE</span>' : ''}` : ''}
                       ${t.needsDeepWork ? ' · <span style="color:var(--accent)">Deep Work</span>' : ''}`}
                </div>
              </div>
              <div class="task-row-actions${taskSelectionMode ? ' task-row-actions-hidden' : ''}">
                ${!isDoneTask ? `<button class="btn btn-sm" onclick="addTaskToFocus('${t.id}')" title="Add to Today's Focus">+ Focus</button>` : ''}
                ${!isDoneTask ? `<button class="btn btn-sm" onclick="moveTaskToTop('${t.id}')" title="Move to top">↑ Top</button>` : ''}
                ${isDoneTask ? `<button class="btn btn-sm" onclick="quickUndo('${t.id}')" title="Undo done">↩ Undo</button>` : ''}
              </div>
            </div>`;
          }).join('')}
        </div>
      </div>
    </div>

    ${overdue.length ? `
    <div class="section">
      <div class="card" style="border-color:rgba(248,113,113,0.3)">
        <div class="card-title" style="color:var(--red)">Overdue Tasks</div>
        ${overdue.map(t => `<div class="task-row">
          <span class="dot dot-5"></span>
          <div class="task-row-info">
            <div class="task-row-title">${t.title}</div>
            <div class="task-row-sub"><span class="${bizClass(t.business)}">${t.business}</span> · Was due ${fmtDate(t.dueDate)}</div>
          </div>
          <button class="btn btn-sm btn-danger" onclick="quickDone('${t.id}')">✓ Done</button>
        </div>`).join('')}
      </div>
    </div>` : ''}
  `;
}

// ─── Calendar Rendering ───────────────────────────────────────────────────────

function fmtEventTime(dateTimeStr, dateStr) {
  if (dateStr && !dateTimeStr) return 'All day';
  if (!dateTimeStr) return '';
  const d = new Date(dateTimeStr);
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
}

function isWorkoutEvent(title) {
  return title && title.toLowerCase().includes('block ut');
}

// Find open windows (gaps >= minMinutes) between timed events, bounded 7am-8pm
function findOpenWindows(events, minMinutes = 90) {
  const DAY_START = 7 * 60;  // 7:00 AM in minutes from midnight
  const DAY_END   = 20 * 60; // 8:00 PM

  // Only timed events within the work window
  const timed = events
    .filter(e => e.start && e.start.dateTime)
    .map(e => {
      const s = new Date(e.start.dateTime);
      const en = new Date(e.end.dateTime);
      const sMin = s.getHours() * 60 + s.getMinutes();
      const eMin = en.getHours() * 60 + en.getMinutes();
      return { sMin: Math.max(sMin, DAY_START), eMin: Math.min(eMin, DAY_END), title: e.summary || '' };
    })
    .filter(e => e.eMin > e.sMin && e.sMin < DAY_END && e.eMin > DAY_START)
    .sort((a, b) => a.sMin - b.sMin);

  // Merge overlapping events
  const merged = [];
  for (const e of timed) {
    if (merged.length && e.sMin < merged[merged.length - 1].eMin) {
      merged[merged.length - 1].eMin = Math.max(merged[merged.length - 1].eMin, e.eMin);
    } else {
      merged.push({ ...e });
    }
  }

  // Find gaps
  const windows = [];
  let cursor = DAY_START;
  for (const e of merged) {
    if (e.sMin - cursor >= minMinutes) {
      windows.push({ start: cursor, end: e.sMin });
    }
    cursor = Math.max(cursor, e.eMin);
  }
  if (DAY_END - cursor >= minMinutes) {
    windows.push({ start: cursor, end: DAY_END });
  }
  return windows;
}

function minsToTimeStr(mins) {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const ampm = h < 12 ? 'AM' : 'PM';
  const h12 = h % 12 || 12;
  return `${h12}${m ? ':' + String(m).padStart(2, '0') : ''} ${ampm}`;
}

function renderCalendarHTML(topDeep, topQuick) {
  const status = calendarData ? calendarData.status : null;

  if (!calendarData || calendarData === null) {
    return `<div class="cal-card">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px">
        <div class="card-title" style="margin-bottom:0">Today's Calendar</div>
        <span class="badge badge-gray">Loading...</span>
      </div>
    </div>`;
  }

  if (status === 'no-credentials') {
    return `<div class="cal-card">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px">
        <div class="card-title" style="margin-bottom:0">Today's Calendar</div>
        <span class="badge badge-gray">Setup Required</span>
      </div>
      <div class="cal-notice">
        <span class="cal-notice-icon">📅</span>
        <span>Place your <code>google-credentials.json</code> (OAuth2 client credentials) in the <code>data/</code> folder, then restart the server and click Connect.</span>
      </div>
      <div class="focus-blocks">
        ${renderFallbackBlocks(topDeep, topQuick)}
      </div>
    </div>`;
  }

  if (status === 'needs-auth') {
    return `<div class="cal-card">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px">
        <div class="card-title" style="margin-bottom:0">Today's Calendar</div>
        <span class="badge badge-yellow">Not Connected</span>
      </div>
      <div class="cal-notice" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px">
        <div style="display:flex;align-items:center;gap:8px">
          <span class="cal-notice-icon">📅</span>
          <span>Connect your Google Calendar (<strong>smithcoreyjames</strong> primary) to see today's events.</span>
        </div>
        <button class="btn btn-primary btn-sm" onclick="connectGoogleCalendar()">Connect Google Calendar</button>
      </div>
      <div class="focus-blocks">
        ${renderFallbackBlocks(topDeep, topQuick)}
      </div>
    </div>`;
  }

  if (status === 'error') {
    return `<div class="cal-card">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px">
        <div class="card-title" style="margin-bottom:0">Today's Calendar</div>
        <span class="badge badge-red">Error</span>
      </div>
      <div class="cal-notice">
        <span class="cal-notice-icon">⚠️</span>
        <span>${calendarData.message || 'Calendar error'}</span>
      </div>
      <div class="focus-blocks">
        ${renderFallbackBlocks(topDeep, topQuick)}
      </div>
    </div>`;
  }

  // status === 'ok' - render real events
  const events = calendarData.events || [];
  const workoutEvents = events.filter(e => isWorkoutEvent(e.summary));
  const otherEvents   = events.filter(e => !isWorkoutEvent(e.summary));
  const allDay        = events.filter(e => e.start && e.start.date && !e.start.dateTime);
  const timed         = events.filter(e => e.start && e.start.dateTime);
  const openWindows   = findOpenWindows(events);

  const now = new Date();
  const nowMins = now.getHours() * 60 + now.getMinutes();

  return `<div class="cal-card">
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px">
      <div class="card-title" style="margin-bottom:0">Today's Calendar</div>
      <span class="badge badge-green" style="color:var(--accent)">● Live</span>
    </div>

    ${allDay.length ? `
    <div style="margin-bottom:12px;padding-bottom:12px;border-bottom:1px solid var(--border)">
      <div style="font-size:11px;font-weight:600;letter-spacing:0.5px;color:var(--muted);text-transform:uppercase;margin-bottom:6px">All Day</div>
      ${allDay.map(e => `<div style="font-size:13px;padding:3px 0;">${e.summary || '(No title)'}</div>`).join('')}
    </div>` : ''}

    ${timed.length ? `
    <div style="margin-bottom:14px">
      <div style="font-size:11px;font-weight:600;letter-spacing:0.5px;color:var(--muted);text-transform:uppercase;margin-bottom:8px">Scheduled</div>
      ${timed.map(e => {
        const startMins = e.start.dateTime
          ? (() => { const d = new Date(e.start.dateTime); return d.getHours() * 60 + d.getMinutes(); })()
          : 0;
        const isPast = startMins < nowMins;
        const isWorkout = isWorkoutEvent(e.summary);
        const style = isWorkout
          ? 'border-color:rgba(74,222,128,0.35);background:rgba(74,222,128,0.05);'
          : '';
        return `<div class="cal-event-row${isPast ? ' cal-event-past' : ''}" style="${style}">
          <div class="cal-event-time">${fmtEventTime(e.start.dateTime, e.start.date)}${e.end && e.end.dateTime ? ' - ' + fmtEventTime(e.end.dateTime, e.end.date) : ''}</div>
          <div class="cal-event-title">
            ${isWorkout ? '💪 ' : ''}${e.summary || '(No title)'}
            ${isWorkout ? '<span class="badge badge-green" style="font-size:10px;margin-left:6px">Workout</span>' : ''}
          </div>
        </div>`;
      }).join('')}
    </div>` : events.length === 0 ? `
    <div style="color:var(--muted);font-size:13px;padding:8px 0;margin-bottom:14px">No events scheduled today - open calendar.</div>
    ` : ''}

    ${openWindows.length ? `
    <div style="border-top:1px solid var(--border);padding-top:12px">
      <div style="font-size:11px;font-weight:600;letter-spacing:0.5px;color:var(--muted);text-transform:uppercase;margin-bottom:8px">Open Windows - Potential Deep Work</div>
      <div class="focus-blocks">
        ${openWindows.slice(0, 3).map((w, i) => {
          const dur = Math.round((w.end - w.start));
          const h = Math.floor(dur / 60);
          const m = dur % 60;
          const durStr = h > 0 ? `${h}h${m ? ' ' + m + 'm' : ''}` : `${m}m`;
          return `<div class="focus-block deep">
            <div class="block-time">${minsToTimeStr(w.start)} - ${minsToTimeStr(w.end)} · ${durStr} free</div>
            <div class="block-label">🧠 Deep Work Window</div>
            ${i === 0 && topDeep
              ? `<div class="block-task" title="${topDeep.title}">${topDeep.title}</div>`
              : `<div class="block-placeholder">Open - no conflicts</div>`}
          </div>`;
        }).join('')}
      </div>
    </div>` : timed.length > 0 ? `
    <div style="border-top:1px solid var(--border);padding-top:10px;font-size:12px;color:var(--muted)">
      No large open windows found today - heavily scheduled.
    </div>` : ''}

    ${workoutEvents.length === 0 && openWindows.length > 0 ? `
    <div style="border-top:1px solid var(--border);padding-top:10px;margin-top:4px">
      <div style="font-size:11px;font-weight:600;letter-spacing:0.5px;color:var(--muted);text-transform:uppercase;margin-bottom:6px">No Workout Block Detected</div>
      <div style="font-size:12px;color:var(--muted)">Add a <strong>Block UT</strong> calendar event to designate your workout window.</div>
    </div>` : ''}
  </div>`;
}

function renderFallbackBlocks(topDeep, topQuick) {
  return `
    <div class="focus-block deep">
      <div class="block-time">9:00 - 11:00 AM · Suggested</div>
      <div class="block-label">🧠 Deep Work Block</div>
      ${topDeep
        ? `<div class="block-task" title="${topDeep.title}">${topDeep.title}</div>`
        : `<div class="block-placeholder">No deep work tasks - you're clear</div>`}
    </div>
    <div class="focus-block shallow">
      <div class="block-time">2:00 - 3:30 PM · Suggested</div>
      <div class="block-label">⚡ Quick Wins</div>
      ${topQuick
        ? `<div class="block-task" title="${topQuick.title}">${topQuick.title}</div>`
        : `<div class="block-placeholder">No small tasks queued</div>`}
    </div>`;
}

async function connectGoogleCalendar() {
  const res = await api('GET', '/api/calendar/auth-url');
  if (res.error) {
    alert('Setup required: ' + res.instructions);
    return;
  }
  window.open(res.url, '_blank');
}

window.connectGoogleCalendar = connectGoogleCalendar;

// ─── Task Completion / Undo ───────────────────────────────────────────────────

async function quickDone(id) {
  const task = tasks.find(t => t.id === id);
  const now = new Date().toISOString();

  // Optimistic: update local state + re-render immediately
  if (task) {
    task.status = 'Done';
    task.completedAt = now;
    const todayStr = today();
    const todayFocus = focus.find(f => f.date === todayStr);
    if (todayFocus) {
      for (const n of focusSlotNumbers()) {
        if (todayFocus['priority' + n] === task.title && !todayFocus['priority' + n + 'Done']) {
          todayFocus['priority' + n + 'Done'] = true;
          todayFocus['priority' + n + 'CompletedAt'] = now;
          break;
        }
      }
    }
  }
  navigate();

  // Persist in background
  await api('PUT', `/api/tasks/${id}`, { status: 'Done', completedAt: now });
  if (task) {
    const todayStr = today();
    const todayFocus = focus.find(f => f.date === todayStr);
    if (todayFocus) {
      for (const n of focusSlotNumbers()) {
        if (todayFocus['priority' + n] === task.title && todayFocus['priority' + n + 'Done']) {
          await api('POST', '/api/focus', todayFocus);
          break;
        }
      }
    }
  }
  [tasks, focus] = await Promise.all([api('GET', '/api/tasks'), api('GET', '/api/focus')]);
  navigate();
}

async function quickUndo(id) {
  const task = tasks.find(t => t.id === id);
  const now = new Date().toISOString();

  // Optimistic: update local state + re-render immediately
  if (task) {
    task.status = 'Ready';
    task.completedAt = null;
    const todayStr = today();
    const todayFocus = focus.find(f => f.date === todayStr);
    if (todayFocus) {
      for (const n of focusSlotNumbers()) {
        if (todayFocus['priority' + n] === task.title && todayFocus['priority' + n + 'Done']) {
          todayFocus['priority' + n + 'Done'] = false;
          todayFocus['priority' + n + 'CompletedAt'] = null;
          break;
        }
      }
    }
  }
  navigate();

  // Persist in background
  await api('PUT', `/api/tasks/${id}`, { status: 'Ready', completedAt: null });
  if (task) {
    const todayStr = today();
    const todayFocus = focus.find(f => f.date === todayStr);
    if (todayFocus) {
      for (const n of focusSlotNumbers()) {
        if (todayFocus['priority' + n] === task.title && !todayFocus['priority' + n + 'Done']) {
          await api('POST', '/api/focus', todayFocus);
          break;
        }
      }
    }
  }
  [tasks, focus] = await Promise.all([api('GET', '/api/tasks'), api('GET', '/api/focus')]);
  navigate();
}

async function bulkMarkDone() {
  const ids = getSelectedTaskIds().filter(id => {
    const task = tasks.find(t => t.id === id);
    return task && task.status !== 'Done';
  });
  if (!ids.length) return;

  const now = new Date().toISOString();
  const todayStr = today();
  const todayFocus = focus.find(f => f.date === todayStr);

  const res = await api('POST', '/api/tasks/bulk', { action: 'done', ids });

  if (todayFocus) {
    const selectedTasks = ids
      .map(id => tasks.find(t => t.id === id))
      .filter(Boolean);
    let updatedFocus = { ...todayFocus };
    let focusChanged = false;

    for (const task of selectedTasks) {
      for (const n of focusSlotNumbers()) {
        if (updatedFocus['priority' + n] === task.title && !updatedFocus['priority' + n + 'Done']) {
          updatedFocus['priority' + n + 'Done'] = true;
          updatedFocus['priority' + n + 'CompletedAt'] = now;
          focusChanged = true;
        }
      }
    }

    if (focusChanged) {
      await api('POST', '/api/focus', updatedFocus);
    }
  }

  [tasks, focus] = await Promise.all([
    api('GET', '/api/tasks'),
    api('GET', '/api/focus'),
  ]);
  setTaskSelectionMode(false);
  navigate();

  if (res?.sheetSyncWarning) {
    alert(`Tasks were marked done locally, but Google Sheets sync warned: ${res.sheetSyncWarning}`);
  }
}

async function bulkDeleteTasks() {
  const ids = getSelectedTaskIds();
  if (!ids.length) return;
  const count = ids.length;
  if (!confirm(`Delete ${count} selected task${count === 1 ? '' : 's'}?`)) return;

  const res = await api('POST', '/api/tasks/bulk', { action: 'delete', ids });
  tasks = await api('GET', '/api/tasks');
  setTaskSelectionMode(false);
  navigate();

  if (res?.sheetSyncWarning) {
    alert(`Tasks were deleted locally, but Google Sheets sync warned: ${res.sheetSyncWarning}`);
  }
}

async function markFocusDone(n) {
  const todayStr = today();
  const existing = focus.find(f => f.date === todayStr) || { date: todayStr };
  const now = new Date().toISOString();
  const titleKey = 'priority' + n;
  const title = existing[titleKey];

  // Optimistic: update local state + re-render immediately
  existing['priority' + n + 'Done'] = true;
  existing['priority' + n + 'CompletedAt'] = now;
  const matchingTask = title ? tasks.find(t => t.title === title && t.status !== 'Done') : null;
  if (matchingTask) {
    matchingTask.status = 'Done';
    matchingTask.completedAt = now;
  }
  navigate();

  // Persist in background
  await api('POST', '/api/focus', existing);
  if (matchingTask) {
    await api('PUT', `/api/tasks/${matchingTask.id}`, { status: 'Done', completedAt: now });
  }
  [focus, tasks] = await Promise.all([api('GET', '/api/focus'), api('GET', '/api/tasks')]);
  navigate();
}

async function unmarkFocusDone(n) {
  const todayStr = today();
  const existing = focus.find(f => f.date === todayStr);
  if (!existing) return;
  const title = existing['priority' + n];

  // Optimistic: update local state + re-render immediately
  existing['priority' + n + 'Done'] = false;
  existing['priority' + n + 'CompletedAt'] = null;
  const matchingTask = title ? tasks.find(t => t.title === title && t.status === 'Done') : null;
  if (matchingTask) {
    matchingTask.status = 'Ready';
    matchingTask.completedAt = null;
  }
  navigate();

  // Persist in background
  await api('POST', '/api/focus', existing);
  if (matchingTask) {
    await api('PUT', `/api/tasks/${matchingTask.id}`, { status: 'Ready', completedAt: null });
  }
  [focus, tasks] = await Promise.all([api('GET', '/api/focus'), api('GET', '/api/tasks')]);
  navigate();
}

async function moveTaskToTop(id) {
  const task = tasks.find(t => t.id === id);
  if (!task) return;
  // Optimistic: boost scores locally + re-render immediately
  task.urgency = 5;
  task.importance = 5;
  task.goalAlignment = 5;
  navigate();
  // Persist in background
  await api('PUT', `/api/tasks/${id}`, { urgency: 5, importance: 5, goalAlignment: 5 });
  tasks = await api('GET', '/api/tasks');
  navigate();
}

window.moveTaskToTop   = moveTaskToTop;
window.markFocusDone   = markFocusDone;
window.unmarkFocusDone = unmarkFocusDone;
window.quickDone       = quickDone;
window.quickUndo       = quickUndo;
window.toggleTaskSelectionMode = toggleTaskSelectionMode;
window.toggleTaskSelection = toggleTaskSelection;
window.toggleSelectVisibleTasks = toggleSelectVisibleTasks;
window.bulkMarkDone = bulkMarkDone;
window.bulkDeleteTasks = bulkDeleteTasks;

// ─── Daily Focus ──────────────────────────────────────────────────────────────
function renderFocus() {
  const sorted = [...focus].sort((a, b) => b.date.localeCompare(a.date));
  const todayStr = today();
  const todayEntry = sorted.find(f => f.date === todayStr) || { date: todayStr };

  app().innerHTML = `
    <div class="page-header">
      <div>
        <div class="page-title">Daily Focus</div>
        <div class="page-subtitle">Set your frog and supporting priorities for the day. Drag cards to reorder.</div>
      </div>
      <button class="btn btn-primary" onclick="openFocusModal()">+ New Entry</button>
    </div>

    <div class="section card">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px">
        <div class="card-title" style="margin-bottom:0">Today - ${fmtDate(todayStr)}</div>
        <div style="display:flex;gap:6px">
          <button class="btn btn-ghost" onclick="applySuggestionsToFocus()" title="Fill empty slots with Carl's top picks">⚡ Suggest</button>
          <button class="btn btn-sm" onclick="openFocusModal('${todayStr}')">Edit</button>
        </div>
      </div>

      <div class="focus-priorities">
        ${focusSlotNumbers().map(n => {
          const isFrog = n === 1;
          const val = todayEntry['priority' + n];
          const isDone = !!todayEntry['priority' + n + 'Done'];
          const completedAt = todayEntry['priority' + n + 'CompletedAt'];
          return `<div class="priority-card${isFrog ? ' frog-slot' : ''}${isDone ? ' priority-done' : ''}"
            data-slot="${n}"
            draggable="${!isDone}"
            ondragstart="${!isDone ? `onPriorityDragStart(event,${n})` : ''}"
            ondragover="onPriorityDragOver(event,${n})"
            ondragleave="onPriorityDragLeave(${n})"
            ondrop="${!isDone ? `onPriorityDrop(event,${n})` : ''}">
            <div class="priority-num">
              ${isFrog ? '🐸 Eat the Frog' : 'Priority ' + n}
              ${isDone
                ? `<span class="priority-done-stamp">✓ ${fmtTime(completedAt)}</span>`
                : `<span class="drag-hint">drag to reorder</span>`}
            </div>
            <div class="priority-text ${!val ? 'empty' : ''}${isDone ? ' done-text' : ''}">${val || 'Not set'}</div>
            ${val && !isDone ? `<button class="btn btn-ghost focus-done-btn focus-done-card-btn" onclick="markFocusDone(${n})">Mark Done</button>` : ''}
            ${isDone ? `<button class="btn btn-ghost focus-done-card-btn" style="margin-top:8px;font-size:12px;color:var(--muted)" onclick="unmarkFocusDone(${n})">↩ Undo</button>` : ''}
          </div>`;
        }).join('')}
      </div>

      <div class="focus-meta">
        <div class="meta-card">
          <div class="meta-label workout">Workout Goal</div>
          <div class="meta-text ${!todayEntry.workoutGoal ? 'empty' : ''}">${todayEntry.workoutGoal || 'Not set'}</div>
        </div>
        <div class="meta-card">
          <div class="meta-label risk">Primary Risk</div>
          <div class="meta-text ${!todayEntry.primaryRisk ? 'empty' : ''}">${todayEntry.primaryRisk || 'Not set'}</div>
        </div>
      </div>
    </div>

    <div class="section">
      <div class="card-title" style="margin-bottom:12px">History</div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>🐸 Priority 1</th>
              <th>Priority 2</th>
              <th>Priority 3</th>
              <th>Priority 4</th>
              <th>Priority 5</th>
              <th>Priority 6</th>
              <th>Workout Goal</th>
              <th>Primary Risk</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${sorted.map(f => `
              <tr class="history-row" onclick="openFocusModal('${f.date}')">
                <td><strong>${fmtDate(f.date)}</strong>${f.date === todayStr ? ' <span class="badge badge-blue">Today</span>' : ''}</td>
                <td>${f.priority1 || '<span style="color:var(--muted)">-</span>'}</td>
                <td>${f.priority2 || '<span style="color:var(--muted)">-</span>'}</td>
                <td>${f.priority3 || '<span style="color:var(--muted)">-</span>'}</td>
                <td>${f.priority4 || '<span style="color:var(--muted)">-</span>'}</td>
                <td>${f.priority5 || '<span style="color:var(--muted)">-</span>'}</td>
                <td>${f.priority6 || '<span style="color:var(--muted)">-</span>'}</td>
                <td>${f.workoutGoal || '<span style="color:var(--muted)">-</span>'}</td>
                <td>${f.primaryRisk || '<span style="color:var(--muted)">-</span>'}</td>
                <td><button class="btn btn-sm" onclick="event.stopPropagation();openFocusModal('${f.date}')">Edit</button></td>
              </tr>
            `).join('') || '<tr><td colspan="10" class="empty">No focus entries yet.</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

async function applySuggestionsToFocus() {
  const todayStr = today();
  const existing = focus.find(f => f.date === todayStr) || { date: todayStr };
  const suggestions = suggestPriorities();
  const updated = { ...existing };
  let si = 0;
  for (const n of focusSlotNumbers()) {
    if (!updated['priority' + n] && suggestions[si]) {
      updated['priority' + n] = suggestions[si].title;
      si++;
    }
  }
  await api('POST', '/api/focus', updated);
  focus = await api('GET', '/api/focus');
  renderFocus();
}

function openFocusModal(date) {
  const d = date || today();
  const entry = focus.find(f => f.date === d) || { date: d };
  const suggestions = suggestPriorities();

  showModal('Daily Focus - ' + fmtDate(d), `
    <div class="suggest-row">
      <span class="suggest-row-label">Carl suggests</span>
      ${suggestions.map((t, i) => `
        <button type="button" class="suggest-chip"
          onclick="fillFocusSlot(${i+1}, '${t.title.replace(/'/g, "\\'")}')"
          title="Fill Priority ${i+1} with: ${t.title}">
          #${i+1} ${t.title}
        </button>
      `).join('')}
    </div>
    <form id="focus-form">
      <div class="form-group full" style="margin-bottom:14px">
        <label class="form-label">Date</label>
        <input class="form-input" type="date" name="date" value="${d}" />
      </div>
      <div class="form-grid">
        <div class="form-group">
          <label class="form-label">🐸 Eat the Frog - Priority 1</label>
          <input class="form-input" id="fip1" name="priority1" value="${entry.priority1 || ''}" placeholder="Most important thing today" />
        </div>
        <div class="form-group">
          <label class="form-label">Priority 2</label>
          <input class="form-input" id="fip2" name="priority2" value="${entry.priority2 || ''}" placeholder="Second priority" />
        </div>
        <div class="form-group">
          <label class="form-label">Priority 3</label>
          <input class="form-input" id="fip3" name="priority3" value="${entry.priority3 || ''}" placeholder="Third priority" />
        </div>
        <div class="form-group">
          <label class="form-label">Priority 4</label>
          <input class="form-input" id="fip4" name="priority4" value="${entry.priority4 || ''}" placeholder="Fourth priority" />
        </div>
        <div class="form-group">
          <label class="form-label">Priority 5</label>
          <input class="form-input" id="fip5" name="priority5" value="${entry.priority5 || ''}" placeholder="Fifth priority" />
        </div>
        <div class="form-group">
          <label class="form-label">Priority 6</label>
          <input class="form-input" id="fip6" name="priority6" value="${entry.priority6 || ''}" placeholder="Sixth priority" />
        </div>
        <div class="form-group">
          <label class="form-label">Workout Goal</label>
          <input class="form-input" name="workoutGoal" value="${entry.workoutGoal || ''}" placeholder="e.g. Morning gym" />
        </div>
        <div class="form-group full">
          <label class="form-label">Primary Risk</label>
          <input class="form-input" name="primaryRisk" value="${entry.primaryRisk || ''}" placeholder="What could derail the day?" />
        </div>
      </div>
      <div class="form-actions">
        <button type="button" class="btn" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Save</button>
      </div>
    </form>
  `);
  $('focus-form').onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = Object.fromEntries(fd.entries());
    await api('POST', '/api/focus', payload);
    focus = await api('GET', '/api/focus');
    closeModal();
    renderFocus();
  };
}

function fillFocusSlot(n, title) {
  const el = $('fip' + n);
  if (el) el.value = title;
}

window.fillFocusSlot = fillFocusSlot;
window.applySuggestionsToFocus = applySuggestionsToFocus;
window.autoSuggestFocus = autoSuggestFocus;
window.onTaskDragStart = onTaskDragStart;
window.onTaskDragEnd = onTaskDragEnd;
window.onFocusSlotDragOver = onFocusSlotDragOver;
window.onFocusSlotDragLeave = onFocusSlotDragLeave;
window.onFocusSlotDrop = onFocusSlotDrop;
window.onPriorityDragStart = onPriorityDragStart;
window.onPriorityDragOver = onPriorityDragOver;
window.onPriorityDragLeave = onPriorityDragLeave;
window.onPriorityDrop = onPriorityDrop;
window.openFocusTaskPicker = openFocusTaskPicker;
window.pickFocusTask = pickFocusTask;
window.addTaskToFocus = addTaskToFocus;

// ─── Tasks ───────────────────────────────────────────────────────────────────
function renderTasks() {
  const bizOptions    = [...new Set(tasks.map(t => t.business))].sort();
  const statusOptions = [...new Set(tasks.map(t => t.status))].sort();
  const isMobile = window.innerWidth <= 768;

  let filtered = tasks.filter(t => {
    if (t.status === 'Done') return false;
    if (taskFilters.status && taskFilters.status !== 'active' && taskFilters.status !== 'Done' && t.status !== taskFilters.status) return false;
    if (taskFilters.business && t.business !== taskFilters.business) return false;
    if (taskFilters.deepWork === 'yes' && !t.needsDeepWork) return false;
    if (taskFilters.search) {
      const q = taskFilters.search.toLowerCase();
      if (!t.title.toLowerCase().includes(q) && !t.project.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const doneTasks = tasks.filter(t => t.status === 'Done')
    .sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || ''));

  filtered.sort((a, b) => {
    let va, vb;
    if (taskSort.col === 'score')      { va = scoreTask(a); vb = scoreTask(b); }
    else if (taskSort.col === 'urgency')    { va = a.urgency; vb = b.urgency; }
    else if (taskSort.col === 'importance') { va = a.importance; vb = b.importance; }
    else if (taskSort.col === 'due')        { va = a.dueDate || 'z'; vb = b.dueDate || 'z'; }
    else if (taskSort.col === 'title')      { va = a.title; vb = b.title; }
    else if (taskSort.col === 'business')   { va = a.business; vb = b.business; }
    else { va = a[taskSort.col]; vb = b[taskSort.col]; }
    if (va < vb) return -taskSort.dir;
    if (va > vb) return taskSort.dir;
    return 0;
  });

  function thSort(col, label) {
    const active = taskSort.col === col;
    const arrow  = active ? (taskSort.dir === 1 ? '↑' : '↓') : '↕';
    return `<th class="${active ? 'sorted' : ''}" onclick="setTaskSort('${col}')">${label} <span class="sort-arrow">${arrow}</span></th>`;
  }

  const filteredIds = filtered.map(t => t.id);

  function renderMobileTaskList(items, emptyText) {
    if (!items.length) return `<div class="mobile-task-list-empty">${emptyText}</div>`;
    return `<div class="mobile-task-list">${items.map(t => {
      const score = scoreTask(t);
      const due = fmtDate(t.dueDate);
      const overdue = isOverdue(t.dueDate) && t.status !== 'Done';
      const metaBits = [
        t.business ? `<span class="mobile-task-meta-item ${bizClass(t.business)}">${t.business}</span>` : '',
        t.project ? `<span class="mobile-task-meta-item">${t.project}</span>` : '',
        t.needsDeepWork ? `<span class="mobile-task-meta-item" style="color:var(--accent)">Deep Work</span>` : '',
      ].filter(Boolean).join('<span class="mobile-task-meta-sep">•</span>');
      return `<div class="mobile-task-row ${t.status === 'Done' ? 'mobile-task-row-done' : ''}">
        ${taskSelectionMode ? `<div class="mobile-task-select">${renderTaskSelectControl(t.id)}</div>` : ''}
        <div class="mobile-task-main" onclick="openTaskModal('${t.id}')">
          <div class="mobile-task-topline">
            <span class="mobile-task-id">${t.id}</span>
            <span class="score ${scoreClass(score)}">${score}</span>
            <span class="badge badge-gray">${t.effort}</span>
            ${t.status ? statusBadge(t.status) : ''}
          </div>
          <div class="mobile-task-title">${t.title}</div>
          <div class="mobile-task-meta">${metaBits || `<span class="mobile-task-meta-item">No project details</span>`}</div>
          <div class="mobile-task-bottomline">
            <span class="mobile-task-priority">U${t.urgency} · I${t.importance} · GA${t.goalAlignment}</span>
            <span class="mobile-task-due${overdue ? ' mobile-task-due-overdue' : ''}">${due}</span>
          </div>
        </div>
        <div class="mobile-task-actions${taskSelectionMode ? ' task-row-actions-hidden' : ''}">
          <button class="btn btn-sm" onclick="openTaskModal('${t.id}')">Edit</button>
          ${t.status !== 'Done' ? `<button class="btn btn-sm" onclick="quickDone('${t.id}')" title="Mark done">✓</button>` : ''}
        </div>
      </div>`;
    }).join('')}</div>`;
  }

  app().innerHTML = `
    <div class="page-header">
      <div>
        <div class="page-title">Tasks</div>
        <div class="page-subtitle">${filtered.length} active · ${doneTasks.length} completed</div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">
        <button class="btn btn-ghost" onclick="toggleTaskSelectionMode()">${taskSelectionMode ? 'Cancel select' : 'Bulk select'}</button>
        <button class="btn btn-primary" onclick="openTaskModal()">+ New Task</button>
      </div>
    </div>

    <div class="filters">
      <input class="filter-input" type="text" placeholder="Search tasks..." value="${taskFilters.search}"
        oninput="taskFilters.search=this.value;renderTasks()" />
      <select class="filter-input" onchange="taskFilters.business=this.value;renderTasks()">
        <option value="">All Businesses</option>
        ${bizOptions.map(b => `<option value="${b}" ${taskFilters.business===b?'selected':''}>${b}</option>`).join('')}
      </select>
      <select class="filter-input" onchange="taskFilters.status=this.value;renderTasks()">
        <option value="active" ${taskFilters.status==='active'?'selected':''}>Active Only</option>
        <option value="" ${!taskFilters.status?'selected':''}>All Active</option>
        ${statusOptions.filter(s => s !== 'Done').map(s => `<option value="${s}" ${taskFilters.status===s?'selected':''}>${s}</option>`).join('')}
      </select>
      <select class="filter-input" onchange="taskFilters.deepWork=this.value;renderTasks()">
        <option value="" ${!taskFilters.deepWork?'selected':''}>All Tasks</option>
        <option value="yes" ${taskFilters.deepWork==='yes'?'selected':''}>Deep Work Only</option>
      </select>
    </div>

    ${taskSelectionMode ? renderTaskBulkToolbar(filteredIds) : ''}

    ${isMobile ? renderMobileTaskList(filtered, 'No tasks match.') : `
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            ${taskSelectionMode ? `<th style="width:46px"></th>` : ''}
            <th style="width:36px"></th>
            ${thSort('score','Score')}
            ${thSort('title','Task')}
            ${thSort('business','Business')}
            <th>Project</th>
            ${thSort('urgency','U')}
            ${thSort('importance','I')}
            <th>GA</th>
            <th>Effort</th>
            ${thSort('due','Due')}
            <th>Status</th>
            <th>DW</th>
            <th style="width:80px"></th>
          </tr>
        </thead>
        <tbody>
          ${filtered.map(t => {
            const score = scoreTask(t);
            return `<tr>
              ${taskSelectionMode ? `<td>${renderTaskSelectControl(t.id)}</td>` : ''}
              <td><span class="td-id">${t.id}</span></td>
              <td><span class="score ${scoreClass(score)}">${score}</span></td>
              <td class="td-title">${t.title}</td>
              <td class="${bizClass(t.business)}">${t.business}</td>
              <td style="color:var(--muted);font-size:12px">${t.project}</td>
              <td><span class="dot dot-${t.urgency}"></span>${t.urgency}</td>
              <td>${t.importance}</td>
              <td>${t.goalAlignment}</td>
              <td><span class="badge badge-gray">${t.effort}</span></td>
              <td style="${isOverdue(t.dueDate) ? 'color:var(--red);font-weight:600' : ''}">${fmtDate(t.dueDate)}</td>
              <td>${statusBadge(t.status)}</td>
              <td>${t.needsDeepWork ? '<span style="color:var(--accent)">●</span>' : ''}</td>
              <td style="white-space:nowrap" class="${taskSelectionMode ? 'task-row-actions-hidden' : ''}">
                <button class="btn btn-sm" onclick="openTaskModal('${t.id}')" style="margin-right:4px">Edit</button>
                <button class="btn btn-sm" onclick="quickDone('${t.id}')" title="Mark done" style="padding:4px 8px">✓</button>
              </td>
            </tr>`;
          }).join('') || `<tr><td colspan="${taskSelectionMode ? 14 : 13}" class="empty">No tasks match.</td></tr>`}
        </tbody>
      </table>
    </div>`}

    ${doneTasks.length ? `
    <div style="margin-top:28px">
      <div class="card-title" style="margin-bottom:12px">Completed Tasks <span style="font-size:11px;font-weight:400;color:var(--muted);letter-spacing:0;text-transform:none">- ${doneTasks.length} done</span></div>
      ${isMobile ? renderMobileTaskList(doneTasks, 'No completed tasks yet.') : `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th style="width:36px"></th>
              <th>Task</th>
              <th>Business</th>
              <th>Project</th>
              <th>Completed</th>
              <th style="width:70px"></th>
            </tr>
          </thead>
          <tbody>
            ${doneTasks.map(t => `<tr class="done-row">
              <td><span class="td-id">${t.id}</span></td>
              <td class="td-title">${t.title}</td>
              <td class="${bizClass(t.business)}">${t.business}</td>
              <td style="color:var(--muted);font-size:12px">${t.project}</td>
              <td style="font-size:12px;color:var(--muted)">${fmtCompletedAt(t.completedAt)}</td>
              <td><button class="btn btn-sm" onclick="openTaskModal('${t.id}')">Edit</button></td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>`}
    </div>` : ''}
  `;
}

function setTaskSort(col) {
  if (taskSort.col === col) taskSort.dir *= -1;
  else { taskSort.col = col; taskSort.dir = -1; }
  renderTasks();
}
window.setTaskSort = setTaskSort;

function openTaskModal(id) {
  const t = id ? tasks.find(x => x.id === id) : {};
  const isNew = !id;
  const bizOptions  = [...new Set([...tasks.map(x => x.business), 'Mighty Paw / Unybrands','Invested Alliance','Untethered','Family / Personal','Home','Systems',...(t.business ? [t.business] : [])])].sort();
  const projOptions = [...new Set([...tasks.map(x => x.project), ...(t.project ? [t.project] : [])])].sort();

  showModal(isNew ? 'New Task' : 'Edit Task', `
    <form id="task-form">
      <div class="form-grid">
        <div class="form-group full">
          <label class="form-label">Title</label>
          <input class="form-input" name="title" value="${t.title || ''}" required placeholder="Task description" />
        </div>
        <div class="form-group">
          <label class="form-label">Business</label>
          <input class="form-input" name="business" list="biz-list" value="${t.business || ''}" placeholder="Business area" />
          <datalist id="biz-list">${bizOptions.map(b => `<option value="${b}">`).join('')}</datalist>
        </div>
        <div class="form-group">
          <label class="form-label">Project</label>
          <input class="form-input" name="project" list="proj-list" value="${t.project || ''}" placeholder="Project name" />
          <datalist id="proj-list">${projOptions.map(p => `<option value="${p}">`).join('')}</datalist>
        </div>
        <div class="form-group">
          <label class="form-label">Urgency (1-5)</label>
          <input class="form-input" type="number" name="urgency" min="1" max="5" value="${t.urgency ?? 3}" required />
        </div>
        <div class="form-group">
          <label class="form-label">Importance (1-5)</label>
          <input class="form-input" type="number" name="importance" min="1" max="5" value="${t.importance ?? 3}" required />
        </div>
        <div class="form-group">
          <label class="form-label">Goal Alignment (1-5)</label>
          <input class="form-input" type="number" name="goalAlignment" min="1" max="5" value="${t.goalAlignment ?? 3}" required />
        </div>
        <div class="form-group">
          <label class="form-label">Effort</label>
          <select class="form-select" name="effort">
            <option value="S" ${t.effort==='S'?'selected':''}>S - Small</option>
            <option value="M" ${t.effort==='M'||!t.effort?'selected':''}>M - Medium</option>
            <option value="L" ${t.effort==='L'?'selected':''}>L - Large</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">Due Date</label>
          <input class="form-input" type="date" name="dueDate" value="${t.dueDate || ''}" />
        </div>
        <div class="form-group">
          <label class="form-label">Status</label>
          <select class="form-select" name="status">
            ${['Ready','In Progress','Waiting','Done'].map(s => `<option value="${s}" ${t.status===s?'selected':''}>${s}</option>`).join('')}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">Flags</label>
          <div style="display:flex;gap:16px;margin-top:4px">
            <label class="checkbox-wrap"><input type="checkbox" name="needsDeepWork" ${t.needsDeepWork?'checked':''}/> Deep Work</label>
            <label class="checkbox-wrap"><input type="checkbox" name="delegatable" ${t.delegatable?'checked':''}/> Delegatable</label>
          </div>
        </div>
      </div>
      <div class="form-actions">
        ${!isNew ? `<button type="button" class="btn btn-danger" onclick="deleteTask('${t.id}')">Delete</button>` : ''}
        <button type="button" class="btn" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">${isNew ? 'Create' : 'Save'}</button>
      </div>
    </form>
  `);

  $('task-form').onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = {
      title:         fd.get('title'),
      business:      fd.get('business'),
      project:       fd.get('project'),
      urgency:       parseInt(fd.get('urgency')),
      importance:    parseInt(fd.get('importance')),
      goalAlignment: parseInt(fd.get('goalAlignment')),
      effort:        fd.get('effort'),
      dueDate:       fd.get('dueDate'),
      status:        fd.get('status'),
      needsDeepWork: fd.get('needsDeepWork') === 'on',
      delegatable:   fd.get('delegatable') === 'on',
    };
    if (isNew) {
      await api('POST', '/api/tasks', payload);
    } else {
      await api('PUT', `/api/tasks/${t.id}`, payload);
    }
    tasks = await api('GET', '/api/tasks');
    closeModal();
    renderTasks();
  };
}

async function deleteTask(id) {
  if (!confirm('Delete this task?')) return;
  await api('DELETE', `/api/tasks/${id}`);
  tasks = tasks.filter(t => t.id !== id);
  closeModal();
  renderTasks();
}

window.deleteTask = deleteTask;

// ─── Projects ────────────────────────────────────────────────────────────────
function renderProjects() {
  const priorityOrder = { High: 0, Medium: 1, Low: 2 };
  const active = projects.filter(p => p.status !== 'Done').sort((a, b) => (priorityOrder[a.priority] ?? 9) - (priorityOrder[b.priority] ?? 9));
  const done = projects.filter(p => p.status === 'Done').sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || ''));

  app().innerHTML = `
    <div class="page-header">
      <div>
        <div class="page-title">Projects</div>
        <div class="page-subtitle">${active.length} active · ${done.length} completed</div>
      </div>
      <button class="btn btn-primary" onclick="openProjectModal()">+ New Project</button>
    </div>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Project</th>
            <th>Business</th>
            <th>Goal</th>
            <th>Priority</th>
            <th>Open Tasks</th>
            <th>Notes</th>
            <th style="width:140px"></th>
          </tr>
        </thead>
        <tbody>
          ${active.map(p => {
            const openTasks = tasks.filter(t => t.project === p.name && t.status !== 'Done').length;
            return `<tr>
              <td><strong>${p.name}</strong></td>
              <td class="${bizClass(p.business)}">${p.business}</td>
              <td style="font-size:13px;color:var(--muted);max-width:280px">${p.goal}</td>
              <td>${priorityBadge(p.priority)}</td>
              <td>${openTasks > 0 ? `<span style="font-weight:600">${openTasks}</span>` : '<span style="color:var(--muted)">0</span>'}</td>
              <td style="font-size:12px;color:var(--muted);max-width:200px">${p.notes || '-'}</td>
              <td style="display:flex;gap:4px">
                <button class="btn btn-sm" onclick="markProjectDone('${encodeURIComponent(p.name)}')">Done</button>
                <button class="btn btn-sm" onclick="openProjectModal('${encodeURIComponent(p.name)}')">Edit</button>
              </td>
            </tr>`;
          }).join('') || '<tr><td colspan="7" class="empty">No active projects.</td></tr>'}
        </tbody>
      </table>
    </div>

    ${done.length ? `
    <div style="margin-top:32px">
      <div class="page-subtitle" style="margin-bottom:12px;font-weight:600;color:var(--muted)">Completed Projects</div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Project</th>
              <th>Business</th>
              <th>Goal</th>
              <th>Completed</th>
              <th style="width:140px"></th>
            </tr>
          </thead>
          <tbody>
            ${done.map(p => {
              const completedDate = p.completedAt ? new Date(p.completedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '-';
              return `<tr style="opacity:0.7">
                <td><strong>${p.name}</strong></td>
                <td class="${bizClass(p.business)}">${p.business}</td>
                <td style="font-size:13px;color:var(--muted);max-width:280px">${p.goal}</td>
                <td style="font-size:12px;color:var(--muted)">${completedDate}</td>
                <td style="display:flex;gap:4px">
                  <button class="btn btn-sm" onclick="reopenProject('${encodeURIComponent(p.name)}')">Reopen</button>
                  <button class="btn btn-sm" onclick="openProjectModal('${encodeURIComponent(p.name)}')">Edit</button>
                </td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
    ` : ''}
  `;
}

async function markProjectDone(encodedName) {
  const name = decodeURIComponent(encodedName);
  await api('PUT', `/api/projects/${encodedName}`, { status: 'Done', completedAt: new Date().toISOString() });
  projects = await api('GET', '/api/projects');
  renderProjects();
}

async function reopenProject(encodedName) {
  const name = decodeURIComponent(encodedName);
  await api('PUT', `/api/projects/${encodedName}`, { status: 'Active', completedAt: null });
  projects = await api('GET', '/api/projects');
  renderProjects();
}

window.markProjectDone = markProjectDone;
window.reopenProject   = reopenProject;

function openProjectModal(encodedName) {
  const name = encodedName ? decodeURIComponent(encodedName) : null;
  const p = name ? projects.find(x => x.name === name) : {};
  const isNew = !name;
  const bizOptions = [...new Set([...projects.map(x => x.business), 'Mighty Paw / Unybrands','Invested Alliance','Untethered','Family / Personal','Home','Systems','Personal Growth','Planning',...(p.business ? [p.business] : [])])].sort();

  showModal(isNew ? 'New Project' : 'Edit Project', `
    <form id="project-form">
      <div class="form-grid">
        <div class="form-group full">
          <label class="form-label">Project Name</label>
          <input class="form-input" name="name" value="${p.name || ''}" required placeholder="Project name" ${!isNew ? 'readonly' : ''} />
        </div>
        <div class="form-group">
          <label class="form-label">Business</label>
          <input class="form-input" name="business" list="pbiz-list" value="${p.business || ''}" placeholder="Business area" />
          <datalist id="pbiz-list">${bizOptions.map(b => `<option value="${b}">`).join('')}</datalist>
        </div>
        <div class="form-group">
          <label class="form-label">Priority</label>
          <select class="form-select" name="priority">
            ${['High','Medium','Low'].map(v => `<option value="${v}" ${p.priority===v?'selected':''}>${v}</option>`).join('')}
          </select>
        </div>
        <div class="form-group full">
          <label class="form-label">Goal</label>
          <input class="form-input" name="goal" value="${p.goal || ''}" placeholder="What does success look like?" />
        </div>
        <div class="form-group full">
          <label class="form-label">Notes</label>
          <textarea class="form-textarea" name="notes">${p.notes || ''}</textarea>
        </div>
      </div>
      <div class="form-actions">
        ${!isNew ? `<button type="button" class="btn btn-danger" onclick="deleteProject('${encodeURIComponent(p.name)}')">Delete</button>` : ''}
        <button type="button" class="btn" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">${isNew ? 'Create' : 'Save'}</button>
      </div>
    </form>
  `);

  $('project-form').onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = {
      name:     fd.get('name'),
      business: fd.get('business'),
      priority: fd.get('priority'),
      goal:     fd.get('goal'),
      notes:    fd.get('notes'),
    };
    if (isNew) {
      await api('POST', '/api/projects', payload);
    } else {
      await api('PUT', `/api/projects/${encodeURIComponent(name)}`, payload);
    }
    projects = await api('GET', '/api/projects');
    closeModal();
    renderProjects();
  };
}

async function deleteProject(encodedName) {
  const name = decodeURIComponent(encodedName);
  if (!confirm(`Delete project "${name}"?`)) return;
  await api('DELETE', `/api/projects/${encodedName}`);
  projects = projects.filter(p => p.name !== name);
  closeModal();
  renderProjects();
}

window.deleteProject    = deleteProject;
window.openTaskModal    = openTaskModal;
window.openProjectModal = openProjectModal;
window.openFocusModal   = openFocusModal;

function renderBriefs() {
  const sorted = [...briefs].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  app().innerHTML = `
    <div class="page-header">
      <div>
        <div class="page-title">Briefs</div>
        <div class="page-subtitle">Archive of daily operating briefs</div>
      </div>
      <button class="btn btn-primary" onclick="refreshTodayBrief()">Refresh Today's Brief</button>
    </div>

    <div class="briefs-archive">
      ${sorted.length ? sorted.map(brief => renderBriefCard(brief, false)).join('') : '<div class="card"><div class="empty">No briefs saved yet.</div></div>'}
    </div>`;
}

async function refreshTodayBrief() {
  await ensureTodayBrief();
  if (location.hash === '#briefs') renderBriefs();
  else renderDashboard();
}

window.refreshTodayBrief = refreshTodayBrief;

// ─── Modal ───────────────────────────────────────────────────────────────────
function showModal(title, body) {
  $('modal-title').textContent = title;
  $('modal-body').innerHTML = body;
  $('modal-overlay').classList.remove('hidden');
}

function closeModal() {
  $('modal-overlay').classList.add('hidden');
  $('modal-body').innerHTML = '';
}

window.closeModal = closeModal;

$('modal-overlay').addEventListener('click', e => {
  if (e.target === $('modal-overlay')) closeModal();
});

// ─── Workout Tracker ──────────────────────────────────────────────────────────

const WORKOUT_CYCLE = ['back-bis', 'shoulders', 'chest-tris'];
const WORKOUT_LABELS = {
  'chest-tris': 'Chest / Tris',
  'back-bis':   "Back / Bi's",
  'shoulders':  'Shoulders',
};
const WORKOUT_TAGS = {
  'chest-tris': 'C/T',
  'back-bis':   'B/B',
  'shoulders':  'SH',
};
const WORKOUT_BUBBLE_CLASS = {
  'chest-tris': 'wo-done-ct',
  'back-bis':   'wo-done-bb',
  'shoulders':  'wo-done-sh',
};
const WORKOUT_PICK_CLASS = {
  'chest-tris': 'wo-pick-ct',
  'back-bis':   'wo-pick-bb',
  'shoulders':  'wo-pick-sh',
};
const WORKOUT_SWATCH_CLASS = {
  'chest-tris': 'wo-swatch-ct',
  'back-bis':   'wo-swatch-bb',
  'shoulders':  'wo-swatch-sh',
};

let wtMonthOffset = 0; // 0 = current month, -1 = previous, etc.

function woGetEntry(date) {
  return workouts.find(w => w.date === date) || null;
}

function woGetNextWorkout() {
  const completed = workouts
    .filter(w => w.status === 'completed' && w.workoutType)
    .sort((a, b) => b.date.localeCompare(a.date));
  if (!completed.length) return WORKOUT_CYCLE[0];
  const lastType = completed[0].workoutType;
  const idx = WORKOUT_CYCLE.indexOf(lastType);
  return WORKOUT_CYCLE[(idx + 1) % WORKOUT_CYCLE.length];
}

function woGetStreak() {
  const entries = workouts
    .filter(w => w.date <= today() && (w.status === 'completed' || w.status === 'missed'))
    .sort((a, b) => b.date.localeCompare(a.date));
  let streak = 0;
  for (const e of entries) {
    if (e.status === 'completed') streak++;
    else break;
  }
  return streak;
}

function woGetWeekStats() {
  const todayStr = today();
  const d = new Date(todayStr + 'T00:00:00');
  const dayOfWeek = d.getDay(); // 0=Sun
  const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = new Date(d);
  monday.setDate(d.getDate() + mondayOffset);

  let completed = 0, missed = 0;
  for (let i = 0; i < 7; i++) {
    const dd = new Date(monday);
    dd.setDate(monday.getDate() + i);
    const ds = dd.getFullYear() + '-' + String(dd.getMonth() + 1).padStart(2, '0') + '-' + String(dd.getDate()).padStart(2, '0');
    if (ds > todayStr) break;
    const entry = woGetEntry(ds);
    if (entry && entry.status === 'completed') completed++;
    else if (entry && entry.status === 'missed') missed++;
  }
  return { completed, missed };
}

function woGetMonthStats(year, month) {
  const prefix = `${year}-${String(month + 1).padStart(2, '0')}`;
  let completed = 0, missed = 0;
  workouts.filter(w => w.date.startsWith(prefix)).forEach(w => {
    if (w.status === 'completed') completed++;
    else if (w.status === 'missed') missed++;
  });
  return { completed, missed };
}

function woBubble(dateStr, size) {
  const todayStr = today();
  const entry = woGetEntry(dateStr);
  const isToday = dateStr === todayStr;
  const isFuture = dateStr > todayStr;
  const sizeClass = size === 'sm' ? 'wo-bubble-md' : 'wo-bubble-lg';
  const numClass  = size === 'sm' ? 'wo-day-num-sm' : 'wo-day-num';
  const tagClass  = size === 'sm' ? 'wo-tag-sm' : 'wo-tag';
  const iconClass = size === 'sm' ? 'wo-icon-sm' : 'wo-icon';
  const xClass    = size === 'sm' ? 'wo-x-sm' : 'wo-x';

  if (entry && entry.status === 'completed' && entry.workoutType) {
    const bc = WORKOUT_BUBBLE_CLASS[entry.workoutType] || 'wo-done-ct';
    const tag = WORKOUT_TAGS[entry.workoutType] || '';
    return `<div class="wo-bubble ${sizeClass} ${bc}" onclick="woOpenPicker('${dateStr}')" title="${WORKOUT_LABELS[entry.workoutType]}">
      <span class="${iconClass}">🏋️</span>
      <span class="${tagClass}">${tag}</span>
    </div>`;
  }

  if (entry && entry.status === 'missed') {
    return `<div class="wo-bubble ${sizeClass} wo-missed" onclick="woOpenPicker('${dateStr}')" title="Missed">
      <span class="${xClass}">✕</span>
    </div>`;
  }

  // Future or unset
  const todayRing = isToday ? ' wo-today-ring' : '';
  const dayNum = parseInt(dateStr.slice(8), 10);
  return `<div class="wo-bubble ${sizeClass} wo-future${todayRing}" onclick="woOpenPicker('${dateStr}')" title="${dateStr}">
    <span class="${numClass}">${dayNum}</span>
  </div>`;
}

function woRenderWeekly() {
  const todayStr = today();
  const d = new Date(todayStr + 'T00:00:00');
  const dayOfWeek = d.getDay(); // 0=Sun
  const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = new Date(d);
  monday.setDate(d.getDate() + mondayOffset);
  const days = [];
  for (let i = 0; i < 7; i++) {
    const dd = new Date(monday);
    dd.setDate(monday.getDate() + i);
    days.push(
      dd.getFullYear() + '-' +
      String(dd.getMonth() + 1).padStart(2, '0') + '-' +
      String(dd.getDate()).padStart(2, '0')
    );
  }

  const DOW = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  const nextWorkout = woGetNextWorkout();

  // Find first day that could show "next" - today if not yet set, else tomorrow
  const todayEntry = woGetEntry(todayStr);
  const nextDay = (!todayEntry || !todayEntry.status) ? todayStr : null;

  return `
    <div class="wo-week-strip">
      ${days.map(ds => {
        const d = new Date(ds + 'T00:00:00');
        const dowLabel = DOW[d.getDay()];
        const dayNum = d.getDate();
        const isToday = ds === todayStr;
        const showNext = ds === nextDay;
        return `
          <div class="wo-week-day">
            <div class="wo-week-label${isToday ? ' wo-label-today' : ''}">${dowLabel}</div>
            ${woBubble(ds, 'lg')}
            <div class="wo-week-date">${dayNum}</div>
            ${showNext ? `<div class="wo-next-dot" title="Next: ${WORKOUT_LABELS[nextWorkout]}"></div>` : ''}
          </div>`;
      }).join('')}
    </div>`;
}

function woRenderMonthly() {
  const todayStr = today();
  const now = new Date(todayStr + 'T00:00:00');
  const targetYear  = now.getFullYear();
  const targetMonth = now.getMonth() + wtMonthOffset; // may go negative/overflow, Date handles it
  const target = new Date(targetYear, targetMonth, 1);
  const yr = target.getFullYear();
  const mo = target.getMonth(); // 0-based

  const monthName = target.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const stats = woGetMonthStats(yr, mo);

  // Build day grid
  const firstDow = new Date(yr, mo, 1).getDay(); // 0=Sun
  const daysInMonth = new Date(yr, mo + 1, 0).getDate();
  const DOW_LABELS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

  let cells = '';

  // Leading empty cells
  for (let i = 0; i < firstDow; i++) {
    cells += `<div class="wo-empty-cell"></div>`;
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const ds = `${yr}-${String(mo + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const isToday = ds === todayStr;
    cells += `
      <div class="wo-month-cell">
        <div class="wo-month-date-label${isToday ? ' wo-label-today' : ''}">${d}</div>
        ${woBubble(ds, 'sm')}
      </div>`;
  }

  return `
    <div class="wo-month-header">
      <div class="wo-month-title">${monthName}</div>
      <div class="wo-month-nav">
        <button class="wo-month-nav-btn" onclick="woNavMonth(-1)">‹</button>
        ${wtMonthOffset !== 0 ? `<button class="wo-month-nav-btn" onclick="woNavMonth(0)" title="Back to current month">Today</button>` : ''}
        <button class="wo-month-nav-btn" onclick="woNavMonth(1)">›</button>
      </div>
    </div>
    <div style="font-size:12px;color:var(--muted);margin-bottom:12px">
      ${stats.completed} workout${stats.completed !== 1 ? 's' : ''} completed · ${stats.missed} missed
    </div>
    <div class="wo-grid-dow">
      ${DOW_LABELS.map(l => `<div class="wo-dow-label">${l}</div>`).join('')}
    </div>
    <div class="wo-month-grid">${cells}</div>`;
}

function renderWorkout() {
  const todayStr = today();
  const nextWorkout = woGetNextWorkout();
  const streak = woGetStreak();
  const weekStats = woGetWeekStats();

  const now = new Date(todayStr + 'T00:00:00');
  const targetMonth = now.getMonth() + wtMonthOffset;
  const target = new Date(now.getFullYear(), targetMonth, 1);
  const monthStats = woGetMonthStats(target.getFullYear(), target.getMonth());

  const cycleDisplay = WORKOUT_CYCLE.map((wt, i) => {
    const isNext = wt === nextWorkout;
    const tag = WORKOUT_TAGS[wt];
    return `<span style="color:${isNext ? 'var(--text)' : 'var(--muted)'};font-weight:${isNext ? '700' : '400'}">${tag}</span>`;
  }).join('<span class="wo-next-arrow"> → </span>');

  app().innerHTML = `
    <div class="page-header">
      <div>
        <div class="page-title">Workout Tracker</div>
        <div class="page-subtitle">${cycleDisplay}</div>
      </div>
    </div>

    <div class="wo-next-banner">
      <div class="wo-next-label">Next Workout</div>
      <div class="wo-next-type">
        🏋️ ${WORKOUT_LABELS[nextWorkout]}
        ${(() => {
          const colors = {
            'chest-tris': { bg: 'rgba(34,197,94,0.18)', color: '#22c55e' },
            'back-bis':   { bg: 'rgba(96,165,250,0.18)', color: '#60a5fa' },
            'shoulders':  { bg: 'rgba(251,146,60,0.18)', color: '#fb923c' },
          };
          const c = colors[nextWorkout] || colors['chest-tris'];
          return `<span class="wo-next-tag" style="background:${c.bg};color:${c.color}">${WORKOUT_TAGS[nextWorkout]}</span>`;
        })()}
      </div>
    </div>

    <div class="grid-3 section">
      <div class="stat-card">
        <div class="stat-value" style="color:var(--accent)">${weekStats.completed}</div>
        <div class="stat-label">This Week</div>
      </div>
      <div class="stat-card">
        <div class="stat-value" style="color:var(--accent)">${monthStats.completed}</div>
        <div class="stat-label">This Month</div>
      </div>
      <div class="stat-card">
        <div class="stat-value" style="color:${streak > 0 ? 'var(--green)' : 'var(--muted)'}">${streak}</div>
        <div class="stat-label">Streak 🔥</div>
      </div>
    </div>

    <div class="card section">
      <div class="card-title">This Week</div>
      ${woRenderWeekly()}
    </div>

    <div class="card section" id="wo-month-card">
      ${woRenderMonthly()}
    </div>`;
}

function woNavMonth(delta) {
  if (delta === 0) {
    wtMonthOffset = 0;
  } else {
    wtMonthOffset += delta;
  }
  const card = $('wo-month-card');
  if (card) card.innerHTML = woRenderMonthly();
}

function woOpenPicker(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  const todayStr = today();
  const isFuture = dateStr > todayStr;
  if (isFuture) return;

  const entry = woGetEntry(dateStr);
  const label = d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  const wtColors = {
    'chest-tris': { bg: 'rgba(34,197,94,0.18)', color: '#22c55e' },
    'back-bis':   { bg: 'rgba(96,165,250,0.18)', color: '#60a5fa' },
    'shoulders':  { bg: 'rgba(251,146,60,0.18)', color: '#fb923c' },
  };
  const currentTag = entry && entry.workoutType && wtColors[entry.workoutType]
    ? (() => {
        const c = wtColors[entry.workoutType];
        return `<span style="display:inline-block;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:700;background:${c.bg};color:${c.color};margin-left:8px">${WORKOUT_TAGS[entry.workoutType]}</span>`;
      })()
    : '';

  showModal(`Log Workout${currentTag}`, `
    <div class="wo-picker-date">${label}</div>
    <div class="wo-picker-actions">
      ${WORKOUT_CYCLE.map(wt => `
        <button class="wo-pick-btn ${WORKOUT_PICK_CLASS[wt]}" onclick="woSetCompleted('${dateStr}','${wt}')">
          <span class="wo-pick-swatch ${WORKOUT_SWATCH_CLASS[wt]}"></span>
          ${WORKOUT_LABELS[wt]}
        </button>`).join('')}
      <button class="wo-pick-btn wo-pick-miss" onclick="woSetMissed('${dateStr}')">
        <span class="wo-pick-swatch wo-swatch-miss"></span>
        Missed
      </button>
      ${entry && entry.status ? `
        <button class="wo-pick-btn wo-pick-clear" onclick="woClear('${dateStr}')">
          ↺ Clear / Reset
        </button>` : ''}
    </div>`);
}

async function woSetCompleted(dateStr, workoutType) {
  const now = new Date().toISOString();
  const entry = {
    date: dateStr,
    status: 'completed',
    workoutType,
    completedAt: now,
    notes: '',
  };
  await api('POST', '/api/workouts', entry);
  workouts = await api('GET', '/api/workouts');
  closeModal();
  renderWorkout();
}

async function woSetMissed(dateStr) {
  const entry = {
    date: dateStr,
    status: 'missed',
    workoutType: null,
    completedAt: null,
    notes: '',
  };
  await api('POST', '/api/workouts', entry);
  workouts = await api('GET', '/api/workouts');
  closeModal();
  renderWorkout();
}

async function woClear(dateStr) {
  await api('DELETE', `/api/workouts/${dateStr}`);
  workouts = await api('GET', '/api/workouts');
  closeModal();
  renderWorkout();
}

window.woNavMonth    = woNavMonth;
window.woOpenPicker  = woOpenPicker;
window.woSetCompleted = woSetCompleted;
window.woSetMissed   = woSetMissed;
window.woClear       = woClear;

// ─── Boot ────────────────────────────────────────────────────────────────────
(async () => {
  await loadAll();
  taskFilters.status = 'active';
  await ensureTodayBrief();
  navigate();

  // Load calendar async - update the section once data arrives
  async function refreshCalendarSection() {
    await loadCalendar();
    try { await ensureTodayBrief(); } catch (e) { console.warn('Brief update after calendar load failed:', e); }
    if (location.hash === '#dashboard' || !location.hash) {
      // Preserve podcast audio state across re-renders
      const existingAudio = document.querySelector('.podcast-audio');
      const audioState = existingAudio && !existingAudio.paused ? {
        src: existingAudio.src,
        currentTime: existingAudio.currentTime,
        playing: true,
        volume: existingAudio.volume
      } : existingAudio ? {
        src: existingAudio.src,
        currentTime: existingAudio.currentTime,
        playing: false,
        volume: existingAudio.volume
      } : null;

      renderDashboard();

      // Restore podcast audio state after re-render
      if (audioState && audioState.currentTime > 0) {
        const newAudio = document.querySelector('.podcast-audio');
        if (newAudio && newAudio.src === audioState.src) {
          newAudio.currentTime = audioState.currentTime;
          newAudio.volume = audioState.volume;
          if (audioState.playing) newAudio.play().catch(() => {});
        }
      }
    } else if (location.hash === '#briefs') {
      renderBriefs();
    }
    const calSection = $('cal-section');
    if (calSection && (location.hash === '#dashboard' || !location.hash)) {
      const topDeep  = tasks.filter(t => t.needsDeepWork && t.status !== 'Done')
                            .sort((a, b) => suggestScore(b) - suggestScore(a))[0];
      const topQuick = tasks.filter(t => t.effort === 'S' && !t.needsDeepWork && t.status !== 'Done')
                            .sort((a, b) => suggestScore(b) - suggestScore(a))[0];
      calSection.innerHTML = renderCalendarHTML(topDeep, topQuick);
    }
  }
  refreshCalendarSection();

  // Auto-refresh calendar every 5 minutes
  setInterval(refreshCalendarSection, 5 * 60 * 1000);

  // Load weather + news async - patch sections in place
  Promise.all([loadWeather(), loadNews()]).then(() => {
    if (location.hash === '#dashboard' || !location.hash) {
      const ws = $('weather-section');
      const ns = $('news-section');
      if (ws) ws.innerHTML = renderWeatherCard();
      if (ns) ns.innerHTML = renderNewsCard();
    }
  });
})();
