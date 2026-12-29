const SETTINGS_KEY = "lrc_settings";
const DM_SETTINGS_KEY = "lrc_dm_settings";
const DM_STATE_KEY = "lrc_dm_state";
const RESUME_KEY = "lrc_resume_pdf";
const WATCHER_STATE_KEY = "lrc_watcher_state";
const CHAT_STATE_KEY = "lrc_company_chat_state";

const DEFAULT_DM_SETTINGS = {
  delayHours: 3,
  notebookName: "Referrals !",
  notebookUrl: "https://gemini.google.com/notebook/f6ba3fa4-846d-4819-9c8c-688592d57a09",
  modelName: "Neon",
  thinkingLevel: "High",
  gemUrl: "",
  gemName: "linkedin-outreach-drafter",
  geminiPrompt: "",
  watcherEnabled: true,
  watcherIntervalMin: 5,
  autoPrepareMode: "notify",
  maxProfilesPerChat: 6,
  autoDeleteChatAtLimit: true,
  dailyCompanyCap: 3,
  useWorkerWindow: true
};

const PROFILES_DB_NAME = "lrc_profiles_db";
const PROFILES_STORE_NAME = "handles";
const PROFILES_HANDLE_KEY = "profilesDir";

let extSettings = {};
let dmSettings = { ...DEFAULT_DM_SETTINGS };
let queueData = { due: [], waiting: [], done: [] };
let busy = false;

function $(id) {
  return document.getElementById(id);
}

function formatCountdown(dueAtIso) {
  if (!dueAtIso) return "Ready now";
  const ms = Date.parse(dueAtIso) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return "Ready now";
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  return h > 0 ? `in ${h}h ${m}m` : `in ${m}m`;
}

function formatLocalTime(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

function showLiveBanner(state) {
  const banner = $("liveBanner");
  if (!state || !state.step) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  banner.classList.toggle("ok", state.status === "ready_to_send");
  banner.classList.toggle("err", state.status === "error" || state.status === "blocked");
  $("liveStep").textContent = state.step || "";
  $("liveMsg").textContent = state.message || "";
}

// ---------- Tabs ----------
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    $(`tab-${btn.dataset.tab}`).classList.add("active");
  });
});

$("btnClearBanner").addEventListener("click", () => {
  $("liveBanner").hidden = true;
  chrome.storage.local.remove([DM_STATE_KEY]);
});

// ---------- Load Settings & Checks ----------
function checkFileAccess() {
  chrome.runtime.sendMessage({ type: "CHECK_FILE_ACCESS" }, (res) => {
    const ok = Boolean(res && res.allowed);
    const badge = $("badgeFileAccess");
    badge.textContent = ok ? "Enabled ✓" : "Turn On in Chrome";
    badge.className = `check-badge ${ok ? "ok" : "warn"}`;
    $("fileAccessText").textContent = ok
      ? "Chrome can read downloaded Profile PDFs."
      : "Disabled — enable it in chrome://extensions → Details.";
  });
}

function renderResumeBadge(resume) {
  const badge = $("badgeResume");
  const info = $("resumeInfo");
  const clearBtn = $("btnClearResume");
  if (resume && resume.base64) {
    const kb = Math.round((resume.size || 0) / 1024);
    badge.textContent = "Saved ✓";
    badge.className = "check-badge ok";
    info.textContent = `Saved: ${resume.filename} (${kb} KB)`;
    info.hidden = false;
    clearBtn.hidden = false;
  } else {
    badge.textContent = "Not set";
    badge.className = "check-badge warn";
    info.hidden = true;
    clearBtn.hidden = true;
  }
}

function openProfilesDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(PROFILES_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PROFILES_STORE_NAME)) {
        db.createObjectStore(PROFILES_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGetProfilesHandle() {
  try {
    const db = await openProfilesDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(PROFILES_STORE_NAME, "readonly");
      const req = tx.objectStore(PROFILES_STORE_NAME).get(PROFILES_HANDLE_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function idbSetProfilesHandle(handle) {
  const db = await openProfilesDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PROFILES_STORE_NAME, "readwrite");
    const req = tx.objectStore(PROFILES_STORE_NAME).put(handle, PROFILES_HANDLE_KEY);
    req.onsuccess = () => resolve(true);
    req.onerror = () => reject(req.error);
  });
}

async function idbClearProfilesHandle() {
  try {
    const db = await openProfilesDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(PROFILES_STORE_NAME, "readwrite");
      const req = tx.objectStore(PROFILES_STORE_NAME).delete(PROFILES_HANDLE_KEY);
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  } catch {}
}

async function refreshProfilesDirUi() {
  const infoEl = $("profilesDirInfo");
  const reconnectBtn = $("btnReconnectProfilesDir");
  const clearBtn = $("btnClearProfilesDir");
  const pickBtn = $("btnPickProfilesDir");

  if (typeof window.showDirectoryPicker !== "function") {
    infoEl.textContent = "Default: Chrome Downloads\\Profiles\\<Name - Company>.pdf (folder picker unavailable here).";
    pickBtn.disabled = true;
    reconnectBtn.hidden = true;
    clearBtn.hidden = true;
    return;
  }

  const handle = await idbGetProfilesHandle();
  if (!handle) {
    infoEl.textContent = "Default: Chrome Downloads\\Profiles\\<Name - Company>.pdf";
    infoEl.className = "inline-note mt-sm";
    reconnectBtn.hidden = true;
    clearBtn.hidden = true;
    return;
  }

  let perm = "prompt";
  try {
    perm = await handle.queryPermission({ mode: "readwrite" });
  } catch {
    perm = "prompt";
  }

  clearBtn.hidden = false;
  const qBanner = $("folderPermBanner");
  const qBannerText = $("folderPermText");
  if (perm === "granted") {
    infoEl.textContent = `Direct save enabled ✓ Folder: "${handle.name}" (<Name - Company>.pdf)`;
    infoEl.className = "inline-note ok mt-sm";
    reconnectBtn.hidden = true;
    if (qBanner) qBanner.hidden = true;
  } else {
    infoEl.textContent = `Selected folder: "${handle.name}" — click Reconnect Folder to grant write access after browser restart.`;
    infoEl.className = "inline-note mt-sm";
    reconnectBtn.hidden = false;
    if (qBanner) {
      qBanner.hidden = false;
      if (qBannerText) {
        qBannerText.innerHTML = `<strong>Profiles folder "${handle.name}" disconnected after restart</strong> — PDFs are falling back to <code>Downloads\\Profiles\\</code> until reconnected.`;
      }
    }
  }
}

$("btnBannerReconnectFolder").addEventListener("click", async () => {
  const handle = await idbGetProfilesHandle();
  if (!handle) return;
  try {
    await handle.requestPermission({ mode: "readwrite" });
  } catch {}
  await refreshProfilesDirUi();
});

$("btnPickProfilesDir").addEventListener("click", async () => {
  if (typeof window.showDirectoryPicker !== "function") return;
  try {
    const handle = await window.showDirectoryPicker({ mode: "readwrite" });
    await idbSetProfilesHandle(handle);
    await refreshProfilesDirUi();
  } catch (err) {
    if (err && err.name === "AbortError") return;
    $("profilesDirInfo").textContent = `Could not select folder: ${err.message || err}`;
  }
});

$("btnReconnectProfilesDir").addEventListener("click", async () => {
  const handle = await idbGetProfilesHandle();
  if (!handle) {
    await refreshProfilesDirUi();
    return;
  }
  try {
    await handle.requestPermission({ mode: "readwrite" });
  } catch {}
  await refreshProfilesDirUi();
});

$("btnClearProfilesDir").addEventListener("click", async () => {
  await idbClearProfilesHandle();
  await refreshProfilesDirUi();
});

function syncDelayLabels(hours) {
  const h = Number.isFinite(hours) ? Math.max(0, hours) : 3;
  $("lblDelayHours").textContent = h;
  const sub = $("topbarSubtitle");
  if (sub) {
    sub.textContent =
      h === 0
        ? "Connected → Instant (0h) → Save Profile PDF → Gemini Skill → Pre-fill DM + Resume"
        : `Connected → Wait ${h}h → Save Profile PDF → Gemini Skill → Pre-fill DM + Resume`;
  }
  const wh = $("waitingHeading");
  if (wh) {
    wh.textContent = h === 0 ? "Waiting (0h Delay)" : `Waiting (${h}-Hour Countdown)`;
  }
}

function renderWatcherStatus(state) {
  const pill = $("watcherPill");
  const text = $("watcherStatusText");
  const enabled = Boolean(dmSettings.watcherEnabled);
  const mins = Math.max(1, Math.min(60, Number(dmSettings.watcherIntervalMin || 5)));
  const modeLabel =
    dmSettings.autoPrepareMode === "auto_draft"
      ? "Auto-Draft"
      : dmSettings.autoPrepareMode === "auto_prefill"
        ? "Auto-Pre-fill"
        : "Notify";

  if (pill) {
    if (!enabled) {
      pill.className = "pill wait";
      pill.textContent = "Watcher: OFF";
    } else if (state && state.lastOk === false) {
      pill.className = "pill due";
      pill.textContent = "Watcher: Error";
    } else {
      pill.className = "pill ok";
      pill.textContent = `Watcher: ${modeLabel} (${mins}m)`;
    }
  }

  if (text) {
    if (!enabled) {
      text.textContent = "Watcher paused. Enable it above to get live badge & desktop alerts.";
      text.className = "inline-note mt-sm";
    } else if (!state || !state.lastCheckedAt) {
      text.textContent = `Watcher ON (${modeLabel}, every ${mins}m) — waiting for first check.`;
      text.className = "inline-note mt-sm";
    } else if (state.lastOk === false) {
      text.textContent = `Last check failed (${formatLocalTime(state.lastCheckedAt)}): ${state.lastError || "Unknown error"}`;
      text.className = "inline-note mt-sm";
    } else {
      const extra = state.seeded ? ` • ${state.dueCount ?? 0} due` : "";
      const newNote = state.lastNewCount > 0 ? ` • ${state.lastNewCount} new` : "";
      text.textContent = `Last checked: ${formatLocalTime(state.lastCheckedAt)}${extra}${newNote} • Mode: ${modeLabel}`;
      text.className = "inline-note ok mt-sm";
    }
  }
}

function renderChatCounters(map) {
  const el = $("chatCountersInfo");
  if (!el) return;
  const entries = map && typeof map === "object" ? Object.values(map) : [];
  const limit = Math.max(1, Math.min(20, Number(dmSettings.maxProfilesPerChat || 6)));
  if (!entries.length) {
    el.textContent = `Active numbered chats: none yet (rotates & deletes every ${limit} profiles).`;
    return;
  }
  const summary = entries
    .slice(0, 8)
    .map((e) => `${e.label || "Company"} #${e.chatNumber || 1} (${e.count || 0}/${limit})`)
    .join(" • ");
  el.textContent = `Active numbered chats: ${summary}`;
}

async function loadAllSettings() {
  const data = await chrome.storage.local.get([
    SETTINGS_KEY,
    DM_SETTINGS_KEY,
    RESUME_KEY,
    DM_STATE_KEY,
    WATCHER_STATE_KEY,
    CHAT_STATE_KEY
  ]);
  extSettings = data[SETTINGS_KEY] || {};
  const savedDm = data[DM_SETTINGS_KEY] || {};
  dmSettings = { ...DEFAULT_DM_SETTINGS, ...savedDm };

  // Upgrade path: preserve a legacy /notebook/ gemUrl if present; otherwise default to Referrals ! notebook URL
  if (!Object.prototype.hasOwnProperty.call(savedDm, "notebookUrl")) {
    if (/\/notebook\//i.test(savedDm.gemUrl || "")) {
      dmSettings.notebookUrl = savedDm.gemUrl.trim();
    } else {
      dmSettings.notebookUrl = DEFAULT_DM_SETTINGS.notebookUrl;
    }
  }

  const parsedDelay = dmSettings.delayHours === "" || dmSettings.delayHours == null ? 3 : Math.max(0, Number(dmSettings.delayHours));
  dmSettings.delayHours = Number.isFinite(parsedDelay) ? parsedDelay : 3;
  $("delayHours").value = dmSettings.delayHours;
  syncDelayLabels(dmSettings.delayHours);
  $("notebookName").value = dmSettings.notebookName || DEFAULT_DM_SETTINGS.notebookName;
  $("notebookUrl").value = dmSettings.notebookUrl || "";
  $("modelName").value = dmSettings.modelName || DEFAULT_DM_SETTINGS.modelName;
  $("thinkingLevel").value = dmSettings.thinkingLevel || DEFAULT_DM_SETTINGS.thinkingLevel;
  $("gemName").value = dmSettings.gemName || DEFAULT_DM_SETTINGS.gemName;
  $("geminiPrompt").value = typeof savedDm.geminiPrompt === "string" ? savedDm.geminiPrompt : "";

  $("watcherEnabled").checked = dmSettings.watcherEnabled !== false;
  $("watcherIntervalMin").value = Math.max(1, Math.min(60, Number(dmSettings.watcherIntervalMin || 5)));
  $("autoPrepareMode").value = ["notify", "auto_draft", "auto_prefill"].includes(dmSettings.autoPrepareMode)
    ? dmSettings.autoPrepareMode
    : "notify";
  $("maxProfilesPerChat").value = Math.max(1, Math.min(20, Number(dmSettings.maxProfilesPerChat || 6)));
  $("autoDeleteChatAtLimit").checked = dmSettings.autoDeleteChatAtLimit !== false;
  $("dailyCompanyCap").value = Math.max(1, Math.min(20, Number(dmSettings.dailyCompanyCap || 3)));
  $("useWorkerWindow").checked = dmSettings.useWorkerWindow !== false;

  $("cfgSheetUrl").textContent = extSettings.sheetUrl || "Not set";
  $("cfgAppsScriptUrl").textContent = extSettings.appsScriptUrl || "Not set";

  if (extSettings.sheetUrl) {
    $("btnOpenSheet").hidden = false;
  } else {
    $("btnOpenSheet").hidden = true;
  }

  if (!extSettings.appsScriptUrl) {
    $("setupWarning").hidden = false;
    $("setupWarning").innerHTML =
      "No <strong>Apps Script Web App URL</strong> found yet. Open the extension popup → <strong>Sheet &amp; Rules</strong> to link your Google Sheet.";
  } else {
    $("setupWarning").hidden = true;
  }

  renderResumeBadge(data[RESUME_KEY] || null);
  showLiveBanner(data[DM_STATE_KEY] || null);
  renderWatcherStatus(data[WATCHER_STATE_KEY] || null);
  renderChatCounters(data[CHAT_STATE_KEY] || null);
  checkFileAccess();
  refreshProfilesDirUi();
}

$("btnOpenSheet").addEventListener("click", () => {
  if (extSettings.sheetUrl) chrome.tabs.create({ url: extSettings.sheetUrl });
});

$("btnRecheckFileAccess").addEventListener("click", checkFileAccess);

function saveAllDmSettings(feedbackElId) {
  const rawDelay = String($("delayHours").value ?? "").trim();
  const parsedDelay = rawDelay === "" ? 3 : Math.max(0, Number(rawDelay));
  const rawInterval = String($("watcherIntervalMin").value ?? "").trim();
  const parsedInterval = rawInterval === "" ? 5 : Math.max(1, Math.min(60, Number(rawInterval)));
  const rawMaxChat = String($("maxProfilesPerChat").value ?? "").trim();
  const parsedMaxChat = rawMaxChat === "" ? 6 : Math.max(1, Math.min(20, Number(rawMaxChat)));
  const rawCap = String($("dailyCompanyCap").value ?? "").trim();
  const parsedCap = rawCap === "" ? 3 : Math.max(1, Math.min(20, Number(rawCap)));

  dmSettings = {
    delayHours: Number.isFinite(parsedDelay) ? parsedDelay : 3,
    notebookName: $("notebookName").value.trim() || DEFAULT_DM_SETTINGS.notebookName,
    notebookUrl: $("notebookUrl").value.trim(),
    modelName: $("modelName").value.trim() || DEFAULT_DM_SETTINGS.modelName,
    thinkingLevel: $("thinkingLevel").value || DEFAULT_DM_SETTINGS.thinkingLevel,
    gemUrl: "",
    gemName: $("gemName").value.trim() || DEFAULT_DM_SETTINGS.gemName,
    geminiPrompt: $("geminiPrompt").value.trim(),
    watcherEnabled: Boolean($("watcherEnabled").checked),
    watcherIntervalMin: Number.isFinite(parsedInterval) ? parsedInterval : 5,
    autoPrepareMode: ["notify", "auto_draft", "auto_prefill"].includes($("autoPrepareMode").value)
      ? $("autoPrepareMode").value
      : "notify",
    maxProfilesPerChat: Number.isFinite(parsedMaxChat) ? parsedMaxChat : 6,
    autoDeleteChatAtLimit: Boolean($("autoDeleteChatAtLimit").checked),
    dailyCompanyCap: Number.isFinite(parsedCap) ? parsedCap : 3,
    useWorkerWindow: Boolean($("useWorkerWindow").checked)
  };
  syncDelayLabels(dmSettings.delayHours);
  chrome.storage.local.set({ [DM_SETTINGS_KEY]: dmSettings }, () => {
    const el = $(feedbackElId);
    if (el) {
      el.hidden = false;
      setTimeout(() => (el.hidden = true), 2500);
    }
    chrome.storage.local.get([WATCHER_STATE_KEY, CHAT_STATE_KEY], (d) => {
      renderWatcherStatus(d[WATCHER_STATE_KEY] || null);
      renderChatCounters(d[CHAT_STATE_KEY] || null);
    });
    refreshQueue();
  });
}

$("btnSaveDmSettings").addEventListener("click", () => saveAllDmSettings("saveMsg"));
$("btnSaveWatcherSettings").addEventListener("click", () => saveAllDmSettings("watcherSaveMsg"));

$("btnTestGeminiSkill").addEventListener("click", () => {
  const btn = $("btnTestGeminiSkill");
  btn.disabled = true;
  btn.textContent = "Testing…";
  chrome.runtime.sendMessage({ type: "TEST_GEMINI_SKILL" }, () => {
    btn.disabled = false;
    btn.textContent = "Test Gemini Skill";
  });
});

$("btnResetChatCounters").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "RESET_CHAT_COUNTERS" }, () => renderChatCounters({}));
});

