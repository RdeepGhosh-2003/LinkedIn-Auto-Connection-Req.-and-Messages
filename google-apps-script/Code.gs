/**
 * Google Apps Script for LinkedIn Referral Connector & Accepted-Connection Sync
 *
 * Setup (if updating an existing Web App deployment):
 * 1. Open your Google Sheet -> Extensions -> Apps Script.
 * 2. Replace all code in Code.gs with this entire file and click Save.
 * 3. To keep your existing Chrome extension Web App URL:
 *    Deploy -> Manage deployments -> Edit (pencil) -> Version: New version -> Deploy.
 *    (If deploying for the first time: Deploy -> New deployment -> Web app ->
 *     Execute as: Me | Who has access: Anyone -> Deploy, and copy the /exec URL
 *     into the extension's "Sheet & Rules" tab.)
 * 4. Enable the 3-hour LinkedIn acceptance sync:
 *    - In the Apps Script toolbar dropdown, select `syncAcceptedConnections` and
 *      click Run once to approve Gmail + Sheets permissions.
 *    - Then select `setupEvery3HoursTrigger` and click Run once (or use the
 *      "LinkedIn Sync" menu in your Sheet after refreshing it).
 */

const SHEET_NAME = "Referrals";
const HEADERS = [
  "Name",
  "Profile URL",
  "Current",
  "Company",
  "Ex",
  "Location",
  "Status",
  "Match Reason",
  "Connected At",
  "Timestamp",
  "DM Status",
  "DM Sent At",
  "Draft Message",
  "Profile PDF"
];
const COL_NAME = 1;           // A (index 0)
const COL_PROFILE_URL = 2;    // B (index 1)
const COL_CURRENT = 3;        // C (index 2)
const COL_COMPANY = 4;        // D (index 3)
const COL_EX = 5;             // E (index 4)
const COL_LOCATION = 6;       // F (index 5)
const COL_STATUS = 7;         // G (index 6)
const COL_REASON = 8;         // H (index 7)
const COL_CONNECTED_AT = 9;   // I (index 8)
const COL_TIMESTAMP = 10;     // J (index 9)
const COL_DM_STATUS = 11;     // K (index 10)
const COL_DM_SENT_AT = 12;    // L (index 11)
const COL_DRAFT_MSG = 13;     // M (index 12)
const COL_PROFILE_PDF = 14;   // N (index 13)

// Optional: only needed if you run this script standalone instead of Extensions -> Apps Script
const SPREADSHEET_ID = "";

// Accepted-invitation email sync settings
const CONNECTED_STATUS = "Connected";
const GMAIL_QUERY = "from:invitations@linkedin.com newer_than:45d";
const GMAIL_MAX_THREADS = 100;
const PROCESSED_IDS_PROP = "LRC_PROCESSED_MSG_IDS";
const MAX_STORED_MSG_IDS = 350; // Keeps property value safely under Apps Script's 9 KB limit
const AUTO_ADD_UNKNOWN_ACCEPTS = true;   // true = add manually connected acceptances not yet in Sheet
const AUTO_ADD_HIGH_SIGNAL_ONLY = false; // false = add all manual acceptances
const MANUAL_ACCEPT_REASON = "Manual connection (from Gmail)";
// Optional high-signal phone push notifications (zero email clutter!)
// Set PUSH_PROVIDER to "ntfy", "telegram", or "discord" and fill ONLY that provider's field.
const PUSH_PROVIDER = "none";         // "none" | "ntfy" | "telegram" | "discord"
const PUSH_HIGH_SIGNAL_ONLY = true;   // true = HR/Recruiter/Hiring Manager/Manager/Director/Head/VP only
const NTFY_TOPIC = "";                // e.g. "your-private-referral-topic-9x2" (app: ntfy.sh)
const TELEGRAM_BOT_TOKEN = "";        // from @BotFather (keep private!)
const TELEGRAM_CHAT_ID = "";          // your numeric Telegram chat ID
const DISCORD_WEBHOOK_URL = "";       // Discord channel webhook URL

const HIGH_SIGNAL_ROLE_RE =
  /\b(hr|human resource|talent acquisition|recruiter|recruiting|recruitment|hrbp|people partner|hiring manager|campus hiring|manager|director|head of|vp|avp|svp|vice president|chief|principal)\b/i;

const SYNC_HANDLER_NAME = "syncAcceptedConnections";
const SYNC_INTERVAL_HOURS = 3; // Recommended in UI: Minutes timer -> Every 15 minutes (or hourly)

function getSpreadsheet() {
  return SPREADSHEET_ID
    ? SpreadsheetApp.openById(SPREADSHEET_ID)
    : SpreadsheetApp.getActiveSpreadsheet();
}

