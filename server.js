require('dotenv').config();
const express = require('express');
const session = require('express-session');
const fs = require('fs');
const path = require('path');
const https = require('https');
const { google } = require('googleapis');
const { spawnSync, execFile } = require('child_process');
const cron = require('node-cron');

const app = express();
const PORT = 3737;
const DATA_DIR = path.join(__dirname, 'data');
const WORKSPACE_DIR = path.resolve(__dirname, '..');
const GSHEET_WRITER = path.join(WORKSPACE_DIR, 'daily-os', 'scripts', 'write_gsheet.js');
const SPREADSHEET_ID = process.env.DAILY_OS_SPREADSHEET_ID || '1lB96VTeRrJ2XzLH58cp54I37HWRAnvMccKzv1WKzKLA';

const CREDS_FILE  = path.join(DATA_DIR, 'google-credentials.json');
const TOKEN_FILE  = path.join(DATA_DIR, 'google-token.json');
const REDIRECT_URI = `http://localhost:${PORT}/api/calendar/callback`;
const OUTLOOK_CAL_FILE = path.join(WORKSPACE_DIR, 'data', 'outlook-calendar.json');

// Subjects to always filter out of Outlook calendar
const OUTLOOK_IGNORE = ['Devin x Eliot TB'];

// ─── Warn if critical env vars are missing ────────────────────────────────────
if (!process.env.APP_PASSWORD) {
  console.warn('\n⚠️  WARNING: APP_PASSWORD is not set in .env — the app will reject all logins.\n');
}
if (!process.env.SESSION_SECRET) {
  console.warn('⚠️  WARNING: SESSION_SECRET is not set — using insecure default. Set it in .env.\n');
}
if (!process.env.ANTHROPIC_API_KEY) {
  console.warn('⚠️  WARNING: ANTHROPIC_API_KEY is not set — podcast script generation will fail.\n');
}
if (!process.env.ELEVENLABS_API_KEY) {
  console.warn('⚠️  WARNING: ELEVENLABS_API_KEY is not set — podcast audio will be skipped (script only).\n');
}

// ─── Middleware ───────────────────────────────────────────────────────────────
app.use(express.json());

app.use(session({
  secret: process.env.SESSION_SECRET || 'daily-os-insecure-default',
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  },
}));

app.use((req, res, next) => {
  const token = req.headers['x-internal-token'] || req.headers['x-automation-token'] || '';
  if ((process.env.DAILY_OS_AUTOMATION_TOKEN || 'corey-daily-os-automation-2026') === token) {
    req.session.authenticated = true;
    req.session.automation = true;
  }
  next();
});

// ─── Auth helpers ─────────────────────────────────────────────────────────────
const AUTOMATION_TOKEN = process.env.DAILY_OS_AUTOMATION_TOKEN || 'corey-daily-os-automation-2026';

function isAutomationRequest(req) {
  const token = req.headers['x-internal-token'] || req.headers['x-automation-token'] || '';
  return !!AUTOMATION_TOKEN && token === AUTOMATION_TOKEN;
}

function isAuthenticated(req) {
  return req.session && req.session.authenticated === true;
}

function requireAuth(req, res, next) {
  if (isAuthenticated(req) || isAutomationRequest(req)) return next();
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Unauthorized' });
  return res.redirect('/login');
}

// ─── Public routes (no auth required) ────────────────────────────────────────

// Redirect logged-in users away from login page
app.get('/login', (req, res) => {
  if (isAuthenticated(req)) return res.redirect('/');
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

// Stylesheet needed by login page
app.get('/style.css', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'style.css'));
});

// Lightweight health endpoint for cron/restart checks
app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'daily-os', port: PORT, ts: new Date().toISOString() });
});

// Auth API — open endpoints
app.post('/api/auth/login', (req, res) => {
  const { password } = req.body;
  if (!password || !process.env.APP_PASSWORD) {
    return res.status(401).json({ error: 'Invalid password' });
  }
  if (password !== process.env.APP_PASSWORD) {
    return res.status(401).json({ error: 'Invalid password' });
  }
  req.session.authenticated = true;
  res.json({ ok: true });
});

app.post('/api/auth/logout', (req, res) => {
  req.session.destroy(() => {
    res.json({ ok: true });
  });
});

app.get('/api/auth/check', (req, res) => {
  if (isAuthenticated(req)) return res.json({ ok: true });
  res.status(401).json({ error: 'Unauthorized' });
});

// ─── Public audio route (for Sonos/local network playback) ──────────────────
app.use('/audio', express.static(path.join(__dirname, 'public', 'audio')));

// ─── Protected — all remaining routes require auth ────────────────────────────
app.use(requireAuth);

// Serve static app files (index.html, app.js, etc.)
app.use(express.static(path.join(__dirname, 'public')));