$("btnCheckWatcherNow").addEventListener("click", () => {
  const btn = $("btnCheckWatcherNow");
  btn.disabled = true;
  btn.textContent = "Checking…";
  chrome.runtime.sendMessage({ type: "WATCHER_CHECK_NOW" }, (res) => {
    btn.disabled = false;
    btn.textContent = "Check Now";
    chrome.storage.local.get([WATCHER_STATE_KEY], (d) => renderWatcherStatus(d[WATCHER_STATE_KEY] || null));
    if (res && res.ok) {
      refreshQueue();
    }
  });
});

$("btnTestNotification").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "TEST_NOTIFICATION" }, (res) => {
    if (!res || !res.ok) {
      $("watcherStatusText").textContent = "Could not display notification — check Windows/Chrome notification permissions.";
    }
  });
});

$("resumeInput").addEventListener("change", (ev) => {
  const file = ev.target.files && ev.target.files[0];
  if (!file) return;
  if (file.size > 3 * 1024 * 1024) {
    alert("Please use a resume PDF smaller than 3 MB (Chrome local storage limit).");
    ev.target.value = "";
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    const resume = {
      filename: file.name,
      size: file.size,
      base64: String(reader.result || "").replace(/^data:[^;]+;base64,/, "")
    };
    chrome.storage.local.set({ [RESUME_KEY]: resume }, () => renderResumeBadge(resume));
  };
  reader.readAsDataURL(file);
});