function getOrCreateSheet() {
  const ss = getSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight("bold");
    sheet.setFrozenRows(1);
  } else {
    // Ensure expected column headers exist in I–N without touching existing data
    const headerUpdates = [
      [COL_CONNECTED_AT, "Connected At"],
      [COL_TIMESTAMP, "Timestamp"],
      [COL_DM_STATUS, "DM Status"],
      [COL_DM_SENT_AT, "DM Sent At"],
      [COL_DRAFT_MSG, "Draft Message"],
      [COL_PROFILE_PDF, "Profile PDF"]
    ];
    for (const [col, label] of headerUpdates) {
      const cell = sheet.getRange(1, col);
      if (!String(cell.getValue() || "").trim()) {
        cell.setValue(label).setFontWeight("bold");
      }
    }
  }
  return sheet;
}

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu("LinkedIn Sync")
    .addItem("Sync accepted connections now", SYNC_HANDLER_NAME)
    .addItem("Backfill manual accepts (last 45d, no push)", "backfillManualAcceptsNoPush")
    .addSeparator()
    .addItem("Enable auto-sync (every 3 hours)", "setupEvery3HoursTrigger")
    .addItem("Stop auto-sync", "removeAcceptedSyncTriggers")
    .addSeparator()
    .addItem("Test phone push notification", "testPushNotification")
    .addToUi();
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return jsonResponse({ ok: true, message: "LinkedIn Referral Connector webhook is live." });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : "{}";
    const payload = JSON.parse(raw);

    if (payload.action === "ping") {
      getOrCreateSheet();
      return jsonResponse({ ok: true, message: "Connected to sheet successfully." });
    }

    if (payload.action === "append" && Array.isArray(payload.rows)) {
      const sheet = getOrCreateSheet();
      const lastRow = sheet.getLastRow();
      const existingUrls = new Set();

      if (lastRow > 1) {
        const urlValues = sheet.getRange(2, COL_PROFILE_URL, lastRow - 1, 1).getValues();
        for (const [val] of urlValues) {
          if (val) existingUrls.add(normalizeUrl(val));
        }
      }

      const toAdd = [];
      let skippedDuplicates = 0;

      for (const r of payload.rows) {
        const cleanUrl = normalizeUrl(r.profileUrl || "");
        if (cleanUrl && existingUrls.has(cleanUrl)) {
          skippedDuplicates++;
          continue;
        }
        if (cleanUrl) existingUrls.add(cleanUrl);

        const company = r.company || "";
        const hasSplit = typeof r.current === "string" || typeof r.ex === "string";
        const split = hasSplit
          ? {
              current: cleanCurrentRoleServer(r.current || "", company),
              ex: String(r.ex || "")
                .split(/\s*\|\s*/)
                .map((s) => formatExEntryServer(s))
                .filter(Boolean)
                .join(", ")
            }
          : splitDesignationServer(r.designation || "", company);

        toAdd.push([
          cleanPersonNameServer(r.name || ""),
          r.profileUrl || "",
          split.current,
          company,
          split.ex,
          cleanLocationServer(r.location || ""),
          r.status || "",
          r.reason || "",
          "", // Connected At (populated by syncAcceptedConnections)
          r.timestamp || new Date().toISOString(),
          "", // DM Status
          "", // DM Sent At
          "", // Draft Message
          ""  // Profile PDF
        ]);
      }

      if (toAdd.length > 0) {
        sheet.getRange(sheet.getLastRow() + 1, 1, toAdd.length, HEADERS.length).setValues(toAdd);
      }

      return jsonResponse({
        ok: true,
        added: toAdd.length,
        skippedDuplicates: skippedDuplicates
      });
    }

    if (payload.action === "listDue") {
      const sheet = getOrCreateSheet();
      const lastRow = sheet.getLastRow();
      const delayHours = Math.max(0, Number(payload.delayHours ?? 3));
      const delayMs = delayHours * 3600 * 1000;
      const nowMs = Date.now();

      const due = [];
      const waiting = [];
      const done = [];

      if (lastRow > 1) {
        const rows = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          const status = String(row[COL_STATUS - 1] || "").trim();
          if (status.toLowerCase() !== CONNECTED_STATUS.toLowerCase()) continue;

          const connectedAtRaw = row[COL_CONNECTED_AT - 1];
          const connectedAtStr = connectedAtRaw instanceof Date
            ? connectedAtRaw.toISOString()
            : String(connectedAtRaw || "").trim();
          const connectedMs = connectedAtStr ? Date.parse(connectedAtStr) : NaN;
          const dmStatus = String(row[COL_DM_STATUS - 1] || "").trim();
          const dmSentAtRaw = row[COL_DM_SENT_AT - 1];
          const dmSentAt = dmSentAtRaw instanceof Date
            ? dmSentAtRaw.toISOString()
            : String(dmSentAtRaw || "").trim();

          const item = {
            rowNumber: i + 2,
            name: String(row[COL_NAME - 1] || "").trim(),
            profileUrl: String(row[COL_PROFILE_URL - 1] || "").trim(),
            current: String(row[COL_CURRENT - 1] || "").trim(),
            company: String(row[COL_COMPANY - 1] || "").trim(),
            ex: String(row[COL_EX - 1] || "").trim(),
            location: String(row[COL_LOCATION - 1] || "").trim(),
            status: status,
            connectedAt: connectedAtStr,
            dueAt: Number.isFinite(connectedMs) ? new Date(connectedMs + delayMs).toISOString() : "",
            dmStatus: dmStatus,
            dmSentAt: dmSentAt,
            draftMessage: String(row[COL_DRAFT_MSG - 1] || ""),
            profilePdf: String(row[COL_PROFILE_PDF - 1] || "")
          };

          const dmLower = dmStatus.toLowerCase();
          if (dmLower === "sent" || dmLower === "skipped") {
            done.push(item);
          } else if (Number.isFinite(connectedMs) && nowMs >= connectedMs + delayMs) {
            due.push(item);
          } else if (!connectedAtStr) {
            // Connected but missing timestamp — surface as due so user isn't stuck
            due.push(item);
          } else {
            waiting.push(item);
          }
        }
      }

      return jsonResponse({
        ok: true,
        delayHours: delayHours,
        serverTime: new Date(nowMs).toISOString(),
        due: due,
        waiting: waiting,
        done: done
      });
    }

    if (payload.action === "updateDm") {
      const sheet = getOrCreateSheet();
      const lastRow = sheet.getLastRow();
      const targetUrl = normalizeUrl(payload.profileUrl || "");
      const targetSlug = extractProfileSlug(payload.profileUrl || "");
      if (!targetUrl && !targetSlug) {
        return jsonResponse({ ok: false, error: "profileUrl is required for updateDm." });
      }
      if (lastRow <= 1) {
        return jsonResponse({ ok: false, error: "No rows found in sheet." });
      }

      const urls = sheet.getRange(2, COL_PROFILE_URL, lastRow - 1, 1).getValues();
      let matchRow = -1;
      for (let i = 0; i < urls.length; i++) {
        const val = String(urls[i][0] || "");
        if (normalizeUrl(val) === targetUrl || (targetSlug && extractProfileSlug(val) === targetSlug)) {
          matchRow = i + 2;
          break;
        }
      }
      if (matchRow === -1) {
        return jsonResponse({ ok: false, error: "Matching profile URL not found in sheet." });
      }

      if (typeof payload.dmStatus === "string") {
        sheet.getRange(matchRow, COL_DM_STATUS).setValue(payload.dmStatus);
      }
      if (typeof payload.dmSentAt === "string") {
        sheet.getRange(matchRow, COL_DM_SENT_AT).setValue(payload.dmSentAt);
      }
      if (typeof payload.draftMessage === "string") {
        sheet.getRange(matchRow, COL_DRAFT_MSG).setValue(payload.draftMessage);
      }
      if (typeof payload.profilePdf === "string") {
        sheet.getRange(matchRow, COL_PROFILE_PDF).setValue(payload.profilePdf);
      }

      // Phase 2: fill blank profile columns from live profile scrape (never overwrite existing data)
      const fillIfBlank = (col, val) => {
        if (typeof val !== "string") return;
        const cleaned = val.trim();
        if (!cleaned) return;
        const cell = sheet.getRange(matchRow, col);
        if (!String(cell.getValue() || "").trim()) {
          cell.setValue(cleaned);
        }
      };
      const existingComp = String(sheet.getRange(matchRow, COL_COMPANY).getValue() || "").trim();
      const effectiveComp =
        (typeof payload.company === "string" && payload.company.trim()) || existingComp;
      fillIfBlank(COL_NAME, payload.name ? cleanPersonNameServer(payload.name) : "");
      fillIfBlank(COL_COMPANY, payload.company);
      fillIfBlank(
        COL_CURRENT,
        payload.current ? cleanCurrentRoleServer(payload.current, effectiveComp) : ""
      );
      fillIfBlank(COL_EX, payload.ex);
      fillIfBlank(COL_LOCATION, payload.location ? cleanLocationServer(payload.location) : "");

      return jsonResponse({ ok: true, rowNumber: matchRow });
    }

    return jsonResponse({ ok: false, error: "Unsupported action." });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    lock.releaseLock();
  }
}