// ─── Data helpers ─────────────────────────────────────────────────────────────
function readData(file) {
  const raw = fs.readFileSync(path.join(DATA_DIR, file), 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}

function writeData(file, data) {
  fs.writeFileSync(path.join(DATA_DIR, file), JSON.stringify(data, null, 2), 'utf8');
}

function readDataSafe(file, fallback) {
  try {
    return readData(file);
  } catch {
    return fallback;
  }
}

function tasksToSheetValues(tasks) {
  return [
    ['Task ID', 'Title', 'Business', 'Project', 'Urgency', 'Importance', 'Goal Alignment', 'Effort', 'Due Date', 'Status', 'Needs Deep Work', 'Delegatable'],
    ...tasks.map(t => [
      t.id || '',
      t.title || '',
      t.business || '',
      t.project || '',
      t.urgency ?? '',
      t.importance ?? '',
      t.goalAlignment ?? '',
      t.effort || '',
      t.dueDate || '',
      t.status || '',
      t.needsDeepWork ? 'TRUE' : 'FALSE',
      t.delegatable ? 'TRUE' : 'FALSE',
    ])
  ];
}

function projectsToSheetValues(projects) {
  return [
    ['Project', 'Business', 'Goal', 'Current Priority', 'Notes'],
    ...projects.map(p => [
      p.name || '',
      p.business || '',
      p.goal || '',
      p.priority || '',
      p.notes || '',
    ])
  ];
}

function focusToSheetValues(focus) {
  return [
    ['Date', 'Top Priority 1', 'Top Priority 2', 'Top Priority 3', 'Top Priority 4', 'Top Priority 5', 'Top Priority 6', 'Workout Goal', 'Primary Risk'],
    ...focus.map(f => [
      f.date || '',
      f.priority1 || '',
      f.priority2 || '',
      f.priority3 || '',
      f.priority4 || '',
      f.priority5 || '',
      f.priority6 || '',
      f.workoutGoal || '',
      f.primaryRisk || '',
    ])
  ];
}

function syncRangeToSheet(range, values) {
  const tmpPath = path.join(DATA_DIR, `.tmp-${range.replace(/[^A-Za-z0-9]+/g, '_')}.json`);
  fs.writeFileSync(tmpPath, JSON.stringify(values, null, 2), 'utf8');
  try {
    const result = spawnSync(process.execPath, [GSHEET_WRITER, SPREADSHEET_ID, range, tmpPath], {
      cwd: WORKSPACE_DIR,
      env: { ...process.env },
      encoding: 'utf8',
      windowsHide: true,
    });

    if (result.status !== 0) {
      throw new Error((result.stderr || result.stdout || 'Unknown Google Sheets sync error').trim());
    }
  } finally {
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
  }
}

function syncTasksToSheet(tasks) {
  const values = tasksToSheetValues(tasks);
  syncRangeToSheet(`Tasks!A1:L${values.length}`, values);
}

function syncProjectsToSheet(projects) {
  const values = projectsToSheetValues(projects);
  syncRangeToSheet(`Projects!A1:E${values.length}`, values);
}

function syncFocusToSheet(focus) {
  const values = focusToSheetValues(focus);
  syncRangeToSheet(`Daily Focus!A1:I${values.length}`, values);
}

// ─── Google OAuth2 helpers ────────────────────────────────────────────────────
function buildOAuth2Client() {
  if (!fs.existsSync(CREDS_FILE)) return null;
  const raw  = JSON.parse(fs.readFileSync(CREDS_FILE, 'utf8'));
  const info = raw.installed || raw.web;
  const client = new google.auth.OAuth2(
    info.client_id,
    info.client_secret,
    REDIRECT_URI
  );
  if (fs.existsSync(TOKEN_FILE)) {
    client.setCredentials(JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8')));
  }
  return client;
}

function calendarStatus() {
  if (!fs.existsSync(CREDS_FILE)) return 'no-credentials';
  if (!fs.existsSync(TOKEN_FILE)) return 'needs-auth';
  return 'ok';
}

// Read Outlook calendar JSON and return today's timed events in Google Calendar event shape
function getOutlookEventsForToday() {
  if (!fs.existsSync(OUTLOOK_CAL_FILE)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(OUTLOOK_CAL_FILE, 'utf8').replace(/^\uFEFF/, ''));
    const events = raw.events || [];
    const todayStr = new Date().toISOString().slice(0, 10);
    return events
      .filter(e => !e.isAllDay && e.startTime && e.startTime.startsWith(todayStr))
      .filter(e => !OUTLOOK_IGNORE.some(ig => e.subject && e.subject.includes(ig)))
      .map(e => ({
        kind: 'calendar#event',
        id: 'outlook-' + Buffer.from(e.subject + e.startTime).toString('base64').slice(0, 20),
        status: 'confirmed',
        summary: e.subject || '(No title)',
        location: e.location || '',
        start: { dateTime: new Date(e.startTime).toISOString() },
        end: { dateTime: new Date(e.endTime).toISOString() },
        source: 'outlook',
      }));
  } catch (err) {
    console.error('Outlook calendar read error:', err.message);
    return [];
  }
}

// ─── Tasks ────────────────────────────────────────────────────────────────────
app.get('/api/tasks', (req, res) => {
  res.json(readData('tasks.json'));
});

app.post('/api/tasks', (req, res) => {
  const tasks = readData('tasks.json');
  const task = req.body;
  if (!task.id) {
    const ids = tasks.map(t => parseInt(t.id.replace('T-', ''))).filter(n => !isNaN(n));
    const next = ids.length ? Math.max(...ids) + 1 : 1;
    task.id = 'T-' + String(next).padStart(3, '0');
  }
  tasks.push(task);
  writeData('tasks.json', tasks);
  let sheetSyncWarning = null;
  try {
    syncTasksToSheet(tasks);
  } catch (err) {
    console.error('Tasks sheet sync failed:', err.message);
    sheetSyncWarning = err.message;
  }
  res.json({ ...task, sheetSyncWarning });
});

app.put('/api/tasks/:id', (req, res) => {
  const tasks = readData('tasks.json');
  const idx = tasks.findIndex(t => t.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  tasks[idx] = { ...tasks[idx], ...req.body };
  writeData('tasks.json', tasks);
  let sheetSyncWarning = null;
  try {
    syncTasksToSheet(tasks);
  } catch (err) {
    console.error('Tasks sheet sync failed:', err.message);
    sheetSyncWarning = err.message;
  }
  res.json({ ...tasks[idx], sheetSyncWarning });
});

app.delete('/api/tasks/:id', (req, res) => {
  let tasks = readData('tasks.json');
  tasks = tasks.filter(t => t.id !== req.params.id);
  writeData('tasks.json', tasks);
  let sheetSyncWarning = null;
  try {
    syncTasksToSheet(tasks);
  } catch (err) {
    console.error('Tasks sheet sync failed:', err.message);
    sheetSyncWarning = err.message;
  }
  res.json({ ok: true, sheetSyncWarning });
});

app.post('/api/tasks/bulk', (req, res) => {
  const { action, ids } = req.body || {};
  if (!Array.isArray(ids) || !ids.length) {
    return res.status(400).json({ error: 'No task IDs provided' });
  }

  const uniqueIds = [...new Set(ids.filter(Boolean))];
  let tasks = readData('tasks.json');
  const beforeCount = tasks.length;
  const now = new Date().toISOString();
  let affected = 0;

  if (action === 'delete') {
    const idSet = new Set(uniqueIds);
    tasks = tasks.filter(task => {
      const shouldDelete = idSet.has(task.id);
      if (shouldDelete) affected++;
      return !shouldDelete;
    });
  } else if (action === 'done') {
    const idSet = new Set(uniqueIds);
    tasks = tasks.map(task => {
      if (!idSet.has(task.id)) return task;
      affected++;
      return {
        ...task,
        status: 'Done',
        completedAt: task.completedAt || now,
      };
    });
  } else {
    return res.status(400).json({ error: 'Invalid bulk action' });
  }

  if (action === 'delete' && affected === 0 && beforeCount === tasks.length) {
    return res.json({ ok: true, action, affected: 0, sheetSyncWarning: null });
  }

  writeData('tasks.json', tasks);
  let sheetSyncWarning = null;
  try {
    syncTasksToSheet(tasks);
  } catch (err) {
    console.error('Tasks sheet sync failed:', err.message);
    sheetSyncWarning = err.message;
  }

  res.json({ ok: true, action, affected, sheetSyncWarning });
});

// ─── Projects ─────────────────────────────────────────────────────────────────
app.get('/api/projects', (req, res) => {
  res.json(readData('projects.json'));
});

app.post('/api/projects', (req, res) => {
  const projects = readData('projects.json');
  projects.push(req.body);
  writeData('projects.json', projects);
  try {
    syncProjectsToSheet(projects);
  } catch (err) {
    console.error('Projects sheet sync failed:', err.message);
    return res.status(500).json({ error: 'Project saved locally but Google Sheets sync failed', detail: err.message });
  }
  res.json(req.body);
});

app.put('/api/projects/:name', (req, res) => {
  const projects = readData('projects.json');
  const idx = projects.findIndex(p => p.name === decodeURIComponent(req.params.name));
  if (idx === -1) return res.status(404).json({ error: 'Not found' });
  projects[idx] = { ...projects[idx], ...req.body };
  writeData('projects.json', projects);
  try {
    syncProjectsToSheet(projects);
  } catch (err) {
    console.error('Projects sheet sync failed:', err.message);
    return res.status(500).json({ error: 'Project updated locally but Google Sheets sync failed', detail: err.message });
  }
  res.json(projects[idx]);
});

app.delete('/api/projects/:name', (req, res) => {
  let projects = readData('projects.json');
  projects = projects.filter(p => p.name !== decodeURIComponent(req.params.name));
  writeData('projects.json', projects);
  try {
    syncProjectsToSheet(projects);
  } catch (err) {
    console.error('Projects sheet sync failed:', err.message);
    return res.status(500).json({ error: 'Project deleted locally but Google Sheets sync failed', detail: err.message });
  }
  res.json({ ok: true });
});

// ─── Focus ────────────────────────────────────────────────────────────────────
app.get('/api/focus', (req, res) => {
  res.json(readData('focus.json'));
});

app.post('/api/focus', (req, res) => {
  const focus = readData('focus.json');
  const entry = req.body;
  const idx = focus.findIndex(f => f.date === entry.date);
  if (idx !== -1) {
    focus[idx] = { ...focus[idx], ...entry };
  } else {
    focus.unshift(entry);
  }
  writeData('focus.json', focus);
  try {
    syncFocusToSheet(focus);
  } catch (err) {
    console.error('Focus sheet sync failed:', err.message);
    return res.status(500).json({ error: 'Daily focus saved locally but Google Sheets sync failed', detail: err.message });
  }
  res.json(entry);
});

// ─── Workouts ─────────────────────────────────────────────────────────────────
app.get('/api/briefs', (req, res) => {
  res.json(readData('briefs.json'));
});

app.post('/api/briefs', (req, res) => {
  const briefs = readData('briefs.json');
  const entry = req.body;
  const idx = briefs.findIndex(b => b.date === entry.date);
  const record = {
    ...entry,
    updatedAt: new Date().toISOString(),
    createdAt: idx !== -1 ? briefs[idx].createdAt : (entry.createdAt || new Date().toISOString()),
  };
  if (idx !== -1) briefs[idx] = { ...briefs[idx], ...record };
  else briefs.unshift(record);
  briefs.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  writeData('briefs.json', briefs);
  res.json(record);
});
app.get('/api/workouts', (req, res) => {
  res.json(readData('workouts.json'));
});

app.post('/api/workouts', (req, res) => {
  const workouts = readData('workouts.json');
  const entry = req.body;
  const idx = workouts.findIndex(w => w.date === entry.date);
  if (idx !== -1) {
    workouts[idx] = { ...workouts[idx], ...entry };
  } else {
    workouts.unshift(entry);
  }
  writeData('workouts.json', workouts);
  res.json(entry);
});

app.delete('/api/workouts/:date', (req, res) => {
  let workouts = readData('workouts.json');
  workouts = workouts.filter(w => w.date !== req.params.date);
  writeData('workouts.json', workouts);
  res.json({ ok: true });
});

// ─── Google Calendar ──────────────────────────────────────────────────────────
app.get('/api/calendar/auth-url', (req, res) => {
  const client = buildOAuth2Client();
  if (!client) {
    return res.json({
      error: 'No credentials file found.',
      instructions: `Place your Google OAuth2 credentials file at: ${CREDS_FILE}`
    });
  }
  const url = client.generateAuthUrl({
    access_type: 'offline',
    scope: ['https://www.googleapis.com/auth/calendar.readonly'],
    prompt: 'consent',
  });
  res.json({ url });
});

app.get('/api/calendar/callback', async (req, res) => {
  const client = buildOAuth2Client();
  if (!client) return res.status(400).send('No credentials configured.');
  try {
    const { tokens } = await client.getToken(req.query.code);
    fs.writeFileSync(TOKEN_FILE, JSON.stringify(tokens, null, 2));
    res.redirect('/#dashboard?cal=connected');
  } catch (err) {
    res.status(400).send('Token exchange failed: ' + err.message);
  }
});

app.get('/api/calendar', async (req, res) => {
  const status = calendarStatus();
  if (status !== 'ok') return res.json({ status });

  const client = buildOAuth2Client();
  try {
    client.on('tokens', tokens => {
      const existing = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));
      fs.writeFileSync(TOKEN_FILE, JSON.stringify({ ...existing, ...tokens }, null, 2));
    });

    const cal  = google.calendar({ version: 'v3', auth: client });
    const now  = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    const endOfDay   = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);

    const resp = await cal.events.list({
      calendarId: 'primary',
      timeMin: startOfDay.toISOString(),
      timeMax: endOfDay.toISOString(),
      singleEvents: true,
      orderBy: 'startTime',
    });

    // Merge Outlook events (deduplicate by summary + start time)
    const googleEvents = resp.data.items || [];
    const outlookEvents = getOutlookEventsForToday();
    const googleKeys = new Set(googleEvents.map(e => {
      const summary = (e.summary || '').trim().toLowerCase();
      const startDt = e.start && e.start.dateTime ? new Date(e.start.dateTime).getTime() : 0;
      return `${summary}|${startDt}`;
    }));
    const newOutlook = outlookEvents.filter(e => {
      const summary = (e.summary || '').trim().toLowerCase();
      const startDt = e.start && e.start.dateTime ? new Date(e.start.dateTime).getTime() : 0;
      return !googleKeys.has(`${summary}|${startDt}`);
    });
    const merged = [...googleEvents, ...newOutlook].sort((a, b) => {
      const aTime = a.start && a.start.dateTime ? new Date(a.start.dateTime).getTime() : 0;
      const bTime = b.start && b.start.dateTime ? new Date(b.start.dateTime).getTime() : 0;
      return aTime - bTime;
    });

    res.json({ status: 'ok', events: merged });
  } catch (err) {
    if (err.code === 401 || err.status === 401) {
      if (fs.existsSync(TOKEN_FILE)) fs.unlinkSync(TOKEN_FILE);
      return res.json({ status: 'needs-auth' });
    }
    console.error('Calendar error:', err.message);
    res.json({ status: 'error', message: err.message });
  }
});