$("btnClearResume").addEventListener("click", () => {
  chrome.storage.local.remove([RESUME_KEY], () => {
    $("resumeInput").value = "";
    renderResumeBadge(null);
  });
});

// ---------- Priority Scoring & Same-Company Daily Throttle ----------
function normalizeCompanyKey(company) {
  return String(company || "")
    .toLowerCase()
    .replace(/\b(?:internet|india|pvt\.?\s*ltd\.?|private\s+limited|limited|ltd\.?)\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function getRolePriority(item) {
  const txt = `${item.current || ""} ${item.matchReason || ""}`.toLowerCase();
  if (/\b(hr|human resource|talent acquisition|recruiter|recruiting|recruitment|hrbp|people partner|hiring manager|campus hiring|university recruiting)\b/.test(txt)) {
    return { score: 400, label: "P1 • HR/HM", cls: "prio-high" };
  }
  if (/\b(analytics manager|data science manager|business manager|product manager|engineering manager|program manager|project manager|operations manager|manager)\b/.test(txt)) {
    return { score: 300, label: "P2 • Manager", cls: "prio-med" };
  }
  if (/\b(director|head|vp|avp|svp|vice president|chief|principal|lead|architect|staff)\b/.test(txt)) {
    return { score: 200, label: "P3 • Lead/Dir", cls: "prio-med" };
  }
  return { score: 100, label: "", cls: "" };
}

function computeSentTodayByCompany(doneItems) {
  const counts = new Map();
  const now = new Date();
  const todayKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
  for (const item of doneItems || []) {
    if (String(item.dmStatus || "").trim().toLowerCase() !== "sent") continue;
    if (!item.dmSentAt) continue;
    const d = new Date(item.dmSentAt);
    if (Number.isNaN(d.getTime())) continue;
    const k = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    if (k !== todayKey) continue;
    const compKey = normalizeCompanyKey(item.company);
    if (!compKey) continue;
    counts.set(compKey, (counts.get(compKey) || 0) + 1);
  }
  return counts;
}

function sortDueByPriority(items) {
  return [...items].sort((a, b) => {
    const pa = getRolePriority(a).score;
    const pb = getRolePriority(b).score;
    if (pb !== pa) return pb - pa;
    const ta = a.connectedAt ? Date.parse(a.connectedAt) : 0;
    const tb = b.connectedAt ? Date.parse(b.connectedAt) : 0;
    return (Number.isFinite(ta) ? ta : 0) - (Number.isFinite(tb) ? tb : 0);
  });
}

// ---------- Queue Rendering ----------
function makePersonCard(item, bucket, sentTodayMap) {
  const card = document.createElement("div");
  card.className = "card person-card";

  const top = document.createElement("div");
  top.className = "person-top";

  const info = document.createElement("div");
  const link = document.createElement("a");
  link.className = "person-name";
  link.href = item.profileUrl || "#";
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = item.name || item.profileUrl || "Unknown";

  const meta = document.createElement("div");
  meta.className = "person-meta";
  const parts = [item.current, item.company, item.location].filter(Boolean);
  meta.textContent =
    (parts.join(" • ") || "LinkedIn contact") +
    ` — Connected: ${formatLocalTime(item.connectedAt)}` +
    (item.profilePdf ? ` • PDF: ${item.profilePdf}` : "");

  info.appendChild(link);
  info.appendChild(meta);

  const pillWrap = document.createElement("div");
  pillWrap.className = "pill-group";

  if (bucket === "due") {
    const prio = getRolePriority(item);
    if (prio.label) {
      const pBadge = document.createElement("span");
      pBadge.className = `pill ${prio.cls}`;
      pBadge.textContent = prio.label;
      pillWrap.appendChild(pBadge);
    }
    const compKey = normalizeCompanyKey(item.company);
    const sentToday = compKey && sentTodayMap ? (sentTodayMap.get(compKey) || 0) : 0;
    const cap = Math.max(1, Math.min(20, Number(dmSettings.dailyCompanyCap || 3)));
    if (sentToday > 0) {
      const cBadge = document.createElement("span");
      cBadge.className = sentToday >= cap ? "pill cap-warn" : "pill cap-info";
      cBadge.textContent = sentToday >= cap ? `⚠ ${sentToday}/${cap} today` : `${sentToday}/${cap} today`;
      cBadge.title = `${sentToday} DM(s) already sent to ${item.company || "this company"} today (daily cap: ${cap}).`;
      pillWrap.appendChild(cBadge);
    }
  }

  const pill = document.createElement("span");
  pill.className = "pill";
  if (bucket === "due") {
    if (item.dmStatus && /pre-filled/i.test(item.dmStatus)) {
      pill.classList.add("draft");
      pill.textContent = "Pre-filled";
    } else if (item.dmStatus && /draft/i.test(item.dmStatus)) {
      pill.classList.add("draft");
      pill.textContent = "Draft Ready";
    } else {
      pill.classList.add("due");
      pill.textContent = "Due Now";
    }
  } else if (bucket === "waiting") {
    pill.classList.add("wait");
    pill.textContent = formatCountdown(item.dueAt);
  } else {
    pill.classList.add("ok");
    pill.textContent = item.dmStatus || "Done";
  }

  pillWrap.appendChild(pill);
  top.appendChild(info);
  top.appendChild(pillWrap);
  card.appendChild(top);

  let textarea = null;
  if (bucket === "due" || item.draftMessage) {
    textarea = document.createElement("textarea");
    textarea.className = "draft-box";
    textarea.placeholder =
      bucket === "due"
        ? "Generated referral message will appear here (clear & click button to regenerate)…"
        : "Generated referral message will appear here…";
    textarea.value = item.draftMessage || "";
    card.appendChild(textarea);
  }

  const actions = document.createElement("div");
  actions.className = "row-actions";

  if (bucket === "due") {
    const actionBtn = document.createElement("button");
    actionBtn.className = "btn btn-primary btn-sm";
    const syncActionBtn = () => {
      const hasDraft = Boolean(textarea && textarea.value.trim());
      if (hasDraft) {
        actionBtn.textContent = "Pre-fill Draft + Resume";
        actionBtn.title = "Opens LinkedIn DM and pre-fills this draft + resume. Clear the draft box and click to re-run PDF → Gemini.";
      } else {
        const nb = dmSettings.notebookName || DEFAULT_DM_SETTINGS.notebookName;
        const mdl = dmSettings.modelName || DEFAULT_DM_SETTINGS.modelName;
        const thk = dmSettings.thinkingLevel || DEFAULT_DM_SETTINGS.thinkingLevel;
        actionBtn.textContent = "Generate & Pre-fill";
        actionBtn.title = `Saves Profile PDF (Name - Company.pdf), drafts via Gemini (${nb}, ${mdl} ${thk}), and pre-fills LinkedIn DM + resume.`;
      }
    };
    syncActionBtn();
    actionBtn.disabled = busy;
    actionBtn.onclick = () => {
      const draft = textarea ? textarea.value.trim() : "";
      if (draft) {
        prefillDraftOnly(item, draft);
      } else {
        runPipelineFor(item);
      }
    };
    if (textarea) {
      textarea.addEventListener("input", syncActionBtn);
    }
    actions.appendChild(actionBtn);

    const markSentBtn = document.createElement("button");
    markSentBtn.className = "btn btn-secondary btn-sm";
    markSentBtn.textContent = "Mark Sent ✓";
    markSentBtn.onclick = () =>
      updateRowStatus(item, {
        dmStatus: "Sent",
        dmSentAt: new Date().toISOString(),
        draftMessage: textarea ? textarea.value : item.draftMessage
      });
    actions.appendChild(markSentBtn);

    const skipBtn = document.createElement("button");
    skipBtn.className = "btn btn-danger-outline btn-sm";
    skipBtn.textContent = "Skip";
    skipBtn.onclick = () => updateRowStatus(item, { dmStatus: "Skipped" });
    actions.appendChild(skipBtn);
  } else if (bucket === "waiting") {
    const runEarly = document.createElement("button");
    runEarly.className = "btn btn-secondary btn-sm";
    runEarly.textContent = "Run Early Anyway";
    runEarly.disabled = busy;
    runEarly.onclick = () => runPipelineFor(item);
    actions.appendChild(runEarly);
  }

  if (textarea) {
    const copyBtn = document.createElement("button");
    copyBtn.className = "btn btn-secondary btn-sm";
    copyBtn.textContent = "Copy";
    copyBtn.onclick = async () => {
      await navigator.clipboard.writeText(textarea.value || "");
      copyBtn.textContent = "Copied!";
      setTimeout(() => (copyBtn.textContent = "Copy"), 1500);
    };
    actions.appendChild(copyBtn);
  }

  const openBtn = document.createElement("a");
  openBtn.className = "btn btn-secondary btn-sm";
  openBtn.style.textDecoration = "none";
  openBtn.href = item.profileUrl || "#";
  openBtn.target = "_blank";
  openBtn.rel = "noopener noreferrer";
  openBtn.textContent = "Open Profile ↗";
  actions.appendChild(openBtn);

  card.appendChild(actions);
  return card;
}

function renderQueue() {
  const sortedDue = sortDueByPriority(queueData.due);
  const sentTodayMap = computeSentTodayByCompany(queueData.done);
  queueData.due = sortedDue;

  $("countDue").textContent = sortedDue.length;
  $("countWaiting").textContent = queueData.waiting.length;
  $("countDone").textContent = queueData.done.length;
  $("btnRunNext").disabled = busy || sortedDue.length === 0;
  const batchBtn = $("btnBatchPrepare");
  const batchInput = $("batchCount");
  if (batchBtn && batchInput) {
    const n = Math.max(1, Math.min(20, Number(batchInput.value || 5)));
    batchBtn.textContent = `Prepare Next ${n}`;
    batchBtn.disabled = busy || sortedDue.length === 0;
  }

  const renderList = (elId, items, bucket, emptyText) => {
    const wrap = $(elId);
    wrap.innerHTML = "";
    if (!items.length) {
      const div = document.createElement("div");
      div.className = "empty";
      div.textContent = emptyText;
      wrap.appendChild(div);
      return;
    }
    for (const item of items) {
      wrap.appendChild(makePersonCard(item, bucket, sentTodayMap));
    }
  };

  renderList("listDue", sortedDue, "due", "No contacts are due right now.");
  renderList(
    "listWaiting",
    queueData.waiting,
    "waiting",
    dmSettings.delayHours === 0
      ? "No contacts waiting (0h delay — accepted contacts appear immediately above)."
      : `No contacts currently in the ${dmSettings.delayHours}-hour countdown.`
  );
  renderList("listDone", queueData.done, "done", "No sent or skipped referral DMs yet.");
}

function refreshQueue() {
  $("queueError").hidden = true;
  if (!extSettings.appsScriptUrl) {
    renderQueue();
    return;
  }
  $("btnRefresh").disabled = true;
  $("btnRefresh").textContent = "Loading…";
  chrome.runtime.sendMessage(
    {
      type: "FETCH_DM_QUEUE",
      appsScriptUrl: extSettings.appsScriptUrl,
      delayHours: dmSettings.delayHours
    },
    (res) => {
      $("btnRefresh").disabled = false;
      $("btnRefresh").textContent = "Refresh Queue";
      if (!res || !res.ok) {
        $("queueError").hidden = false;
        $("queueError").textContent =
          (res && res.error) ||
          "Could not load queue. Make sure you updated Code.gs in Apps Script and deployed a New version.";
        return;
      }
      queueData = {
        due: res.data && Array.isArray(res.data.due) ? res.data.due : [],
        waiting: res.data && Array.isArray(res.data.waiting) ? res.data.waiting : [],
        done: res.data && Array.isArray(res.data.done) ? res.data.done : []
      };
      renderQueue();
    }
  );
}

function updateRowStatus(item, patch) {
  chrome.runtime.sendMessage(
    {
      type: "UPDATE_DM_ROW",
      appsScriptUrl: extSettings.appsScriptUrl,
      profileUrl: item.profileUrl,
      ...patch
    },
    () => refreshQueue()
  );
}

function runPipelineFor(item) {
  if (busy) return;
  busy = true;
  renderQueue();
  chrome.runtime.sendMessage(
    {
      type: "RUN_REFERRAL_PIPELINE",
      appsScriptUrl: extSettings.appsScriptUrl,
      profileUrl: item.profileUrl,
      name: item.name,
      company: item.company || ""
    },
    () => {
      busy = false;
      refreshQueue();
    }
  );
}

function prefillDraftOnly(item, message) {
  if (!message) {
    runPipelineFor(item);
    return;
  }
  busy = true;
  renderQueue();
  chrome.runtime.sendMessage(
    {
      type: "PREFILL_ONLY",
      appsScriptUrl: extSettings.appsScriptUrl,
      profileUrl: item.profileUrl,
      name: item.name,
      company: item.company || "",
      profilePdf: item.profilePdf || "",
      message
    },
    () => {
      busy = false;
      refreshQueue();
    }
  );
}

$("btnRefresh").addEventListener("click", refreshQueue);
$("btnRunNext").addEventListener("click", () => {
  if (queueData.due.length === 0) return;
  const first = queueData.due[0];
  const firstCardBox = $("listDue").querySelector(".draft-box");
  const draft = String(firstCardBox ? firstCardBox.value : (first.draftMessage || "")).trim();
  if (draft) prefillDraftOnly(first, draft);
  else runPipelineFor(first);
});

$("batchCount").addEventListener("input", () => {
  const n = Math.max(1, Math.min(20, Number($("batchCount").value || 5)));
  $("btnBatchPrepare").textContent = `Prepare Next ${n}`;
});

$("btnBatchPrepare").addEventListener("click", () => {
  const n = Math.max(1, Math.min(20, Number($("batchCount").value || 5)));
  const respectCap = Boolean($("batchRespectCap").checked);
  const cap = Math.max(1, Math.min(20, Number(dmSettings.dailyCompanyCap || 3)));
  const sentTodayMap = computeSentTodayByCompany(queueData.done);
  const tempCounts = new Map(sentTodayMap);

  const selected = [];
  for (const item of sortDueByPriority(queueData.due)) {
    if (selected.length >= n) break;
    const dmLower = String(item.dmStatus || "").trim().toLowerCase();
    if (dmLower === "pre-filled") continue;
    if (respectCap) {
      const ck = normalizeCompanyKey(item.company);
      const used = ck ? (tempCounts.get(ck) || 0) : 0;
      if (ck && used >= cap) continue;
      if (ck) tempCounts.set(ck, used + 1);
    }
    selected.push({
      profileUrl: item.profileUrl,
      name: item.name,
      company: item.company || "",
      current: item.current || ""
    });
  }

  if (selected.length === 0) {
    $("queueError").hidden = false;
    $("queueError").textContent = respectCap
      ? `All eligible due contacts hit today's daily company cap (${cap}). Uncheck "Cap" to override.`
      : "No un-prepared due contacts found for batch.";
    return;
  }

  $("queueError").hidden = true;
  chrome.runtime.sendMessage({ type: "RUN_BATCH_PREPARE", items: selected, draftOnly: false }, (res) => {
    if (res && res.ok) {
      showLiveBanner({
        status: "running",
        step: `Batch queued (${res.added} contact${res.added === 1 ? "" : "s"})`,
        message: "Running sequentially in your Worker Window with 8–15s safe cooldowns. Pauses on any check."
      });
    }
  });
});

// Live status updates from background.js
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[DM_STATE_KEY]) {
    showLiveBanner(changes[DM_STATE_KEY].newValue || null);
  }
  if (changes[CHAT_STATE_KEY]) {
    renderChatCounters(changes[CHAT_STATE_KEY].newValue || null);
  }
  if (changes[WATCHER_STATE_KEY]) {
    const prev = changes[WATCHER_STATE_KEY].oldValue || {};
    const next = changes[WATCHER_STATE_KEY].newValue || null;
    renderWatcherStatus(next);
    if (next && next.dueCount !== prev.dueCount && !busy) {
      refreshQueue();
    }
  }
});

