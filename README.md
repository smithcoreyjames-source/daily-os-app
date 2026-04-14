# CJS Labs — Daily OS

Corey Smith's operator dashboard. Tasks, projects, daily focus, and priority intelligence — all local, no cloud required.

---

## Quick Start

### 1. Set your password

Copy the example env file and set your password:

```bash
cd C:\Users\smith\.openclaw\workspace\daily-os-app
copy .env.example .env
```

Then open `.env` in any text editor and set:

```
APP_PASSWORD=your-chosen-password
SESSION_SECRET=any-random-string-you-make-up
```

> **Note:** `.env` is git-ignored. Never commit it.

### 2. Install & run

```bash
npm install
npm start
```

Open: **http://localhost:3737**

You'll be prompted for your password on first visit. The session persists for 7 days, so you won't be asked again until then (or until you log out).

---

## Password Setup (exact steps)

1. Open `C:\Users\smith\.openclaw\workspace\daily-os-app\.env`
2. Change `APP_PASSWORD=changeme` to whatever password you want
3. Change `SESSION_SECRET=replace-with-a-random-secret` to any random string (e.g. mash the keyboard — it just needs to be unpredictable)
4. Save the file and restart the server: `npm start`

That's it. Anyone visiting the app will be asked for the password before anything loads.

---

## Logging Out

Click **Logout** in the top-right of the nav bar. You'll be returned to the login screen.

---

## Changing the Password

1. Edit `APP_PASSWORD` in `.env`
2. Restart the server (`Ctrl+C` then `npm start`)
3. Existing sessions are still valid until they expire or users log out — restart the server to invalidate all sessions immediately (in-memory sessions are cleared on restart)

---

## Views

| View | What it does |
|------|-------------|
| **Dashboard** | Stats, daily quote, Today's Focus (with drag-drop), calendar placeholder, top-priority task list, overdue alerts |
| **Daily Focus** | Set today's 3 priorities with drag-drop reordering, Carl's suggestions, frog treatment for #1. Full history below. |
| **Tasks** | Full task list with score-based sorting, filters, inline done marking, add/edit/delete. Tasks are draggable to Today's Focus. |
| **Projects** | All projects with priority, goal, open task count, notes. Add/edit/delete. |

---

## How Data Is Stored

All data lives as plain JSON in `./data/`:
- `tasks.json`
- `projects.json`
- `focus.json`

Changes from the UI are saved immediately. Back up or sync by copying those files.

---

## Scoring Logic

**Base score** (used in task table): `(Urgency × 2) + (Importance × 2) + Goal Alignment` · Max = 25

**Suggestion score** (used for Carl's picks, adds signals):
- Overdue: +10
- Due today/tomorrow: +7
- Due within 3 days: +4
- Due within 7 days: +2
- Status = In Progress: +3

Carl suggests, you decide. Override is always one click away.

---

## Stack

- **Node.js + Express** — local API server on port 3737
- **express-session** — server-side session for login state (7-day cookie)
- **dotenv** — password and secret loaded from `.env`, never in frontend code
- **Vanilla HTML/CSS/JS** — no framework, no build step
- **JSON files** — dead-simple persistence, editable directly

---

## Phase 1.1 Features

### Drag-and-Drop — Tasks → Today's Focus
- Drag any task from the **Top Priority Tasks** list on the dashboard directly onto a Today's Focus slot (#1, #2, #3).
- The slot updates instantly and saves to disk.

### Drag-and-Drop — Reorder Today's Focus
- On the **Daily Focus** view, drag priority cards to swap their positions.
- Saves automatically on drop.

### Carl's Priority Suggestions
- The app scores tasks using urgency, importance, goal alignment, due date proximity, and status (`In Progress` gets a boost).
- Suggestions appear as chips in the dashboard focus card and as one-click fill buttons in the focus modal.
- Click **⚡ Suggest** to auto-fill any empty priority slots. You can override anything manually.

### Eat the Frog
- Priority #1 in Today's Focus always gets the frog treatment — green border, "Eat the Frog" label.
- Inspired by Brian Tracy: tackle the hardest, highest-impact task first.

### CJS Labs Branding
- Black + green aesthetic throughout. Clean, operator-focused, no clutter.
- Nav updated to "CJS Labs / Daily OS".

### Daily Quote
- One rotating productivity/personal growth quote at the top of the dashboard.
- Sources: *The Slight Edge*, *The One Thing*, *Eat That Frog*.
- Rotates daily. Subtle — never in the way.

### Calendar & Focus Blocks (Placeholder)
- Dashboard section reserved for future Outlook / Google Calendar integration.
- Currently shows auto-suggested focus blocks based on your task data.