// ─── Live Data Helpers ────────────────────────────────────────────────────────
const _liveCache = {};

function liveGet(url, timeoutMs = 8000, redirects = 3) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('http://') ? require('http') : https;
    const req = mod.get(url, { headers: { 'User-Agent': 'DailyOS/1.0' } }, res => {
      if ((res.statusCode === 301 || res.statusCode === 302) && res.headers.location && redirects > 0) {
        res.resume();
        return liveGet(res.headers.location, timeoutMs, redirects - 1).then(resolve, reject);
      }
      let raw = '';
      res.on('data', chunk => raw += chunk);
      res.on('end', () => resolve(raw));
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => { req.destroy(); reject(new Error('Request timed out')); });
  });
}

function cacheGet(key, ttlMs) {
  const e = _liveCache[key];
  if (e && Date.now() - e.ts < ttlMs) return e.data;
  return null;
}

function cacheSet(key, data) {
  _liveCache[key] = { data, ts: Date.now() };
}

function parseRSSItems(xml, source, limit) {
  const items = [];
  const re = /<item[^>]*>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml)) !== null && items.length < limit) {
    const block = m[1];
    const tm = block.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/);
    if (!tm) continue;
    const title = tm[1].trim()
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#\d+;/g, '').replace(/<[^>]+>/g, '');
    const lm = block.match(/<link>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/link>/);
    const link = lm ? lm[1].trim().replace(/&amp;/g, '&') : '';
    const dm = block.match(/<description>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/description>/);
    const description = dm ? dm[1].trim().replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').slice(0, 500) : '';
    if (title) items.push({ title, source, link, description });
  }
  return items;
}

// ─── Weather ──────────────────────────────────────────────────────────────────
app.get('/api/weather', async (req, res) => {
  const cached = cacheGet('weather', 30 * 60 * 1000);
  if (cached) return res.json(cached);

  try {
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=43.0017&longitude=-77.4089&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=America%2FNew_York&forecast_days=10';
    const raw = await liveGet(url);
    const data = JSON.parse(raw);

    const weatherCodeLabel = code => {
      const c = Number(code);
      if (c === 0) return 'Clear';
      if ([1, 2].includes(c)) return 'Partly cloudy';
      if (c === 3) return 'Overcast';
      if ([45, 48].includes(c)) return 'Fog';
      if ([51, 53, 55, 56, 57].includes(c)) return 'Drizzle';
      if ([61, 63, 65, 66, 67, 80, 81, 82].includes(c)) return 'Rain';
      if ([71, 73, 75, 77, 85, 86].includes(c)) return 'Snow';
      if ([95, 96, 99].includes(c)) return 'Thunderstorms';
      return 'Mixed conditions';
    };

    const forecast = (data.daily?.time || []).slice(0, 10).map((date, i) => ({
      date,
      maxF: Math.round(data.daily.temperature_2m_max?.[i]),
      minF: Math.round(data.daily.temperature_2m_min?.[i]),
      avgF: Math.round(((data.daily.temperature_2m_max?.[i] || 0) + (data.daily.temperature_2m_min?.[i] || 0)) / 2),
      condition: weatherCodeLabel(data.daily.weather_code?.[i]),
      windMph: Math.round(data.current?.wind_speed_10m || 0),
      precipChance: Math.round(data.daily.precipitation_probability_max?.[i] || 0),
    }));

    const result = {
      location: 'Victor, NY 14564',
      tempF: Math.round(data.current?.temperature_2m),
      feelsLikeF: Math.round(data.current?.apparent_temperature),
      maxF: Math.round(data.daily?.temperature_2m_max?.[0]),
      minF: Math.round(data.daily?.temperature_2m_min?.[0]),
      condition: weatherCodeLabel(data.current?.weather_code),
      humidity: Math.round(data.current?.relative_humidity_2m),
      windMph: Math.round(data.current?.wind_speed_10m),
      forecast,
    };
    cacheSet('weather', result);
    res.json(result);
  } catch (err) {
    console.error('Weather fetch failed:', err.message);
    res.status(502).json({ error: 'Weather unavailable' });
  }
});

