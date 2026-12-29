# LinkedIn Referral Connector & Referral Message Queue

A Chrome/Edge (Manifest V3) extension + Google Apps Script workflow that automates referral networking on LinkedIn end-to-end — safely keeping you in control before any DM is sent.

```text
LinkedIn People / Company Search
   ↓  (filter HR / Managers / Leads / Directors / Senior+, skip interns)
Send Connection Requests  →  Log to Google Sheet (Name, URL, Current, Company, Ex, Location)
   ↓
Gmail Acceptance Sync (Google Apps Script, every 3 hours in the cloud)
   ↓  (marks Status = "Connected" + Connected At timestamp)
Wait 3 Hours  →  Referral Message Queue Dashboard (2-column view)
   ↓  (1-click "Generate & Pre-fill")
Open LinkedIn Profile → More → Save to PDF ("Name - Company.pdf" in Profiles/)
   ↓
Open Gemini "Referrals !" Notebook → Company Chat (reuse or create)
   → Select Neon (High) → Upload PDF → Invoke @linkedin-outreach-drafter skill
   → Strip metadata header, PDF citation chips & em/en-dashes
   ↓
Save clean draft to Google Sheet → Open LinkedIn DM → Pre-fill text + attach Resume PDF
   ↓
Review & 1-click Send (never auto-sends DMs!)
```

---

## Features

### 1. Targeted Connection Requests (`popup.html`, `content.js`, `shared/defaults.js`)
- Filters for **HR / Talent Acquisition / Recruiters**, **Managers**, **Team Leads / Tech Leads**, **Directors / Heads / VPs**, and **Senior+ / SDE 2+** roles.
- Strictly **skips interns, trainees, students, freshers**, and former-only employees (e.g. `Ex-Flipkart`).
- Supports connecting with `Follow`-only profiles via **Profile → More → Connect**.
- Scrapes `Current`, `Company`, `Ex` (past roles from Experience), and clean `Location` — automatically stripping `<Name> and N other mutual connection(s)` text.
- Sends requests without a note by default (or optional `{firstName}` template).
- Configurable **Max per run** (default `15`, max `50`), **Max pages** (default `5`, max `20`), **Dry Run** mode, duplicate skipping, and random delays (`5–8s`).
- **Development / v1.7.0:** Live Accepted-Connection Auto-Watcher (`chrome.alarms` + `chrome.notifications`) — zero-email desktop alerts with **`Prepare DM + Resume`** button, live toolbar badge count, first-run baseline seeding (no alert bursts), and optional **Auto-Prepare Draft** / **Auto-Prepare & Pre-fill** sequential modes (still never auto-sends LinkedIn DMs).
- **Gmail Acceptance Sync (Google Apps Script, cloud):** Recommended **Every 15 minutes** (or hourly/3h). Checks Primary, Social, Promotions, Updates, and All Mail (`from:invitations@linkedin.com`).
- **Flexible delay:** Wait `3` hours or set **Delay Hours = `0`** for instant Queue readiness.

### 2. Google Sheet Logging & Accepted-Invitation Sync (`google-apps-script/Code.gs`)
- Preserves existing Web App webhook (`doGet` / `doPost`: `ping`, `append`, `listDue`, `updateDm`) with duplicate prevention by LinkedIn profile URL.
- **Automated Gmail → Sheet sync (`syncAcceptedConnections`):**
  - Parses both **single** (`accepted your invitation`) and **digest** emails from `invitations@linkedin.com`.
  - Ignores incoming `"I want to connect"` invites (zero false positives).
  - Matches rows by LinkedIn `/in/<slug>` URL first, with a unique full-name fallback for changed vanity URLs.
  - Marks `Status = Connected` and records `Connected At` timestamp.
  - Includes a **LinkedIn Sync** menu inside Google Sheets + `setupEvery3HoursTrigger()` to run 24/7 in Google's cloud.
- Sheet schema (`Referrals` tab, columns `A:N`):
  `Name | Profile URL | Current | Company | Ex | Location | Status | Match Reason | Connected At | Timestamp | DM Status | DM Sent At | Draft Message | Profile PDF`

### 3. Referral Message Queue Dashboard (`dashboard.html`, `dashboard.css`, `dashboard.js`)
- Full-page **2-column** dashboard opened via **Queue ↗** in the extension header.
- Buckets connected contacts into **Due Now (≥ 3h)**, **Countdown (< 3h)**, and **Completed (Sent / Skipped)** with live timers.
- **Single smart action button** per due card:
  - Empty draft box → **`Generate & Pre-fill`** (runs full PDF → Gemini → LinkedIn DM pre-fill).
  - Draft already present → **`Pre-fill Draft + Resume`** (clear the draft box to regenerate anytime).
