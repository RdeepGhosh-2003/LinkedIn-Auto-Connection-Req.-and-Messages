# Suggestions for Update (Future Roadmap)

These two high-leverage conversion multipliers were intentionally separated from **v1.8.0** so the current release stays focused and easy to test. Each section includes the exact schema, flow, and edge cases needed when you're ready to build them.

---

## 1. Auto-Follow-Up Cadence & Gmail Reply Detection Loop

**Why it matters:** Across cold referral outreach, a large share of positive replies come from a polite 1-line follow-up 4–5 business days after the first DM — not the first message itself. Right now, once a row is marked `Sent`, it moves into `Completed` and is never surfaced again.

### Planned Sheet Schema Additions (`Referrals` tab, Columns `O:Q`)
| Column | Header | Purpose |
| :--- | :--- | :--- |
| `O` | `Reply Status` | `Replied` (auto-detected from Gmail), blank otherwise |
| `P` | `Replied At` | Timestamp of the LinkedIn message notification email |
| `Q` | `Follow-Up At` | Auto-set to `DM Sent At + 5 business days` (or blank once replied/followed up) |

### Planned Changes
1. **`google-apps-script/Code.gs`**
   - Add a second lightweight Gmail search in `syncAcceptedConnections()` (or a sibling `syncReplies()` function) targeting LinkedIn message notification emails (verifying exact sender/subject headers on your live Gmail first — e.g., checking `subject:"sent you a message"` or LinkedIn's message-thread HTML metadata).
   - Match the sender against existing `Sent` rows via LinkedIn `/in/<slug>` first, with a unique full-name fallback.
   - Set `Reply Status = "Replied"` and `Replied At = msg.getDate().toISOString()` so no follow-up is ever triggered after someone responds.
   - Extend `listDue` to return a fourth bucket: **`followUp`** (rows where `DM Status === "Sent"`, `Reply Status` is blank, and `now >= Follow-Up At`).
2. **`dashboard.html` / `dashboard.js`**
   - Add a **Follow-Up (Day 5)** section inside the Queue tab with a 1-click **Pre-fill Nudge** button.
   - Default short nudge template (plain, human, zero AI dashes):
     > `Hi {firstName}, just floating this back up in case it got buried. Totally understand if things are busy right now!`
   - Mark `Follow-Up Sent` once clicked (so each contact gets **at most one** bump — never spam twice).

### Guardrails
- Never follow up on rows marked `Replied` or `Skipped`.
- Cap nudges to **1 follow-up per contact** total.
- Verify real LinkedIn DM-reply email headers in your Gmail inbox before enabling automatic `Replied` matching to avoid false positives from group chats or promo mail.

---

## 2. Multi-Resume Role Routing & Acceptance/Reply Rate Analytics

**Why it matters:** Sending a generic resume to both a **Business Analyst** manager and a **Data/MIS** lead leaves conversion on the table. Likewise, without tracking which role titles actually **accept** and **reply**, you burn limited weekly LinkedIn invitation quota on low-yield segments.

### Part A — Multi-Resume Role Routing
Store **2–3 named resume slots** locally in `chrome.storage.local` (staying under extension storage limits, or switching to IndexedDB if storing >3 MB total):

| Slot | Example Filename | Auto-Selected When `Current` / Draft Matches |
| :--- | :--- | :--- |
| Default / General | `RajdeepGhosh.pdf` | Fallback when no specific rule matches |
| Data / BI Analyst | `RajdeepGhosh_DataAnalyst.pdf` | `data analyst`, `analytics`, `power bi`, `sql`, `bi` |
| Business Analyst | `RajdeepGhosh_BusinessAnalyst.pdf` | `business analyst`, `product`, `strategy`, `ops`, `category` |
| MIS / Reporting | `RajdeepGhosh_MIS.pdf` | `mis`, `reporting`, `excel`, `automation`, `operations` |

- Show which resume slot was chosen on each Queue card (with a manual override dropdown before clicking Pre-fill).
- Pass the matched slot's base64 PDF into `linkedin_dm.js` during `PREFILL_MESSAGE_AND_RESUME` / `PREFILL_OPEN_COMPOSER`.

### Part B — Acceptance & Reply Rate Analytics
Add an **Insights** tab (or compact stats panel) in `dashboard.html` computed directly from the Sheet's `Match Reason`, `Current`, `Company`, `Status`, `DM Status`, and `Reply Status` columns:
- **Acceptance Rate by Role Bucket** (`HR / Recruiter`, `Manager`, `Lead / Director`, `Senior IC`)
- **Acceptance Rate by Company** (spot which companies respond fast vs. ignore invites)
- **DM Reply Rate by Role Bucket** (once Section 1's `Reply Status` is live)
- **Weekly Invite Efficiency Score:** highlight the top-converting keywords so you can trim weak keywords in the popup's **Sheet & Rules** tab.

### Guardrails
- Keep resumes **strictly local** (never upload to Google Drive or commit to Git).
- Move resume blobs from `chrome.storage.local` to **IndexedDB** if storing 3+ PDFs (each ~300 KB–2 MB) so you never hit Chrome's `10 MB` `storage.local` ceiling.