// Refresh countdown timers every 60s
setInterval(() => {
  if (queueData.waiting.length > 0) renderQueue();
}, 60000);

// Handle local file:// PDF reads & direct Profiles-folder saves delegated from MV3 service worker (background.js)
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === "READ_LOCAL_PDF_VIA_PAGE" && msg.fileUrl) {
    const xhr = new XMLHttpRequest();
    xhr.open("GET", msg.fileUrl, true);
    xhr.responseType = "arraybuffer";
    xhr.onload = () => {
      if ((xhr.status === 200 || xhr.status === 0) && xhr.response && xhr.response.byteLength > 100) {
        const bytes = new Uint8Array(xhr.response);
        const chunkSize = 0x8000;
        let binary = "";
        for (let i = 0; i < bytes.length; i += chunkSize) {
          binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
        }
        sendResponse({ ok: true, base64: btoa(binary) });
      } else {
        sendResponse({ ok: false, error: `XHR status ${xhr.status}, bytes=${xhr.response ? xhr.response.byteLength : 0}` });
      }
    };
    xhr.onerror = () => sendResponse({ ok: false, error: "XMLHttpRequest failed on file:// URL" });
    xhr.send();
    return true;
  }

  if (msg.type === "SAVE_PDF_TO_PROFILES_DIR" && msg.pdfBase64) {
    (async () => {
      const handle = await idbGetProfilesHandle();
      if (!handle) {
        return { ok: false, reason: "no_folder_selected" };
      }
      const perm = await handle.queryPermission({ mode: "readwrite" });
      if (perm !== "granted") {
        return { ok: false, reason: "permission_needed" };
      }
      const safeName =
        String(msg.filename || "Profile.pdf")
          .split(/[\\/]/)
          .pop()
          .replace(/[<>:"/\\|?*\x00-\x1F]/g, " ")
          .replace(/\s+/g, " ")
          .replace(/^[.\s]+|[.\s]+$/g, "")
          .trim() || "Profile.pdf";
      const clean = String(msg.pdfBase64 || "").replace(/^data:[^;]+;base64,/, "");
      const binary = atob(clean);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const fileHandle = await handle.getFileHandle(safeName, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(bytes);
      await writable.close();
      return { ok: true, savedName: safeName, folderName: handle.name };
    })()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, reason: err.message || String(err) }));
    return true;
  }
});

// Init
loadAllSettings().then(refreshQueue);