- **Unified `Profiles` folder:** Saves downloaded profile PDFs named **`Name - Company.pdf`** directly into your chosen folder (e.g. `Profiles/` or a Google Drive–synced folder) via the File System Access API, with `Downloads\Profiles\` fallback.
- Stores your **Resume PDF** locally in Chrome storage (max 3 MB) and attaches it directly into LinkedIn's document upload input.

### 4. Gemini Web UI & LinkedIn DM Automation (`gemini_content.js`, `linkedin_dm.js`)
- Navigates into your **`Referrals !`** Gemini Notebook, finds/reuses the **Past chats** entry matching the contact's company (or starts a new chat), and enforces **Model = `Neon`** and **Thinking level = `High`** via the live inline `<gem-menu>`.
- Handles LinkedIn's `/ambry/` inline PDF URLs and Chrome `downloads` events reliably (with MV3 HTTPS re-fetch + dashboard page `XMLHttpRequest` fallback).
- Triggers the real **`@linkedin-outreach-drafter`** skill chip via `@`-mention and respects an empty prompt box (zero silent fallback prompt).
- **Clean reply post-processing:** Strips `Detected Persona:` / `Highlighted Details:` headers, removes inline `.pdf` citation chips, replaces AI-tell em/en-dashes (`—`/`–`) with natural commas, and normalizes curly quotes while preserving paragraph breaks.
- Works on both LinkedIn **`/in/*`** overlay bubbles and full-page **`/messaging/*`** compose views, verifying text insertion and a new attachment preview chip before leaving the DM ready for your **1-click Send**.

### 5. Live Auto-Watcher & Auto-Prepare (`manifest.json` v1.7.0, `background.js`, `dashboard.*`)
- Polls your Sheet every N minutes (default `5m`) via `chrome.alarms` while Chrome is open — **zero extra emails**.
- Updates the extension toolbar badge with the live **Due Now** count (when no connection-request run is active).
- Baselines existing due contacts on the first check so you never get spammed with old alerts or runaway tab bursts.
- Three modes under **Queue ↗ → Setup → Auto-Watcher & Auto-Prepare**:
  - **Notify me (clickable toast):** Native Windows/Chrome notification with **`Prepare DM + Resume`** and **`Open Queue`** buttons.
  - **Auto-Prepare Draft:** Automatically runs PDF → Gemini → saves draft to Sheet one contact at a time, then notifies you to click **`Pre-fill DM + Resume`**.
  - **Auto-Prepare & Pre-fill:** Runs PDF → Gemini → LinkedIn DM + Resume pre-fill sequentially, pauses immediately on any login/verification check, and notifies when ready for **1-click Send**.

---

## Setup Guide

### 1. Load the Extension in Chrome / Edge
1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode** (top-right).
3. Click **Load unpacked** and select this repository folder.
4. *(Recommended)* Under **Details**, turn ON **Allow access to file URLs** (fallback for reading PDFs from `Downloads`).
5. Pin **LinkedIn Referral Connector** to the toolbar.

### 2. Deploy Google Apps Script
1. Create or open your Google Sheet → **Extensions → Apps Script**.
2. Paste [`google-apps-script/Code.gs`](./google-apps-script/Code.gs) into `Code.gs` and click **Save**.
3. Click **Deploy → New deployment → Web app**:
   - **Execute as:** `Me`
   - **Who has access:** `Anyone`
   - *(When updating later: **Deploy → Manage deployments → Edit → Version: New version → Deploy** so your `/exec` URL stays the same.)*
4. Run `syncAcceptedConnections` once to grant Gmail + Sheets permissions, then run `setupEvery3HoursTrigger` (or use the **LinkedIn Sync** menu in the Sheet).
5. Paste both your **Google Sheet Link** and the **`/exec` Web App URL** into the extension's **Sheet & Rules** tab.

### 3. Configure LinkedIn & Queue Setup
1. In LinkedIn **Settings → Notifications → Connecting → Invitations to connect**, set **Email** to **On** and frequency to **Individual** (for accurate 3-hour timers instead of digests).
2. Click the extension → **Queue ↗ → Setup**:
   - Click **Choose Profiles Folder** and select the local `Profiles` folder (or a Google Drive–synced folder).
   - Upload your **Resume PDF** (kept locally in Chrome storage).
   - Confirm **Wait hours** (`3`), **Notebook Name** (`Referrals !`), **Notebook URL**, **Model** (`Neon`), **Thinking Level** (`High`), **Skill Name** (`linkedin-outreach-drafter`), and leave **Prompt** blank if you want only PDF + `@skill` chip sent.
   - Click **Save Settings**.

---

## Project Structure

```text
linkedin-referral-connector/
├── manifest.json                 # Manifest V3 config (v1.8.0)
├── background.js                 # Service worker: Apps Script sync, PDF capture & pipeline orchestration
├── content.js                    # LinkedIn People/Company card parser & safe Connect runner
├── linkedin_dm.js                # LinkedIn Save to PDF + DM pre-fill & Resume PDF attach
├── gemini_content.js             # Gemini Notebook, Neon High, @skill chip & reply cleanup
├── dashboard.html / .css / .js   # Full-page 2-column Referral Message Queue & Setup UI
├── popup.html / .css / .js       # Extension popup (Run, Log, Sheet & Rules, Queue button)
├── shared/
│   └── defaults.js               # Role filters, intern exclusions, URL & text cleaners
├── google-apps-script/
│   └── Code.gs                   # Sheet webhook + 3-hour Gmail sync + DM queue endpoints
├── icons/                        # Extension icons (16, 48, 128 px)
├── .gitignore                    # Excludes Profiles/, exports/, *.pdf, *.csv, secrets
└── README.md
```

---

## Development Timeline

- **2026-12-21** — Initial Chrome extension v1.0.0: role filtering, intern exclusion, local logging, popup UI, and Google Apps Script webhook (`Code.gs`).
- **2026-12-22** — Company search lookup, `Follow`-only profile connect flow, live popup filters, and **Gmail → Google Sheet accepted-invitation sync** (`syncAcceptedConnections`, single + digest emails, 3-hour cloud trigger).
- **2026-12-23** — Experience (`Ex`) column scraping & v1.5.0 schema; **v1.6.0 Referral Message Queue** (`dashboard.*`, `linkedin_dm.js`, `gemini_content.js`, `listDue`/`updateDm`); live DOM fixes for Gemini `Referrals !` notebook, company chats, inline `<gem-menu>` (`Neon` + `High`), `@linkedin-outreach-drafter` skill chip, empty prompt respect, unified `Profiles/` naming (`Name - Company.pdf`), `/ambry/` + MV3 PDF fetch, `/messaging/*` compose pre-fill + resume attach, and single smart Queue button.
- **2026-12-24** — Clean Gemini outreach replies (strip `Detected Persona:` preamble, inline `.pdf` citations, replace em/en-dashes and curly quotes), 2-column Queue dashboard layout, and strip `<Name> and N other mutual connection(s)` from `Current` role across `content.js`, `defaults.js`, and `Code.gs`.
- **2026-12-25** — Added `.gitignore` (protecting personal profile PDFs & CSV exports) and updated `README.md`.
- **2026-12-29** — v1.7.0 Live Accepted-Connection Auto-Watcher (`chrome.alarms` + `chrome.notifications`, toolbar due-count badge, first-run baseline seeding, clickable **`Prepare DM + Resume`** toast, and opt-in **Auto-Prepare Draft** / **Auto-Prepare & Pre-fill** sequential modes); dynamic `delayHours` labels (supports `0h` instant mode) and **Check Now** / **Test Notification** controls in Setup.
- **2026-12-29 (v1.8.0)** — Persistent `lrc_auto_queue` (survives MV3 restarts), numbered Gemini chat rotation (`Company #1`, `#2`…) with auto-delete after Nth profile (default `6`, strictly after saving draft to Sheets), draft safety gate (Markdown stripping, trailing meta cleanup, `[placeholder]` & first-name mismatch blocking, >650-char warning), `draftMessage` wipe guard, **auto-`Mark Sent`** on LinkedIn Send click, **Queue priority sorting** (`HR/HM` → `Manager` → `Lead/Dir`) + **daily same-company cap warning**, **dedicated unfocused Worker Window**, **Batch `Prepare Next N`** mode, Queue **`Profiles` folder reconnect banner**, **1-click Gemini Skill Self-Check**, optional **high-signal phone push** (`ntfy` / `Telegram` / `Discord`) in `Code.gs`, and [`SUGGESTIONS_FOR_UPDATE.md`](./SUGGESTIONS_FOR_UPDATE.md).

---

## Privacy & Safety Notes

- Downloaded profile PDFs (`Profiles/`) and exported CSVs (`exports/`) are strictly excluded via `.gitignore` and never committed.
- Your **Resume PDF** is stored locally in `chrome.storage.local` and only attached when you trigger DM pre-fill on LinkedIn.
- The extension **never auto-sends LinkedIn DMs** and **never bypasses** login prompts, CAPTCHAs, or LinkedIn rate limits.
