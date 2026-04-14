# Google Calendar Setup

## One-time setup (5 min)

### 1. Create OAuth2 credentials in Google Cloud Console

1. Go to https://console.cloud.google.com/
2. Create a project (or reuse an existing one)
3. Enable the **Google Calendar API** (APIs & Services → Library → search "Google Calendar API")
4. Go to **APIs & Services → Credentials → Create Credentials → OAuth 2.0 Client ID**
5. Application type: **Web application**
6. Add Authorized redirect URI: `http://localhost:3737/api/calendar/callback`
7. Download the JSON — rename it to **`google-credentials.json`** and place it in this `data/` folder

### 2. Connect in the app

1. Restart the server (`npm start`)
2. Open the Dashboard — the Calendar section will show a **"Connect Google Calendar"** button
3. Click it — your browser will open Google's consent screen
4. Sign in as `smithcoreyjames` and grant calendar read access
5. Google will redirect back to the app automatically and save your token

That's it. The app will use `smithcoreyjames` primary calendar from now on.

---

**Token file:** `data/google-token.json` (auto-created after auth — do not share)  
**Workout detection:** Events named `Block UT` are highlighted as workout blocks  
**Deep work windows:** Open gaps ≥ 90 min between 7 AM–8 PM are surfaced as deep work opportunities