// ─── News (Worth Knowing) ─────────────────────────────────────────────────────
app.get('/api/news', async (req, res) => {
  const cached = cacheGet('news', 15 * 60 * 1000);
  if (cached) return res.json(cached);

  const feeds = [
    { url: 'https://feeds.apnews.com/rss/apf-topnews',       source: 'AP News', limit: 2 },
    { url: 'https://news.ycombinator.com/rss',                source: 'HN',      limit: 2 },
  ];

  const items = [];
  await Promise.allSettled(feeds.map(async ({ url, source, limit }) => {
    try {
      const xml = await liveGet(url);
      items.push(...parseRSSItems(xml, source, limit));
    } catch (err) {
      console.warn(`News feed (${source}) failed:`, err.message);
    }
  }));

  const result = items.slice(0, 3);
  if (result.length) cacheSet('news', result);
  res.json(result);
});

// ─── Podcast System ───────────────────────────────────────────────────────────

const PODCAST_AUDIO_DIR = path.join(__dirname, 'public', 'audio', 'podcast');
const PODCAST_JOBS_FILE = 'podcast-jobs.json';
if (!fs.existsSync(PODCAST_AUDIO_DIR)) {
  fs.mkdirSync(PODCAST_AUDIO_DIR, { recursive: true });
}
if (!fs.existsSync(path.join(DATA_DIR, PODCAST_JOBS_FILE))) {
  writeData(PODCAST_JOBS_FILE, []);
}

const BOOK_CATALOG = [
  // Mindset
  { id: 'cant-hurt-me',            title: "Can't Hurt Me",                   author: 'David Goggins',                          category: 'mindset',         tags: ['discipline', 'mental toughness', 'resilience', 'execution'] },
  { id: 'never-finished',          title: 'Never Finished',                   author: 'David Goggins',                          category: 'mindset',         tags: ['discipline', 'suffering', 'growth', 'grit'] },
  { id: 'extreme-ownership',       title: 'Extreme Ownership',                author: 'Jocko Willink & Leif Babin',             category: 'leadership',      tags: ['leadership', 'accountability', 'execution', 'teams'] },
  { id: 'discipline-equals-freedom', title: 'Discipline Equals Freedom',     author: 'Jocko Willink',                          category: 'mindset',         tags: ['discipline', 'habits', 'execution', 'freedom'] },
  { id: '10x-easier',              title: '10x Is Easier Than 2x',            author: 'Dan Sullivan & Dr. Benjamin Hardy',      category: 'mindset',         tags: ['10x thinking', 'identity', 'goals', 'leverage'] },
  { id: 'mans-search',             title: "Man's Search for Meaning",         author: 'Viktor Frankl',                          category: 'mindset',         tags: ['purpose', 'resilience', 'meaning', 'suffering'] },
  // Business / Execution
  { id: '100m-offers',             title: '$100M Offers',                      author: 'Alex Hormozi',                           category: 'business',        tags: ['offers', 'sales', 'value', 'business growth'] },
  { id: '100m-leads',              title: '$100M Leads',                       author: 'Alex Hormozi',                           category: 'business',        tags: ['lead generation', 'marketing', 'acquisition', 'growth'] },
  { id: 'good-to-great',           title: 'Good to Great',                    author: 'Jim Collins',                            category: 'business',        tags: ['leadership', 'culture', 'execution', 'flywheel'] },
  { id: 'built-to-sell',           title: 'Built to Sell',                    author: 'John Warrillow',                         category: 'business',        tags: ['business', 'exit', 'scalability', 'systems'] },
  { id: 'e-myth',                  title: 'The E-Myth Revisited',              author: 'Michael Gerber',                         category: 'business',        tags: ['systems', 'entrepreneurship', 'scalability', 'ops'] },
  { id: 'traction',                title: 'Traction',                         author: 'Gino Wickman',                           category: 'business',        tags: ['EOS', 'systems', 'teams', 'execution', 'accountability'] },
  { id: 'zero-to-one',             title: 'Zero to One',                      author: 'Peter Thiel',                            category: 'business',        tags: ['entrepreneurship', 'innovation', 'contrarian', 'monopoly'] },
  { id: 'hard-thing',              title: 'The Hard Thing About Hard Things', author: 'Ben Horowitz',                           category: 'business',        tags: ['leadership', 'tough decisions', 'startups', 'execution'] },
  // Investing
  { id: 'psychology-of-money',     title: 'The Psychology of Money',          author: 'Morgan Housel',                          category: 'investing',       tags: ['wealth', 'behavior', 'long-term thinking', 'compounding'] },
  { id: 'intelligent-investor',    title: 'The Intelligent Investor',         author: 'Benjamin Graham',                        category: 'investing',       tags: ['value investing', 'margin of safety', 'fundamentals'] },
  { id: 'principles',              title: 'Principles',                       author: 'Ray Dalio',                              category: 'investing',       tags: ['decision making', 'systems', 'radical transparency', 'markets'] },
  { id: 'unshakeable',             title: 'Unshakeable',                      author: 'Tony Robbins',                           category: 'investing',       tags: ['financial freedom', 'markets', 'index funds', 'mindset'] },
  { id: 'rich-dad-poor-dad',       title: 'Rich Dad Poor Dad',                author: 'Robert Kiyosaki',                        category: 'investing',       tags: ['assets', 'liabilities', 'financial mindset', 'wealth'] },
  // Personal Growth
  { id: 'awaken-the-giant',        title: 'Awaken the Giant Within',          author: 'Tony Robbins',                           category: 'personal-growth', tags: ['identity', 'peak performance', 'psychology', 'change'] },
  { id: 'atomic-habits',           title: 'Atomic Habits',                    author: 'James Clear',                            category: 'personal-growth', tags: ['habits', 'systems', 'behavior change', '1% better'] },
  { id: 'deep-work',               title: 'Deep Work',                        author: 'Cal Newport',                            category: 'personal-growth', tags: ['focus', 'deep work', 'distraction', 'execution'] },
];

// ─── HTTP helpers for external APIs ──────────────────────────────────────────
function httpsPostJSON(hostname, urlPath, headers, bodyObj, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(bodyObj);
    const opts = {
      hostname, path: urlPath, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...headers },
    };
    const startedAt = Date.now();
    console.log(`  HTTP POST ${hostname}${urlPath} started`);
    const req = https.request(opts, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const elapsed = Date.now() - startedAt;
        console.log(`  HTTP POST ${hostname}${urlPath} completed with status ${res.statusCode} in ${elapsed}ms`);
        if (res.statusCode >= 400) {
          reject(new Error(`HTTP ${res.statusCode}: ${text.slice(0, 400)}`));
          return;
        }
        try {
          resolve(JSON.parse(text));
        } catch {
          resolve(text);
        }
      });
    });
    req.on('error', err => {
      console.error(`  HTTP POST ${hostname}${urlPath} network error:`, err.message);
      reject(err);
    });
    req.setTimeout(timeoutMs, () => {
      console.error(`  HTTP POST ${hostname}${urlPath} timed out after ${timeoutMs}ms`);
      req.destroy(new Error('Request timed out'));
    });
    req.write(body);
    req.end();
  });
}

function httpsPostBinary(hostname, urlPath, headers, bodyObj, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(bodyObj);
    const opts = {
      hostname,
      path: urlPath,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...headers },
    };
    const req = https.request(opts, res => {
      const chunks = [];
      res.on('data', c => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      res.on('end', () => {
        if (res.statusCode >= 400) {
          const text = Buffer.concat(chunks).toString('utf8');
          reject(new Error(`HTTP ${res.statusCode}: ${text.slice(0, 400)}`));
          return;
        }
        resolve(Buffer.concat(chunks));
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('ElevenLabs request timed out'));
    });
    req.write(body);
    req.end();
  });
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isTransientAudioError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  return [
    'timed out',
    'socket disconnected',
    'econnreset',
    'etimedout',
    'eai_again',
    'enotfound',
    'client network socket disconnected',
    'tls',
  ].some(token => msg.includes(token));
}