// ---------- Accepted Invitation Gmail -> Sheet Sync ----------

function normalizeUrl(url) {
  return String(url || "").trim().toLowerCase().replace(/\/+$/, "");
}

function safeDecode(text) {
  try {
    return decodeURIComponent(text);
  } catch (err) {
    return text;
  }
}

function extractProfileSlug(text) {
  const match = String(text || "").match(/linkedin\.com\/(?:comm\/)?in\/([a-zA-Z0-9_%-]+)/i);
  if (!match) return "";
  return safeDecode(match[1]).toLowerCase().replace(/\/+$/, "");
}

function extractAllProfileSlugs(htmlBody, plainBody) {
  const slugs = new Set();
  const re = /linkedin\.com\/(?:comm\/)?in\/([a-zA-Z0-9_%-]+)/gi;
  for (const body of [htmlBody || "", plainBody || ""]) {
    let m;
    while ((m = re.exec(body)) !== null) {
      const slug = safeDecode(m[1]).toLowerCase().replace(/\/+$/, "");
      if (slug) slugs.add(slug);
    }
    re.lastIndex = 0;
  }
  return Array.from(slugs);
}

function cleanPersonNameServer(raw) {
  return String(raw || "")
    .replace(/\s+/g, " ")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim()
    .replace(/^View\s+/i, "")
    .replace(/['’]s profile$/i, "")
    .replace(/\s*[•·|].*$/i, "")
    .replace(/\s+Status is\s+(online|reachable|offline).*$/i, "")
    .replace(/\s+Verified.*$/i, "")
    .trim();
}

function normalizeRoleCompareServer(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\bhuman resources?\b/g, "hr")
    .replace(/\binternet\s+pvt\.?\s*ltd\.?\b/g, "")
    .replace(/\bpvt\.?\s*ltd\.?\b/g, "")
    .replace(/\bprivate\s+limited\b/g, "")
    .replace(/\blimited\b/g, "")
    .replace(/\bltd\.?\b/g, "")
    .replace(/\s*@\s*/g, " at ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function cleanLocationServer(raw) {
  let loc = String(raw || "")
    .replace(/\s+/g, " ")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim();
  if (!loc) return "";
  const parts = loc
    .split(/\s*,\s*/)
    .map((p) => p.trim())
    .filter((p) => p && !/^india$/i.test(p));
  loc = parts.join(", ").replace(/\s*,\s*$/, "").trim();
  return /^india$/i.test(loc) ? "" : loc;
}

function escapeRegexServer(str) {
  return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function cleanCurrentRoleServer(rawCurrent, company) {
  const text = String(rawCurrent || "")
    .replace(/\s+/g, " ")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim();
  if (!text) return "";
  const cleanComp = String(company || "").trim();
  const compEsc = cleanComp ? escapeRegexServer(cleanComp) : "";
  const suffix =
    "(?:\\s+(?:india|fashion|internet(?:\\s+pvt\\.?\\s*ltd\\.?)?|pvt\\.?\\s*ltd\\.?|private\\s+limited|limited|ltd\\.?|technologies|tech|group|labs|global))?";

  return text
    .split(/\s*\|\s*/)
    .map((seg) => {
      let s = seg.trim();
      if (!s) return "";
      if (/\bmutual\s+connections?\b/i.test(s)) return "";
      if (!cleanComp) return s;
      if (new RegExp("^" + compEsc + suffix + "$", "i").test(s)) return "";
      s = s.replace(new RegExp("\\s*(?:\\bat\\b|@)\\s*" + compEsc + suffix + "(?=\\s*$|\\s*[,;)])", "gi"), "");
      s = s.replace(new RegExp("\\s*[-–—]\\s*" + compEsc + suffix + "\\s*$", "gi"), "");
      s = s.replace(new RegExp("\\s*,\\s*" + compEsc + suffix + "\\s*$", "gi"), "");
      return s.replace(/\s+/g, " ").replace(/[\s,–—-]+$/, "").trim();
    })
    .filter(Boolean)
    .join(" | ");
}

function formatExEntryServer(rawSeg) {
  const s = String(rawSeg || "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  const m = s.match(/^(.+?)\s*(?:\bat\b|@)\s*(.+)$/i);
  return m ? (m[1].trim() + " - " + m[2].trim()) : s;
}

function splitDesignationServer(rawDesignation, company) {
  let text = String(rawDesignation || "")
    .replace(/\s+/g, " ")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim();
  if (/^not listed$/i.test(text)) text = "";
  text = text.replace(/^([•·|]\s*)?(1st|2nd|3rd\+?)\s*([•·|]\s*)?/i, "").trim();
  text = text.replace(/^Current:\s*/i, "").trim();

  let extraCurrent = "";
  const parenMatch = text.match(/\s*\(\s*Current:\s*([^)]+)\)\s*$/i);
  if (parenMatch) {
    extraCurrent = parenMatch[1].trim();
    text = text.slice(0, parenMatch.index).trim();
  }

  // Normalize common LinkedIn headline dividers (" l ", " • ", " · ") before an Ex/Past/Former marker
  text = text.replace(
    /\s+(?:l|[•·])\s+(?=(?:ex(?:\s*[-–—:]\s*|\s+)|past\s*:|former(?:ly)?\s+|previously\s+))/gi,
    " | "
  );

  const segments = text
    .split(/\s*\|\s*/)
    .map((s) => s.replace(/^Current:\s*/i, "").trim())
    .filter(Boolean);

  const exPrefixRe = /^(?:ex(?:\s*[-–—:]\s*|\s+)|past\s*:\s*|former(?:ly)?\s+|previously\s+)/i;
  const currentParts = [];
  const exParts = [];

  for (const seg of segments) {
    if (exPrefixRe.test(seg)) {
      const cleanedEx = formatExEntryServer(seg.replace(exPrefixRe, "").trim());
      if (cleanedEx) exParts.push(cleanedEx);
    } else {
      currentParts.push(seg);
    }
  }

  if (extraCurrent) {
    const baseCmp = normalizeRoleCompareServer(currentParts.join(" "));
    const extraCmp = normalizeRoleCompareServer(extraCurrent);
    if (extraCmp && extraCmp !== baseCmp && !baseCmp.includes(extraCmp)) {
      currentParts.push(extraCurrent);
    }
  }

  return {
    current: cleanCurrentRoleServer(currentParts.join(" | "), company || ""),
    ex: exParts.join(", ")
  };
}

function normalizeName(raw) {
  return cleanPersonNameServer(raw).toLowerCase();
}

function isAcceptedInvitationEmail(subject, htmlBody, plainBody) {
  const subj = String(subject || "");
  const html = String(htmlBody || "");
  const plain = String(plainBody || "");

  if (/email_accept_invite_(?:single|digest)/i.test(html)) {
    return true;
  }
  if (/^i want to connect$/i.test(subj.trim())) {
    return false;
  }
  return (
    /accepted your invitation/i.test(subj) ||
    /you are receiving accepted invitation emails/i.test(plain)
  );
}

function extractSingleSenderNameRaw(fromHeader) {
  const m = String(fromHeader || "").match(/^\s*"?([^"<]+?)\s+via\s+LinkedIn"?\s*</i);
  return m ? cleanPersonNameServer(m[1]) : "";
}

function extractSingleSenderName(fromHeader) {
  return extractSingleSenderNameRaw(fromHeader).toLowerCase();
}

function decodeHtmlEntitiesServer(str) {
  return String(str || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCharCode(code) : "";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCharCode(code) : "";
    });
}

function stripHtmlTagsServer(html) {
  return decodeHtmlEntitiesServer(
    String(html || "")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/\s+/g, " ")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim();
}

function buildCanonicalProfileUrl(slug) {
  const clean = safeDecode(String(slug || "")).trim().replace(/^\/+|\/+$/g, "");
  if (!clean) return "";
  return "https://www.linkedin.com/in/" + clean + "/";
}

function parseEmailHeadline(rawHeadline) {
  const headline = stripHtmlTagsServer(rawHeadline || "");
  if (!headline) return { current: "", company: "", ex: "" };

  const initial = splitDesignationServer(headline, "");
  const segments = String(initial.current || "")
    .split(/\s*\|\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  let company = "";
  for (const seg of segments) {
    const m = seg.match(/^(.+?)\s+(?:at|@)\s+(.+)$/i);
    if (m && m[2]) {
      const candidate = m[2].replace(/\s*[,;–—-]+$/, "").trim();
      if (candidate && candidate.length <= 80 && !/\bmutual\s+connections?\b/i.test(candidate)) {
        company = candidate;
        break;
      }
    }
  }

  const finalCurrent = company
    ? cleanCurrentRoleServer(initial.current, company)
    : initial.current;

  return {
    current: finalCurrent || "",
    company: company || "",
    ex: initial.ex || ""
  };
}

/**
 * Extracts ONLY the actual accepter(s) from a LinkedIn accepted-invitation email,
 * strictly excluding "Suggestions from ...'s network" / pymk_card links.
 */
function extractAcceptedContacts(subject, fromHeader, htmlBody, plainBody, isDigest) {
  const html = String(htmlBody || "");
  // Strip everything from the "Suggestions from ..." section onward so PYMK strangers are never parsed
  const suggMatch = html.match(/Suggestions\s+from\s+[^<]{1,80}network/i);
  const mainHtml = suggMatch ? html.slice(0, suggMatch.index) : html;

  const linkRe = /<a\b([^>]*href="([^"]*linkedin\.com\/(?:comm\/)?in\/([a-zA-Z0-9_%-]+)[^"]*)"[^>]*)>([\s\S]*?)<\/a>/gi;
  const results = [];
  const bySlug = new Map();

  let m;
  let fallbackSlug = "";
  let preferredSingle = null;

  while ((m = linkRe.exec(mainHtml)) !== null) {
    const attrs = m[1] || "";
    const href = decodeHtmlEntitiesServer(m[2] || "");
    const rawSlug = m[3] || "";
    const slug = safeDecode(rawSlug).toLowerCase().replace(/\/+$/, "");
    const linkText = cleanPersonNameServer(stripHtmlTagsServer(m[4] || ""));

    if (!slug) continue;
    // Hard-exclude PYMK / suggested connection cards
    if (/pymk_card/i.test(href) || /pymk_card/i.test(attrs)) continue;

    if (!fallbackSlug) fallbackSlug = slug;

    const isSingleNameLink =
      /data-test-id="pymk-entity_profile-name-link"/i.test(attrs) ||
      (/email~accept~invite~single/i.test(href) && /[-~]name(?:&|$)/i.test(href));

    if (!isDigest) {
      if (isSingleNameLink && !preferredSingle) {
        preferredSingle = {
          slug,
          profileUrl: buildCanonicalProfileUrl(slug),
          name: linkText || extractSingleSenderNameRaw(fromHeader),
          headline: ""
        };
      } else if (!preferredSingle && linkText && !/message|view profile/i.test(linkText)) {
        preferredSingle = {
          slug,
          profileUrl: buildCanonicalProfileUrl(slug),
          name: linkText,
          headline: ""
        };
      }
      continue;
    }

    // Digest mode: only collect distinct non-PYMK profile links with real display names
    const existing = bySlug.get(slug);
    if (!existing) {
      const entry = {
        slug,
        profileUrl: buildCanonicalProfileUrl(slug),
        name: linkText && !/message|view profile/i.test(linkText) ? linkText : "",
        headline: ""
      };
      bySlug.set(slug, entry);
      results.push(entry);
    } else if (!existing.name && linkText && !/message|view profile/i.test(linkText)) {
      existing.name = linkText;
    }
  }

  if (!isDigest) {
    let headline = "";
    const hlMatch = mainHtml.match(/<tr\b[^>]*data-test-id="pymk-entity_headline"[^>]*>([\s\S]*?)<\/tr>/i);
    if (hlMatch) {
      headline = stripHtmlTagsServer(hlMatch[1]);
    }
    if (preferredSingle) {
      preferredSingle.headline = headline;
      return [preferredSingle];
    }
    if (fallbackSlug) {
      return [
        {
          slug: fallbackSlug,
          profileUrl: buildCanonicalProfileUrl(fallbackSlug),
          name: extractSingleSenderNameRaw(fromHeader),
          headline
        }
      ];
    }
    // Plain-text fallback when HTML contains no /in/ link at all
    const plainSlug = extractProfileSlug(plainBody);
    if (plainSlug) {
      return [
        {
          slug: plainSlug,
          profileUrl: buildCanonicalProfileUrl(plainSlug),
          name: extractSingleSenderNameRaw(fromHeader),
          headline: ""
        }
      ];
    }
    return [];
  }

  return results;
}

function loadProcessedIds() {
  try {
    const raw = PropertiesService.getScriptProperties().getProperty(PROCESSED_IDS_PROP);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

function saveProcessedIds(idsArray) {
  const trimmed = idsArray.slice(-MAX_STORED_MSG_IDS);
  PropertiesService.getScriptProperties().setProperty(
    PROCESSED_IDS_PROP,
    JSON.stringify(trimmed)
  );
}

/**
 * Scans recent LinkedIn accepted-invitation emails (both single and digest emails),
 * matches them against the Referrals sheet by Profile URL slug first (with an exact
 * unique full-name fallback for single-accept emails), marks matched rows as
 * Status = "Connected", AND optionally auto-adds manually connected acceptances
 * that aren't in the Sheet yet (strictly excluding PYMK suggested strangers).
 */
function syncAcceptedConnections(options) {
  const opts = options || {};
  const ignoreCache = Boolean(opts.ignoreCache);
  const notify = opts.notify !== false;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    Logger.log("Skipped sync: another execution holds the script lock.");
    return { skipped: true };
  }

  try {
    const sheet = getOrCreateSheet();
    const lastRow = sheet.getLastRow();
    const existingRowCount = lastRow > 1 ? lastRow - 1 : 0;
    const rows = existingRowCount > 0
      ? sheet.getRange(2, 1, existingRowCount, HEADERS.length).getValues()
      : [];

    // Index rows by LinkedIn /in/<slug> (Col B, primary) and cleaned full name (Col A, fallback)
    const slugToIndices = new Map();
    const nameToIndices = new Map();
    for (let i = 0; i < rows.length; i++) {
      const slug = extractProfileSlug(rows[i][COL_PROFILE_URL - 1]);
      if (slug) {
        if (!slugToIndices.has(slug)) slugToIndices.set(slug, []);
        slugToIndices.get(slug).push(i);
      }
      const nameKey = normalizeName(rows[i][COL_NAME - 1]);
      if (nameKey) {
        if (!nameToIndices.has(nameKey)) nameToIndices.set(nameKey, []);
        nameToIndices.get(nameKey).push(i);
      }
    }

    const processedList = loadProcessedIds();
    const processedSet = new Set(processedList);
    const threads = GmailApp.search(GMAIL_QUERY, 0, GMAIL_MAX_THREADS);

    let checkedEmails = 0;
    let acceptedEmails = 0;
    let updatedRows = 0;
    let addedManualRows = 0;
    const updatedNames = [];
    const newlyConnectedRows = [];
    const newlyProcessed = [];
    const statusCol = rows.map((r) => [r[COL_STATUS - 1]]);
    const connectedAtCol = rows.map((r) => [r[COL_CONNECTED_AT - 1]]);
    const rowsToAppend = [];
    const addedSlugsInRun = new Set();
    let dirty = false;

    for (const thread of threads) {
      const messages = thread.getMessages();
      for (const msg of messages) {
        const msgId = msg.getId();
        if (!ignoreCache && processedSet.has(msgId)) continue;

        checkedEmails++;
        const subject = msg.getSubject() || "";
        const from = msg.getFrom() || "";
        const htmlBody = msg.getBody() || "";
        const plainBody = msg.getPlainBody() || "";

        if (!isAcceptedInvitationEmail(subject, htmlBody, plainBody)) {
          if (!processedSet.has(msgId)) {
            newlyProcessed.push(msgId);
            processedSet.add(msgId);
          }
          continue;
        }

        acceptedEmails++;
        const isDigest = /email_accept_invite_digest/i.test(htmlBody) ||
          /you are receiving accepted invitation emails/i.test(plainBody);
        const contacts = extractAcceptedContacts(subject, from, htmlBody, plainBody, isDigest);
        const acceptedIso = msg.getDate().toISOString();

        const matchedIndices = new Set();
        const unmatchedContacts = [];

        for (const contact of contacts) {
          const idxs = contact.slug ? (slugToIndices.get(contact.slug) || []) : [];
          if (idxs.length > 0) {
            for (const idx of idxs) matchedIndices.add(idx);
          } else {
            unmatchedContacts.push(contact);
          }
        }

        // Safe fallback: if a single-accept email didn't match a slug (e.g. changed vanity URL),
        // match by exact full name ONLY when exactly one row shares that name.
        if (matchedIndices.size === 0 && !isDigest) {
          const senderName = extractSingleSenderName(from);
          const idxs = senderName ? (nameToIndices.get(senderName) || []) : [];
          if (idxs.length === 1) {
            matchedIndices.add(idxs[0]);
            unmatchedContacts.length = 0;
          }
        }

        for (const idx of matchedIndices) {
          const currentStatus = String(statusCol[idx][0] || "").trim().toLowerCase();
          if (currentStatus !== CONNECTED_STATUS.toLowerCase()) {
            statusCol[idx][0] = CONNECTED_STATUS;
            if (!String(connectedAtCol[idx][0] || "").trim()) {
              connectedAtCol[idx][0] = acceptedIso;
            }
            updatedRows++;
            const dispName = String(rows[idx][COL_NAME - 1] || rows[idx][COL_PROFILE_URL - 1] || `Row ${idx + 2}`);
            updatedNames.push(dispName);
            newlyConnectedRows.push({
              name: String(rows[idx][COL_NAME - 1] || dispName).trim(),
              profileUrl: String(rows[idx][COL_PROFILE_URL - 1] || "").trim(),
              current: String(rows[idx][COL_CURRENT - 1] || "").trim(),
              company: String(rows[idx][COL_COMPANY - 1] || "").trim(),
              matchReason: String(rows[idx][COL_REASON - 1] || "").trim()
            });
            dirty = true;
          }
        }

        // Auto-add manually connected people not yet in the Sheet
        if (AUTO_ADD_UNKNOWN_ACCEPTS && unmatchedContacts.length > 0) {
          for (const contact of unmatchedContacts) {
            if (!contact.slug || !contact.name) continue;
            if (addedSlugsInRun.has(contact.slug)) continue;

            const parsed = parseEmailHeadline(contact.headline || "");
            if (AUTO_ADD_HIGH_SIGNAL_ONLY && !isHighSignalRole(parsed.current, "")) {
              continue;
            }

            addedSlugsInRun.add(contact.slug);
            const cleanName = cleanPersonNameServer(contact.name);
            rowsToAppend.push([
              cleanName,
              contact.profileUrl,
              parsed.current,
              parsed.company,
              parsed.ex,
              "",                   // Location (backfilled later by extension Phase 2)
              CONNECTED_STATUS,
              MANUAL_ACCEPT_REASON,
              acceptedIso,          // Connected At
              acceptedIso,          // Timestamp
              "", "", "", ""        // DM Status, DM Sent At, Draft Message, Profile PDF
            ]);
            addedManualRows++;
            updatedNames.push(cleanName + " [manual]");
            newlyConnectedRows.push({
              name: cleanName,
              profileUrl: contact.profileUrl,
              current: parsed.current,
              company: parsed.company,
              matchReason: MANUAL_ACCEPT_REASON
            });
          }
        }

        if (!processedSet.has(msgId)) {
          newlyProcessed.push(msgId);
          processedSet.add(msgId);
        }
      }
    }

    if (dirty && existingRowCount > 0) {
      sheet.getRange(2, COL_STATUS, existingRowCount, 1).setValues(statusCol);
      sheet.getRange(2, COL_CONNECTED_AT, existingRowCount, 1).setValues(connectedAtCol);
    }

    if (rowsToAppend.length > 0) {
      sheet.getRange(sheet.getLastRow() + 1, 1, rowsToAppend.length, HEADERS.length).setValues(rowsToAppend);
    }

    if (newlyProcessed.length > 0) {
      saveProcessedIds(processedList.concat(newlyProcessed));
    }

    if (notify && newlyConnectedRows.length > 0 && PUSH_PROVIDER !== "none") {
      const notifyRows = PUSH_HIGH_SIGNAL_ONLY
        ? newlyConnectedRows.filter((r) => isHighSignalRole(r.current, r.matchReason))
        : newlyConnectedRows;
      for (const r of notifyRows.slice(0, 5)) {
        const title = `Accepted: ${r.name}${r.company ? " (" + r.company + ")" : ""}`;
        const body = r.current || "Open Referral Queue to draft & send your DM.";
        sendPushNotification(title, body, r.profileUrl);
      }
      if (notifyRows.length > 5) {
        sendPushNotification(
          `${notifyRows.length} high-signal connections accepted!`,
          notifyRows.map((r) => r.name).slice(0, 5).join(", ") + "…",
          ""
        );
      }
    }

    Logger.log(
      "Checked %s message(s) (%s accepted email(s)); updated %s row(s), added %s manual row(s): %s",
      checkedEmails,
      acceptedEmails,
      updatedRows,
      addedManualRows,
      updatedNames.join(", ") || "none"
    );

    return {
      checkedEmails: checkedEmails,
      acceptedEmails: acceptedEmails,
      updatedRows: updatedRows,
      addedManualRows: addedManualRows,
      updatedNames: updatedNames
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * One-time helper: re-scans the last 45 days of LinkedIn accepted-invitation emails
 * without triggering phone push alerts, adding any missed manual connections idempotently.
 */
function backfillManualAcceptsNoPush() {
  return syncAcceptedConnections({ ignoreCache: true, notify: false });
}

/**
 * Run once to schedule syncAcceptedConnections every 3 hours in Google's cloud.
 */
function setupEvery3HoursTrigger() {
  removeAcceptedSyncTriggers();
  ScriptApp.newTrigger(SYNC_HANDLER_NAME)
    .timeBased()
    .everyHours(SYNC_INTERVAL_HOURS)
    .create();
  Logger.log("Scheduled %s to run every %s hour(s).", SYNC_HANDLER_NAME, SYNC_INTERVAL_HOURS);
}

/**
 * Removes any existing triggers for syncAcceptedConnections.
 */
function removeAcceptedSyncTriggers() {
  const triggers = ScriptApp.getProjectTriggers();
  let removed = 0;
  for (const trigger of triggers) {
    if (trigger.getHandlerFunction() === SYNC_HANDLER_NAME) {
      ScriptApp.deleteTrigger(trigger);
      removed++;
    }
  }
  Logger.log("Removed %s existing trigger(s) for %s.", removed, SYNC_HANDLER_NAME);
}

/**
 * Optional utility: clears processed message IDs so the next run re-scans the last 45 days.
 */
function resetSyncState() {
  PropertiesService.getScriptProperties().deleteProperty(PROCESSED_IDS_PROP);
  Logger.log("Cleared processed message ID cache.");
}

// ---------- Optional Zero-Email Phone Push Alerts (ntfy / Telegram / Discord) ----------

function isHighSignalRole(currentRole, matchReason) {
  const combined = `${currentRole || ""} ${matchReason || ""}`;
  return HIGH_SIGNAL_ROLE_RE.test(combined);
}

function sendPushNotification(title, message, profileUrl) {
  const provider = String(PUSH_PROVIDER || "none").toLowerCase().trim();
  if (provider === "none") return { ok: false, reason: "disabled" };

  try {
    if (provider === "ntfy") {
      const topic = String(NTFY_TOPIC || "").trim();
      if (!topic) return { ok: false, reason: "missing_ntfy_topic" };
      const headers = { Title: String(title || "LinkedIn Accepted").slice(0, 120), Priority: "4" };
      if (profileUrl) headers.Click = profileUrl;
      const res = UrlFetchApp.fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
        method: "post",
        contentType: "text/plain; charset=utf-8",
        headers,
        payload: String(message || ""),
        muteHttpExceptions: true
      });
      return { ok: res.getResponseCode() < 300, status: res.getResponseCode() };
    }

    if (provider === "telegram") {
      const token = String(TELEGRAM_BOT_TOKEN || "").trim();
      const chatId = String(TELEGRAM_CHAT_ID || "").trim();
      if (!token || !chatId) return { ok: false, reason: "missing_telegram_config" };
      const text = profileUrl ? `${title}\n${message}\n${profileUrl}` : `${title}\n${message}`;
      const res = UrlFetchApp.fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "post",
        contentType: "application/json",
        payload: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
        muteHttpExceptions: true
      });
      return { ok: res.getResponseCode() < 300, status: res.getResponseCode() };
    }

    if (provider === "discord") {
      const hook = String(DISCORD_WEBHOOK_URL || "").trim();
      if (!hook) return { ok: false, reason: "missing_discord_webhook" };
      const content = profileUrl
        ? `**${title}**\n${message}\n<${profileUrl}>`
        : `**${title}**\n${message}`;
      const res = UrlFetchApp.fetch(hook, {
        method: "post",
        contentType: "application/json",
        payload: JSON.stringify({ content }),
        muteHttpExceptions: true
      });
      return { ok: res.getResponseCode() < 300, status: res.getResponseCode() };
    }

    return { ok: false, reason: `unknown_provider:${provider}` };
  } catch (err) {
    Logger.log("Push error: %s", err && err.message ? err.message : err);
    return { ok: false, reason: String(err && err.message ? err.message : err) };
  }
}

function testPushNotification() {
  const res = sendPushNotification(
    "LinkedIn Referral Sync — Test",
    "High-signal phone push alerts are working (zero inbox clutter).",
    "https://www.linkedin.com/"
  );
  Logger.log("Push test result: %s", JSON.stringify(res));
  return res;
}