// ─── Podcast: generate script via Claude ─────────────────────────────────────
async function generatePodcastScript(book) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OPENAI_API_KEY not set in .env');

  const basePrompt = `You are producing a daily podcast episode for a personal learning system. The listener is Corey — a driven operator who runs multiple businesses, invests actively, values execution and long-term thinking, and cares about family legacy and personal performance.

You are covering: "${book.title}" by ${book.author} (category: ${book.category})

Write a complete podcast script for a 10–15 minute episode.

Tone: sharp, direct, and useful. Like a smart friend who read the book and is giving the real deal. Spoken, not written.

Structure:
1. Opening hook
2. Core thesis
3. 4 to 5 key ideas
4. 2 to 3 practical takeaways
5. Where it fits in business, investing, or personal performance
6. Closing line

Rules:
- Natural spoken script, not bullet points
- Target 1,700–2,400 words
- Minimum acceptable script length is 1,600 words
- For especially rich books, go deeper rather than staying surface-level
- Do not be overly concise
- Personalization should be light and only when natural
- Every sentence should deliver value

Return ONLY valid JSON with this exact shape:
{
  "title": "A creative episode title",
  "summary": "2–3 sentence summary",
  "estimatedMinutes": 12,
  "contextNotes": "One line on why this is worth listening to today, or empty string",
  "script": "Full spoken script here"
}`;

  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const extraInstruction = attempt === 1
        ? ''
        : '\n\nYour prior draft was too short. This retry must go deeper and produce a clearly fuller script that lands in the 10–15 minute range.';
      const prompt = basePrompt + extraInstruction;

      console.log(`  OpenAI script request attempt ${attempt}/3 for ${book.id}`);
      const result = await httpsPostJSON(
        'api.openai.com',
        '/v1/chat/completions',
        { 'Authorization': `Bearer ${apiKey}` },
        {
          model: 'gpt-4.1',
          response_format: { type: 'json_object' },
          temperature: 0.8,
          messages: [
            { role: 'system', content: 'You are a sharp podcast scriptwriter. Always return valid JSON only.' },
            { role: 'user', content: prompt }
          ],
          max_tokens: 4200
        },
        120000
      );

      const text = result.choices?.[0]?.message?.content || '';
      console.log(`  OpenAI response received (${text.length} chars)`);
      const parsed = JSON.parse(text);
      const script = String(parsed?.script || '');
      const wordCount = script.trim() ? script.trim().split(/\s+/).length : 0;
      console.log(`  Podcast script word count: ${wordCount}`);

      if (wordCount < 1600) {
        throw new Error(`Script too short (${wordCount} words)`);
      }

      if (!parsed.estimatedMinutes || parsed.estimatedMinutes < 10) {
        parsed.estimatedMinutes = 10;
      }

      return parsed;
    } catch (err) {
      lastErr = err;
      console.error(`  OpenAI script generation failed on attempt ${attempt}:`, err.message);
      if (attempt < 3) await wait(2000);
    }
  }

  throw lastErr || new Error('Podcast script generation failed');
}

// ─── Podcast: split text for TTS chunking ────────────────────────────────────
function splitTextIntoChunks(text, maxChars) {
  const chunks = [];
  const sentences = text.split(/(?<=[.!?])\s+/);
  let current = '';
  for (const s of sentences) {
    if (current.length + s.length + 1 > maxChars && current) {
      chunks.push(current.trim());
      current = s;
    } else {
      current += (current ? ' ' : '') + s;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.length ? chunks : [text.slice(0, maxChars)];
}

// ─── Podcast: generate audio via ElevenLabs ──────────────────────────────────
async function generatePodcastAudio(script) {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) throw new Error('ELEVENLABS_API_KEY not set in .env');

  const voiceId = process.env.ELEVENLABS_VOICE_ID || 'pNInz6obpgDQGcFmaJgB';
  const chunks = splitTextIntoChunks(script, 3200);
  console.log(`  ElevenLabs TTS: ${chunks.length} chunk(s) for ${script.length} chars`);

  const buffers = [];
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    let lastErr = null;

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        console.log(`  TTS chunk ${i + 1}/${chunks.length} attempt ${attempt}/3 (${chunk.length} chars)`);
        const buf = await httpsPostBinary(
          'api.elevenlabs.io',
          `/v1/text-to-speech/${voiceId}`,
          { 'xi-api-key': apiKey, 'Accept': 'audio/mpeg' },
          {
            text: chunk,
            model_id: 'eleven_monolingual_v1',
            voice_settings: { stability: 0.5, similarity_boost: 0.75 },
          },
          120000
        );
        buffers.push(buf);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        const retryable = attempt < 3 && isTransientAudioError(err);
        console.warn(`  TTS chunk ${i + 1} failed on attempt ${attempt}: ${err.message}`);
        if (!retryable) break;
        await wait(1500 * attempt);
      }
    }

    if (lastErr) {
      throw new Error(`Audio generation failed on chunk ${i + 1}/${chunks.length}: ${lastErr.message}`);
    }
  }

  return Buffer.concat(buffers);
}

function buildPodcastAudioFileName(episodeOrBookId, dateStr) {
  return `${dateStr}-${episodeOrBookId}.mp3`;
}

// Remux MP3 through ffmpeg to fix VBR duration/seeking issues
function fixMp3WithFfmpeg(filePath) {
  const FFMPEG_PATH = 'C:\\Users\\smith\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\\ffmpeg-8.1-full_build\\bin\\ffmpeg.exe';
  const tmpPath = filePath + '.tmp.mp3';
  try {
    const { execSync } = require('child_process');
    execSync(`"${FFMPEG_PATH}" -y -i "${filePath}" -codec:a libmp3lame -b:a 128k -write_xing 1 "${tmpPath}"`, { stdio: 'pipe', timeout: 60000 });
    fs.renameSync(tmpPath, filePath);
    console.log('  MP3 remuxed with proper headers via ffmpeg');
  } catch (e) {
    console.warn('  ffmpeg remux failed (using raw file):', e.message);
    try { fs.unlinkSync(tmpPath); } catch {}
  }
}

function generateAudioForEpisodeScript(script, audioId, dateStr) {
  return generatePodcastAudio(script).then(audioBuffer => {
    const fileName = buildPodcastAudioFileName(audioId, dateStr);
    const filePath = path.join(PODCAST_AUDIO_DIR, fileName);
    fs.writeFileSync(filePath, audioBuffer);
    fixMp3WithFfmpeg(filePath);
    const finalSize = fs.statSync(filePath).size;
    return {
      audioFilePath: `/audio/podcast/${fileName}`,
      audioBytes: finalSize,
    };
  });
}

let activePodcastJobId = null;

function readPodcastJobs() {
  return readDataSafe(PODCAST_JOBS_FILE, []);
}

function writePodcastJobs(jobs) {
  writeData(PODCAST_JOBS_FILE, jobs);
}

function getPodcastJob(jobId) {
  return readPodcastJobs().find(j => j.id === jobId) || null;
}

function getActivePodcastJob() {
  if (activePodcastJobId) {
    const active = getPodcastJob(activePodcastJobId);
    if (active && (active.status === 'queued' || active.status === 'running')) return active;
    activePodcastJobId = null;
  }
  return readPodcastJobs().find(j => j.status === 'queued' || j.status === 'running') || null;
}

function upsertPodcastJob(job) {
  const jobs = readPodcastJobs();
  const idx = jobs.findIndex(j => j.id === job.id);
  if (idx === -1) jobs.unshift(job);
  else jobs[idx] = { ...jobs[idx], ...job };
  if (job.status === 'queued' || job.status === 'running') activePodcastJobId = job.id;
  if (job.status === 'completed' || job.status === 'failed') {
    if (activePodcastJobId === job.id) activePodcastJobId = null;
  }
  writePodcastJobs(jobs.slice(0, 100));
  return idx === -1 ? job : jobs[idx];
}

function patchPodcastJob(jobId, patch) {
  const jobs = readPodcastJobs();
  const idx = jobs.findIndex(j => j.id === jobId);
  if (idx === -1) return null;
  jobs[idx] = { ...jobs[idx], ...patch, updatedAt: new Date().toISOString() };
  const updated = jobs[idx];
  if (updated.status === 'queued' || updated.status === 'running') activePodcastJobId = updated.id;
  if (updated.status === 'completed' || updated.status === 'failed') {
    if (activePodcastJobId === updated.id) activePodcastJobId = null;
  }
  writePodcastJobs(jobs.slice(0, 100));
  return updated;
}

function pickPodcastBook(existingEpisodes, requestedBookId = null) {
  if (requestedBookId) {
    const book = BOOK_CATALOG.find(b => b.id === requestedBookId);
    if (!book) throw new Error(`Unknown book ID: ${requestedBookId}`);
    return book;
  }

  const recentIds = new Set(
    existingEpisodes
      .filter(e => (e.status || 'active') !== 'archived')
      .slice(0, 5)
      .map(e => e.bookId)
  );
  const available = BOOK_CATALOG.filter(b => !recentIds.has(b.id));
  const pool = available.length ? available : BOOK_CATALOG;
  return pool[Math.floor(Math.random() * pool.length)];
}

async function createPodcastEpisode({ bookId = null, force = false, onProgress = null } = {}) {
  const episodes = readData('podcast-episodes.json');
  const dateStr = new Date().toISOString().slice(0, 10);

  if (!force) {
    const existingToday = episodes.find(e => e.date === dateStr && (e.status || 'active') !== 'archived');
    if (existingToday) return { episode: existingToday, reused: true };
  }

  const book = pickPodcastBook(episodes, bookId);
  console.log(`\n📻 Generating podcast: "${book.title}" by ${book.author}`);

  if (onProgress) onProgress({ stage: 'script', message: 'Generating script via Claude...' });
  console.log('  Step 1/2: Generating script via Claude...');
  const scriptData = await generatePodcastScript(book);
  console.log(`  Script: "${scriptData.title}" (~${scriptData.estimatedMinutes} min, ${scriptData.script.length} chars)`);

  let audioFilePath = null;
  let audioError = null;
  if (process.env.ELEVENLABS_API_KEY) {
    try {
      if (onProgress) onProgress({ stage: 'audio', message: 'Generating audio via ElevenLabs...' });
      console.log('  Step 2/2: Generating audio via ElevenLabs...');
      const audioResult = await generateAudioForEpisodeScript(scriptData.script, book.id, dateStr);
      audioFilePath = audioResult.audioFilePath;
      console.log(`  Audio saved: ${path.basename(audioResult.audioFilePath)} (${Math.round(audioResult.audioBytes / 1024)} KB)`);
    } catch (err) {
      console.error('  ElevenLabs TTS failed:', err.message);
      audioError = err.message;
    }
  } else {
    audioError = 'ELEVENLABS_API_KEY not configured — script generated, audio skipped';
    console.log('  Step 2/2: Skipped (no ELEVENLABS_API_KEY)');
  }

  const audioStatus = audioFilePath ? 'ready' : 'failed';
  const episode = {
    id: `EP-${Date.now()}`,
    date: dateStr,
    title: scriptData.title,
    bookTitle: book.title,
    bookId: book.id,
    author: book.author,
    category: book.category,
    summary: scriptData.summary,
    script: scriptData.script,
    audioFilePath,
    audioError: audioError || undefined,
    audioStatus,
    status: 'active',
    completedAt: null,
    duration: scriptData.estimatedMinutes ? `~${scriptData.estimatedMinutes} min` : '~12 min',
    tags: book.tags,
    contextNotes: scriptData.contextNotes || '',
    createdAt: new Date().toISOString(),
  };

  episodes.unshift(episode);
  writeData('podcast-episodes.json', episodes);
  console.log(`  ✓ Episode saved: ${episode.id}`);
  if (onProgress) onProgress({ stage: 'done', message: 'Episode saved', episodeId: episode.id });
  return { episode, reused: false };
}

function runPodcastJob(jobId) {
  const job = getPodcastJob(jobId);
  if (!job) return;

  const active = getActivePodcastJob();
  if (active && active.id !== jobId) return;
  if (job.status === 'running') return;

  activePodcastJobId = jobId;
  patchPodcastJob(jobId, {
    status: 'running',
    startedAt: new Date().toISOString(),
    stage: 'queued',
    message: 'Starting podcast generation...',
  });

  (async () => {
    try {
      const result = await createPodcastEpisode({
        bookId: job.bookId || null,
        force: !!job.force,
        onProgress: update => patchPodcastJob(jobId, update),
      });

      patchPodcastJob(jobId, {
        status: 'completed',
        stage: result.reused ? 'reused' : 'done',
        message: result.reused ? 'Today\'s podcast already existed' : 'Podcast generation completed',
        completedAt: new Date().toISOString(),
        reused: result.reused,
        episodeId: result.episode?.id,
        episode: result.episode,
      });
    } catch (err) {
      patchPodcastJob(jobId, {
        status: 'failed',
        stage: 'failed',
        message: err.message,
        error: err.message,
        completedAt: new Date().toISOString(),
      });
    }
  })();
}

// ─── Podcast API routes ───────────────────────────────────────────────────────

app.get('/api/podcast/episodes', (req, res) => {
  res.json(readData('podcast-episodes.json'));
});

app.get('/api/podcast/catalog', (req, res) => {
  res.json(BOOK_CATALOG);
});

app.get('/api/podcast/jobs/:id', (req, res) => {
  const job = getPodcastJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Podcast job not found' });
  res.json(job);
});

app.post('/api/podcast/generate-start', (req, res) => {
  try {
    const { bookId, force } = req.body || {};
    if (bookId && !BOOK_CATALOG.find(b => b.id === bookId)) {
      return res.status(400).json({ error: `Unknown book ID: ${bookId}` });
    }

    const existingRunning = getActivePodcastJob();
    if (existingRunning) {
      return res.json(existingRunning);
    }

    const job = {
      id: `PJ-${Date.now()}`,
      status: 'queued',
      stage: 'queued',
      message: 'Queued for generation',
      bookId: bookId || null,
      force: !!force,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    activePodcastJobId = job.id;
    upsertPodcastJob(job);
    setTimeout(() => runPodcastJob(job.id), 0);
    res.json(job);
  } catch (err) {
    console.error('Podcast generate-start failed:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/podcast/generate', (req, res) => {
  try {
    const { bookId, force } = req.body || {};
    if (bookId && !BOOK_CATALOG.find(b => b.id === bookId)) {
      return res.status(400).json({ error: `Unknown book ID: ${bookId}` });
    }

    const existingRunning = getActivePodcastJob();
    if (existingRunning) {
      return res.status(202).json(existingRunning);
    }

    const job = {
      id: `PJ-${Date.now()}`,
      status: 'queued',
      stage: 'queued',
      message: 'Queued for generation',
      bookId: bookId || null,
      force: !!force,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    activePodcastJobId = job.id;
    upsertPodcastJob(job);
    setTimeout(() => runPodcastJob(job.id), 0);
    res.status(202).json(job);
  } catch (err) {
    console.error('Podcast generation failed:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/podcast/ensure-today', (req, res) => {
  try {
    const { bookId, force } = req.body || {};
    if (bookId && !BOOK_CATALOG.find(b => b.id === bookId)) {
      return res.status(400).json({ error: `Unknown book ID: ${bookId}` });
    }

    const existingRunning = getActivePodcastJob();
    if (existingRunning) {
      return res.status(202).json(existingRunning);
    }

    const job = {
      id: `PJ-${Date.now()}`,
      status: 'queued',
      stage: 'queued',
      message: 'Queued to ensure today\'s podcast',
      bookId: bookId || null,
      force: !!force,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ensureToday: true,
    };

    activePodcastJobId = job.id;
    upsertPodcastJob(job);
    setTimeout(() => runPodcastJob(job.id), 0);
    res.status(202).json(job);
  } catch (err) {
    console.error('Podcast ensure-today failed:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/podcast/episodes/:id/regenerate-audio', async (req, res) => {
  try {
    if (!process.env.ELEVENLABS_API_KEY) {
      return res.status(400).json({ error: 'ELEVENLABS_API_KEY not configured' });
    }

    const episodes = readData('podcast-episodes.json');
    const idx = episodes.findIndex(e => e.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Episode not found' });

    const ep = episodes[idx];
    if (!ep.script) {
      return res.status(400).json({ error: 'Episode has no script to render' });
    }

    console.log(`\n🔊 Regenerating audio for episode ${ep.id}: "${ep.title}"`);
    const audioResult = await generateAudioForEpisodeScript(ep.script, ep.bookId || ep.id, ep.date || new Date().toISOString().slice(0, 10));

    if (ep.audioFilePath) {
      const oldFilePath = path.join(__dirname, 'public', ep.audioFilePath);
      if (fs.existsSync(oldFilePath)) {
        try { fs.unlinkSync(oldFilePath); } catch (e) { /* ignore */ }
      }
    }

    episodes[idx] = {
      ...ep,
      audioFilePath: audioResult.audioFilePath,
      audioError: undefined,
      audioStatus: 'ready',
      updatedAt: new Date().toISOString(),
    };

    writeData('podcast-episodes.json', episodes);
    console.log(`  ✓ Audio regenerated: ${path.basename(audioResult.audioFilePath)} (${Math.round(audioResult.audioBytes / 1024)} KB)`);
    res.json(episodes[idx]);
  } catch (err) {
    console.error('Podcast audio regeneration failed:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/podcast/episodes/:id/status', (req, res) => {
  const { status } = req.body || {};
  if (!['active', 'archived'].includes(status)) {
    return res.status(400).json({ error: 'Invalid podcast status' });
  }

  const episodes = readData('podcast-episodes.json');
  const idx = episodes.findIndex(e => e.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Episode not found' });

  episodes[idx] = {
    ...episodes[idx],
    status,
    completedAt: status === 'archived' ? new Date().toISOString() : null,
    updatedAt: new Date().toISOString(),
  };

  writeData('podcast-episodes.json', episodes);
  res.json(episodes[idx]);
});

app.delete('/api/podcast/episodes/:id', (req, res) => {
  let episodes = readData('podcast-episodes.json');
  const ep = episodes.find(e => e.id === req.params.id);
  episodes = episodes.filter(e => e.id !== req.params.id);
  writeData('podcast-episodes.json', episodes);
  if (ep && ep.audioFilePath) {
    const filePath = path.join(__dirname, 'public', ep.audioFilePath);
    if (fs.existsSync(filePath)) {
      try { fs.unlinkSync(filePath); } catch (e) { /* ignore */ }
    }
  }
  res.json({ ok: true });
});

// ─── Telegram Daily Brief ────────────────────────────────────────────────────

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID   = process.env.TELEGRAM_CHAT_ID;
const DASHBOARD_URL      = process.env.DASHBOARD_URL || `http://localhost:${PORT}`;

const WORKOUT_CYCLE_SERVER  = ['chest-tris', 'back-bis', 'shoulders'];
const WORKOUT_LABELS_SERVER = { 'chest-tris': 'Chest / Tris', 'back-bis': "Back / Bi's", 'shoulders': 'Shoulders' };

function getNextWorkoutType() {
  const workouts = readDataSafe('workouts.json', []);
  const completed = workouts.filter(w => w.status === 'completed').sort((a, b) => b.date.localeCompare(a.date));
  if (!completed.length) return WORKOUT_CYCLE_SERVER[0];
  const idx = WORKOUT_CYCLE_SERVER.indexOf(completed[0].workoutType);
  return WORKOUT_CYCLE_SERVER[(idx + 1) % WORKOUT_CYCLE_SERVER.length];
}

async function sendTelegramMessage(text) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) throw new Error('Telegram not configured');
  const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;
  const body = JSON.stringify({
    chat_id: TELEGRAM_CHAT_ID,
    text,
    parse_mode: 'Markdown',
    disable_web_page_preview: true,
  });
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        const parsed = JSON.parse(data);
        if (parsed.ok) resolve(parsed);
        else reject(new Error(parsed.description || 'Telegram send failed'));
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function buildMorningBrief() {
  const todayStr = new Date().toISOString().slice(0, 10);
  const dayName = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });

  // 1. Top Priorities
  const tasks = readDataSafe('tasks.json', []);
  const active = tasks
    .filter(t => t.status !== 'Done' && t.status !== 'done' && t.status !== 'completed')
    .sort((a, b) => ((b.urgency || 0) + (b.importance || 0) + (b.goalAlignment || 0)) - ((a.urgency || 0) + (a.importance || 0) + (a.goalAlignment || 0)));
  const overdue = active.filter(t => t.dueDate && t.dueDate < todayStr);
  const dueToday = active.filter(t => t.dueDate === todayStr);
  const topTasks = [...dueToday, ...overdue, ...active.filter(t => !dueToday.includes(t) && !overdue.includes(t))].slice(0, 3);
  const prioritiesBlock = topTasks.length
    ? topTasks.map(t => {
        const tag = t.dueDate === todayStr ? '(due today)' : (t.dueDate && t.dueDate < todayStr ? `(overdue — due ${t.dueDate})` : '');
        return `• ${t.title} ${tag}`.trim();
      }).join('\n')
    : '• No active Daily OS priorities found — use calendar-heavy day plan.';

  // 2. Weather
  let weatherLine = 'Weather: unavailable';
  try {
    const wUrl = 'https://api.open-meteo.com/v1/forecast?latitude=43.0017&longitude=-77.4089&current=temperature_2m,apparent_temperature,wind_speed_10m,weather_code&daily=temperature_2m_max,temperature_2m_min&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=America%2FNew_York&forecast_days=1';
    const wRaw = await liveGet(wUrl);
    const wData = JSON.parse(wRaw);
    const codeLabel = c => { c = Number(c); if (c === 0) return 'Clear'; if ([1,2].includes(c)) return 'Partly cloudy'; if (c === 3) return 'Overcast'; if ([45,48].includes(c)) return 'Fog'; if ([51,53,55,56,57].includes(c)) return 'Drizzle'; if ([61,63,65,66,67,80,81,82].includes(c)) return 'Rain'; if ([71,73,75,77,85,86].includes(c)) return 'Snow'; if ([95,96,99].includes(c)) return 'Thunderstorms'; return 'Mixed'; };
    const temp = Math.round(wData.current?.temperature_2m);
    const cond = codeLabel(wData.current?.weather_code);
    const hi = Math.round(wData.daily?.temperature_2m_max?.[0]);
    const lo = Math.round(wData.daily?.temperature_2m_min?.[0]);
    const wind = Math.round(wData.current?.wind_speed_10m);
    weatherLine = `${temp}°F, ${cond.toLowerCase()} in Victor. High ${hi}°, low ${lo}°, wind ${wind} mph.`;
  } catch (e) { console.error('Brief weather error:', e.message); }

  // 3. Calendar
  let calLines = 'Calendar: unavailable';
  try {
    const status = calendarStatus();
    let events = [];
    if (status === 'ok') {
      const client = buildOAuth2Client();
      if (fs.existsSync(TOKEN_FILE)) client.setCredentials(JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8')));
      const cal = google.calendar({ version: 'v3', auth: client });
      const now = new Date();
      const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
      const endOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);
      const resp = await cal.events.list({ calendarId: 'primary', timeMin: startOfDay.toISOString(), timeMax: endOfDay.toISOString(), singleEvents: true, orderBy: 'startTime' });
      events = resp.data.items || [];
    }
    // Merge Outlook
    const outlookEvents = getOutlookEventsForToday();
    const gKeys = new Set(events.map(e => `${(e.summary||'').trim().toLowerCase()}|${e.start?.dateTime ? new Date(e.start.dateTime).getTime() : 0}`));
    const newOl = outlookEvents.filter(e => !gKeys.has(`${(e.summary||'').trim().toLowerCase()}|${e.start?.dateTime ? new Date(e.start.dateTime).getTime() : 0}`));
    events = [...events, ...newOl].sort((a, b) => (new Date(a.start?.dateTime || 0).getTime()) - (new Date(b.start?.dateTime || 0).getTime()));
    const timed = events.filter(e => e.start?.dateTime);

    const fmtT = dt => new Date(dt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }).replace(' ', '').toLowerCase();

    // Meetings list
    const meetingList = timed.map(e => `${fmtT(e.start.dateTime)} ${e.summary}`).join(', ');

    // Conflicts (overlapping events)
    const conflicts = [];
    for (let i = 0; i < timed.length - 1; i++) {
      const endI = new Date(timed[i].end?.dateTime || timed[i].start.dateTime).getTime();
      const startNext = new Date(timed[i + 1].start.dateTime).getTime();
      if (endI > startNext) conflicts.push(`${timed[i].summary} overlaps with ${timed[i + 1].summary}`);
    }

    // Open windows (gaps >= 60 min between 7am and 8pm)
    const deepWindows = [];
    const dayStart = new Date(new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York' })).getTime() + 7 * 3600000;
    const dayEnd = dayStart + 13 * 3600000;
    let cursor = dayStart;
    for (const e of timed) {
      const eStart = new Date(e.start.dateTime).getTime();
      const eEnd = new Date(e.end?.dateTime || e.start.dateTime).getTime();
      if (eStart > cursor && (eStart - cursor) >= 3600000) {
        deepWindows.push(`${fmtT(new Date(cursor).toISOString())}–${fmtT(new Date(eStart).toISOString())}`);
      }
      if (eEnd > cursor) cursor = eEnd;
    }
    if (dayEnd > cursor && (dayEnd - cursor) >= 3600000) {
      deepWindows.push(`${fmtT(new Date(cursor).toISOString())}–${fmtT(new Date(dayEnd).toISOString())}`);
    }

    // Workout block
    const workoutBlock = timed.find(e => e.summary && e.summary.toLowerCase().includes('block ut'));

    const parts = [];
    if (timed.length) parts.push(meetingList);
    else parts.push('No meetings scheduled.');
    if (conflicts.length) parts.push(`⚠️ Conflicts: ${conflicts.join('; ')}`);
    else parts.push('No conflicts.');
    if (deepWindows.length) parts.push(`Deep work windows: ${deepWindows.join(', ')}`);
    else parts.push('No open deep work windows today.');
    parts.push(workoutBlock ? `Workout block: ${fmtT(workoutBlock.start.dateTime)}–${fmtT(workoutBlock.end.dateTime)}` : `No workout block on calendar. Next lift: ${WORKOUT_LABELS_SERVER[getNextWorkoutType()]}`);

    calLines = parts.join('\n');
  } catch (e) { calLines = 'Calendar: error — ' + e.message; console.error('Brief calendar error:', e.message); }

  // 4. Podcast
  const episodes = readDataSafe('podcast-episodes.json', []);
  const todayEps = episodes.filter(e => e.date === todayStr);
  const podcastLine = todayEps.length
    ? `Ready — ${todayEps.map(e => `"${e.title}"`).join(', ')}`
    : 'Unavailable or not generated yet.';

  // 5. Worth Knowing (news with AI summaries)
  let newsLines = 'News: unavailable';
  try {
    const feeds = [
      { url: 'https://feeds.apnews.com/rss/apf-topnews', source: 'AP News', limit: 2 },
      { url: 'https://news.ycombinator.com/rss', source: 'HN', limit: 2 },
    ];
    const items = [];
    await Promise.allSettled(feeds.map(async ({ url, source, limit }) => {
      try {
        const xml = await liveGet(url);
        items.push(...parseRSSItems(xml, source, limit));
      } catch (e) { /* skip */ }
    }));
    const top3 = items.slice(0, 3);
    if (top3.length && process.env.ANTHROPIC_API_KEY) {
      // Summarize with Claude
      try {
        const articlesText = top3.map((n, i) => `Article ${i + 1}: "${n.title}" (${n.source})${n.description ? '\nExcerpt: ' + n.description : ''}`).join('\n\n');
        const summaryResult = await httpsPostJSON(
          'api.anthropic.com',
          '/v1/messages',
          { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
          {
            model: 'claude-sonnet-4-6-20250514',
            max_tokens: 500,
            messages: [{
              role: 'user',
              content: `You are writing the "Worth Knowing" section of a morning brief for a busy business operator. Summarize each article in 2-5 concise sentences that explain why it matters. Be direct and practical.\n\n${articlesText}\n\nReturn ONLY a JSON array of objects: [{"summary": "..."}] — one per article, same order. No markdown, no extra text.`
            }]
          },
          15000
        );
        const summaryText = summaryResult.content?.[0]?.text || '[]';
        const summaries = JSON.parse(summaryText);
        newsLines = top3.map((n, i) => {
          const sum = summaries[i]?.summary || n.title;
          return `${i + 1}. *${n.title}*\n${sum}${n.link ? `\n[Read more](${n.link})` : ''}`;
        }).join('\n\n');
      } catch (e) {
        console.warn('News summary AI failed, falling back to headlines:', e.message);
        newsLines = top3.map((n, i) => `${i + 1}. ${n.title}${n.link ? ` [Read more](${n.link})` : ''}`).join('\n');
      }
    } else if (top3.length) {
      newsLines = top3.map((n, i) => `${i + 1}. ${n.title}${n.link ? ` [Read more](${n.link})` : ''}`).join('\n');
    }
  } catch (e) { console.error('Brief news error:', e.message); }

  // 6. Build message
  const msg = `*Good morning, Corey — ${dayName}*

*Top Priorities*
${prioritiesBlock}

*Weather*
${weatherLine}

*Calendar*
${calLines}

*Podcast*
${podcastLine}

*Worth Knowing*
${newsLines}

*Dashboard*
${DASHBOARD_URL}`;

  return msg;
}

app.post('/api/brief/send-telegram', async (req, res) => {
  try {
    const msg = await buildMorningBrief();
    await sendTelegramMessage(msg);
    // Also save to briefs.json
    const todayStr = new Date().toISOString().slice(0, 10);
    const briefs = readData('briefs.json');
    const idx = briefs.findIndex(b => b.date === todayStr);
    const record = { date: todayStr, title: "Today's Brief", telegramSentAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    if (idx !== -1) briefs[idx] = { ...briefs[idx], ...record };
    res.json({ ok: true, message: 'Brief sent via Telegram' });
  } catch (err) {
    console.error('Telegram brief error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`Daily OS running at http://localhost:${PORT}`);
});

// ─── Automated Morning Cron Jobs ─────────────────────────────────────────────
// All times in America/New_York. Pre-approved by CJ — no daily auth needed.

const SCRIPTS_DIR = path.join(WORKSPACE_DIR, 'scripts');

function runPowerShell(scriptName) {
  return new Promise((resolve, reject) => {
    const scriptPath = path.join(SCRIPTS_DIR, scriptName);
    console.log(`[cron] Running ${scriptName}...`);
    execFile('powershell', ['-ExecutionPolicy', 'Bypass', '-File', scriptPath], { timeout: 120000 }, (err, stdout, stderr) => {
      if (err) {
        console.error(`[cron] ${scriptName} failed:`, err.message);
        if (stderr) console.error(`[cron] stderr:`, stderr);
        return reject(err);
      }
      console.log(`[cron] ${scriptName} done.`, stdout.trim().slice(0, 200));
      resolve(stdout);
    });
  });
}

async function callLocalApi(method, apiPath, body) {
  const http = require('http');
  return new Promise((resolve, reject) => {
    const opts = {
      hostname: 'localhost',
      port: PORT,
      path: apiPath,
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-automation-token': AUTOMATION_TOKEN,
      },
    };
    const req = http.request(opts, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        console.log(`[cron] ${method} ${apiPath} → ${res.statusCode}`);
        resolve({ status: res.statusCode, body: data });
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

// 6:00 AM ET — Outlook → Google Calendar sync
cron.schedule('0 6 * * *', async () => {
  console.log('[cron] 6:00 AM — Calendar sync starting');
  try {
    await runPowerShell('export-outlook-calendar.ps1');
    await runPowerShell('sync-outlook-to-google.ps1');
    console.log('[cron] Calendar sync complete');
  } catch (err) {
    console.error('[cron] Calendar sync failed:', err.message);
  }
}, { timezone: 'America/New_York' });

// 6:15 AM ET — Ensure today's podcast episode exists
cron.schedule('15 6 * * *', async () => {
  console.log('[cron] 6:15 AM — Podcast ensure-today starting');
  try {
    await callLocalApi('POST', '/api/podcast/ensure-today', {});
    console.log('[cron] Podcast ensure-today triggered');
  } catch (err) {
    console.error('[cron] Podcast ensure-today failed:', err.message);
  }
}, { timezone: 'America/New_York' });

// 6:30 AM ET — Morning brief → Telegram
cron.schedule('30 6 * * *', async () => {
  console.log('[cron] 6:30 AM — Morning brief starting');
  try {
    await callLocalApi('POST', '/api/brief/send-telegram', {});
    console.log('[cron] Morning brief sent to Telegram');
  } catch (err) {
    console.error('[cron] Morning brief failed:', err.message);
  }
}, { timezone: 'America/New_York' });

console.log('⏰ Morning cron jobs scheduled (America/New_York): 6:00 cal-sync, 6:15 podcast, 6:30 brief');
