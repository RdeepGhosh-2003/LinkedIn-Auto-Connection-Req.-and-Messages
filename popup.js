const SETTINGS_KEY = "lrc_settings";
const LOG_KEY = "lrc_logs";
const RUN_STATE_KEY = "lrc_run_state";
const SLUG_CACHE_KEY = "lrc_company_slug_cache";

let currentSettings = globalThis.LRC.mergeSettings({});
let companySlugCache = {};
let allLogs = [];
let activeLogFilter = "all";
let activeTabId = null;
let activeTabUrl = "";
let lastConnectedNotice = "";
let isLinkedInSearchTab = false;
let pollTimer = null;

// ---------- Helpers ----------
function $(id) {
  return document.getElementById(id);
}

function showFeedback(elId, msg, isError = false) {
  const el = $(elId);
  el.textContent = msg;
  el.classList.toggle("err", isError);
  el.hidden = false;
  setTimeout(() => {
    el.hidden = true;
  }, 4000);
}

function escapeCsvCell(val) {
  const str = String(val ?? "");
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function escapeTsvCell(val) {
  return String(val ?? "").replace(/[\t\r\n]+/g, " ").trim();
}

function formatDate(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

function isSupportedLinkedInUrl(url) {
  return (
    typeof url === "string" &&
    (/^https:\/\/www\.linkedin\.com\/search\/results\/people/i.test(url) ||
      /^https:\/\/www\.linkedin\.com\/company\/[^/]+\/people/i.test(url))
  );
}

// ---------- Header Queue Button ----------
if ($("headerOpenQueue")) {
  $("headerOpenQueue").addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "OPEN_DASHBOARD" });
  });
}

// ---------- Tabs ----------
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    $(`tab-${btn.dataset.tab}`).classList.add("active");
    if (btn.dataset.tab === "log") {
      loadLogsAndRender();
    }
  });
});

// ---------- Settings UI ----------
function renderCategoryCheckboxes() {
  const wrap = $("categoryChecks");
  wrap.innerHTML = "";
  for (const [key, cat] of Object.entries(globalThis.LRC.DEFAULT_CATEGORIES)) {
    const label = document.createElement("label");
    label.className = "check-item";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.dataset.cat = key;
    cb.checked = Boolean(currentSettings.categories && currentSettings.categories[key]);
    const span = document.createElement("span");
    span.textContent = cat.label;
    label.append(cb, span);
    wrap.appendChild(label);
  }
}

function populateSettingsUI() {
  $("skipInterns").checked = Boolean(currentSettings.skipInterns);
  $("logProfiles").checked = Boolean(currentSettings.logProfiles);
  $("sendWithoutNote").checked = Boolean(currentSettings.sendWithoutNote);
  $("connectViaProfileMore").checked = Boolean(currentSettings.connectViaProfileMore);
  $("fetchExRoles").checked = Boolean(currentSettings.fetchExRoles);
  $("noteTemplateWrap").hidden = Boolean(currentSettings.sendWithoutNote);
  $("noteTemplate").value = currentSettings.noteTemplate || "";
  $("dryRun").checked = Boolean(currentSettings.dryRun);
  $("skipDuplicates").checked = Boolean(currentSettings.skipDuplicates);
  $("autoNextPage").checked = Boolean(currentSettings.autoNextPage);
  $("maxRequests").value = currentSettings.maxRequests;
  $("maxPages").value = currentSettings.maxPages;
  $("minDelaySec").value = currentSettings.minDelaySec;
  $("maxDelaySec").value = currentSettings.maxDelaySec;

  $("sheetUrl").value = currentSettings.sheetUrl || "";
  $("appsScriptUrl").value = currentSettings.appsScriptUrl || "";
  $("autoSyncToSheet").checked = Boolean(currentSettings.autoSyncToSheet);
  $("targetCompany").value = currentSettings.targetCompany || "";
  $("targetCompanyRun").value = currentSettings.targetCompany || "";
  $("requireTargetCompanyMatch").checked = Boolean(currentSettings.requireTargetCompanyMatch);
  $("customIncludeKeywords").value = currentSettings.customIncludeKeywords || "";
  $("excludeKeywords").value = currentSettings.excludeKeywords || "";
  $("showOverlay").checked = Boolean(currentSettings.showOverlay);

  const validSheet = globalThis.LRC.isValidGoogleSheetUrl(currentSettings.sheetUrl);
  $("headerOpenSheet").hidden = !validSheet;
  $("btnOpenSheet").disabled = !currentSettings.sheetUrl.trim();

  updateCompanyButtons();
  renderCategoryCheckboxes();
}

function doesTabMatchTargetCompany(tabUrl, targetCompany) {
  if (!isSupportedLinkedInUrl(tabUrl)) return false;
  const raw = (targetCompany || "").trim();
  if (!raw) return true;

  const normTarget = globalThis.LRC.normalizeText(globalThis.LRC.extractCompanyName(raw));
  const resolvedSlug =
    globalThis.LRC.parseLinkedInCompanySlug(raw) ||
    companySlugCache[globalThis.LRC.normalizeText(raw)] ||
    globalThis.LRC.KNOWN_COMPANY_SLUGS[globalThis.LRC.normalizeText(raw)] ||
    "";

  const currentSlugMatch = tabUrl.match(/linkedin\.com\/company\/([^/?#]+)\/people/i);
  if (currentSlugMatch && currentSlugMatch[1]) {
    const currentSlug = decodeURIComponent(currentSlugMatch[1]).toLowerCase();
    if (resolvedSlug) return currentSlug === resolvedSlug;
    return currentSlug.replace(/[-_]+/g, " ") === normTarget;
  }

  try {
    const u = new URL(tabUrl);
    if (/^\/search\/results\/people/i.test(u.pathname)) {
      const kw = globalThis.LRC.normalizeText(u.searchParams.get("keywords") || "");
      if (!kw) return false;
      return kw === normTarget;
    }
  } catch {}
  return false;
}

function getDisplayCompanyName(raw) {
  const name = globalThis.LRC.extractCompanyName(raw || currentSettings.targetCompany || "Flipkart").trim();
  if (!name) return "People";
  return name.length > 22 ? `${name.slice(0, 20)}…` : name;
}

function updateCompanyButtons() {
  const rawTarget = ($("targetCompanyRun").value || currentSettings.targetCompany || "Flipkart").trim();
  const company = getDisplayCompanyName(rawTarget);
  const dryRun = $("dryRun").checked;
  const tabMatchesTarget = doesTabMatchTargetCompany(activeTabUrl, rawTarget);

  $("btnOpenCompanySearch").textContent = `Open ${company} ↗`;
  if (tabMatchesTarget) {
    $("btnStart").textContent = dryRun ? "Start (Dry Run)" : "Start Sending";
    $("btnPreviewPage").disabled = false;
    if (lastConnectedNotice) {
      $("pageNotice").className = "notice ok";
      $("pageNotice").textContent = lastConnectedNotice;
    }
  } else {
    const actionLabel = dryRun ? `Open & Preview ${company}` : `Open & Start ${company}`;
    $("btnStart").textContent = actionLabel;
    $("btnPreviewPage").disabled = !isLinkedInSearchTab;
    if ($("pageNotice").classList.contains("info") || $("pageNotice").classList.contains("ok")) {
      $("pageNotice").className = "notice info";
      $("pageNotice").textContent = isLinkedInSearchTab
        ? `Click "${actionLabel}" to switch to ${company}'s company People page and run it there.`
        : `Click "${actionLabel}" to open ${company}'s LinkedIn People page and start automatically.`;
    }
  }
}

function readSettingsFromUI() {
  const categories = {};
  document.querySelectorAll('#categoryChecks input[type="checkbox"]').forEach((cb) => {
    categories[cb.dataset.cat] = cb.checked;
  });

  const minDelay = Math.max(3, Number($("minDelaySec").value) || 5);
  const maxDelay = Math.max(minDelay, Number($("maxDelaySec").value) || 8);

  return globalThis.LRC.mergeSettings({
    skipInterns: $("skipInterns").checked,
    logProfiles: $("logProfiles").checked,
    sendWithoutNote: $("sendWithoutNote").checked,
    connectViaProfileMore: $("connectViaProfileMore").checked,
    fetchExRoles: $("fetchExRoles").checked,
    noteTemplate: $("noteTemplate").value.trim(),
    dryRun: $("dryRun").checked,
    skipDuplicates: $("skipDuplicates").checked,
    autoNextPage: $("autoNextPage").checked,
    maxRequests: Math.max(1, Math.min(50, Number($("maxRequests").value) || 15)),
    maxPages: Math.max(1, Math.min(20, Number($("maxPages").value) || 5)),
    minDelaySec: minDelay,
    maxDelaySec: maxDelay,
    sheetUrl: $("sheetUrl").value.trim(),
    appsScriptUrl: $("appsScriptUrl").value.trim(),
    autoSyncToSheet: $("autoSyncToSheet").checked,
    targetCompany: ($("targetCompany").value || $("targetCompanyRun").value).trim(),
    requireTargetCompanyMatch: $("requireTargetCompanyMatch").checked,
    customIncludeKeywords: $("customIncludeKeywords").value.trim(),
    excludeKeywords: $("excludeKeywords").value.trim(),
    showOverlay: $("showOverlay").checked,
    categories
  });
}

async function saveSettings(silent = false) {
  currentSettings = readSettingsFromUI();
  await chrome.storage.local.set({ [SETTINGS_KEY]: currentSettings });
  const validSheet = globalThis.LRC.isValidGoogleSheetUrl(currentSettings.sheetUrl);
  $("headerOpenSheet").hidden = !validSheet;
  $("btnOpenSheet").disabled = !currentSettings.sheetUrl.trim();
  if (!silent) {
    showFeedback("saveFeedback", "Settings saved.");
  }
}

// Keep Target Company fields synced between Run and Sheet & Rules tabs
$("targetCompanyRun").addEventListener("input", () => {
  $("targetCompany").value = $("targetCompanyRun").value;
  updateCompanyButtons();
});
$("targetCompanyRun").addEventListener("change", () => saveSettings(true));
$("targetCompany").addEventListener("input", () => {
  $("targetCompanyRun").value = $("targetCompany").value;
  updateCompanyButtons();
});

// Auto-save Run tab controls on change
[
  "skipInterns",
  "logProfiles",
  "sendWithoutNote",
  "connectViaProfileMore",
  "fetchExRoles",
  "noteTemplate",
  "dryRun",
  "skipDuplicates",
  "autoNextPage",
  "maxRequests",
  "maxPages",
  "minDelaySec",
  "maxDelaySec"
].forEach((id) => {
  $(id).addEventListener("change", () => {
    $("noteTemplateWrap").hidden = $("sendWithoutNote").checked;
    updateCompanyButtons();
    saveSettings(true);
  });
});

async function openCompanySearch({ autoStart = false } = {}) {
  await saveSettings(true);
  const rawTarget = (currentSettings.targetCompany || "Flipkart").trim();
  const company = getDisplayCompanyName(rawTarget);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const isAnyLinkedInTab = tab && typeof tab.url === "string" && /^https:\/\/www\.linkedin\.com\//i.test(tab.url);

  const res = await chrome.runtime.sendMessage({
    type: "OPEN_COMPANY_SEARCH",
    targetCompany: rawTarget,
    autoStart,
    reuseTabId: isAnyLinkedInTab ? tab.id : null
  });
  if (res && res.ok) {
    activeTabId = res.tabId;
    activeTabUrl = res.url || "";
    const statusMsg =
      res.stage === "find_company"
        ? `Finding ${company}'s company profile → People tab…`
        : autoStart
          ? `Opening ${company}'s People tab — starting automatically…`
          : `Opening ${company}'s People tab…`;

    $("pageNotice").className = "notice info";
    $("pageNotice").textContent = statusMsg;
    if (autoStart) {
      const openingState = {
        status: "running",
        message: statusMsg,
        sent: 0,
        matched: 0,
        skipped: 0,
        internsSkipped: 0
      };
      await chrome.storage.local.set({ [RUN_STATE_KEY]: openingState });
      renderRunState(openingState);
      startPolling();
    }
  } else {
    renderRunState({ status: "stopped", message: (res && res.error) || "Could not open LinkedIn company page." });
  }
}

$("btnOpenCompanySearch").addEventListener("click", () => openCompanySearch({ autoStart: false }));

$("btnSaveSettings").addEventListener("click", () => saveSettings(false));
$("btnResetSettings").addEventListener("click", async () => {
  currentSettings = globalThis.LRC.mergeSettings({});
  populateSettingsUI();
  await chrome.storage.local.set({ [SETTINGS_KEY]: currentSettings });
  showFeedback("saveFeedback", "Reset to default rules.");
});

// Open Google Sheet buttons
function openSheetLink() {
  const url = ($("sheetUrl").value || currentSettings.sheetUrl || "").trim();
  if (!globalThis.LRC.isValidGoogleSheetUrl(url)) {
    showFeedback("saveFeedback", "Enter a valid https://docs.google.com/spreadsheets/... URL first.", true);
    return;
  }
  chrome.tabs.create({ url });
}
$("btnOpenSheet").addEventListener("click", openSheetLink);
$("headerOpenSheet").addEventListener("click", openSheetLink);

$("btnTestWebhook").addEventListener("click", async () => {
  await saveSettings(true);
  const url = currentSettings.appsScriptUrl;
  if (!globalThis.LRC.isValidAppsScriptUrl(url)) {
    $("webhookStatus").textContent = "Invalid Apps Script URL";
    $("webhookStatus").style.color = "#dc2626";
    return;
  }
  $("webhookStatus").textContent = "Testing…";
  $("webhookStatus").style.color = "#64748b";
  const res = await chrome.runtime.sendMessage({
    type: "TEST_SHEET_WEBHOOK",
    appsScriptUrl: url
  });
  if (res && res.ok) {
    $("webhookStatus").textContent = "Connected ✓";
    $("webhookStatus").style.color = "#16a34a";
  } else {
    $("webhookStatus").textContent = (res && res.error) || "Failed";
    $("webhookStatus").style.color = "#dc2626";
  }
});

// ---------- Run State UI ----------
function renderRunState(state) {
  const s = state || {
    status: "idle",
    message: "Ready",
    sent: 0,
    matched: 0,
    skipped: 0,
    internsSkipped: 0
  };
  const dot = $("statusDot");
  dot.className = `dot ${s.status || "idle"}`;
  $("statusText").textContent = s.message || "Ready";
  $("statSent").textContent = s.sent || 0;
  $("statMatched").textContent = s.matched || 0;
  $("statSkipped").textContent = s.skipped || 0;
  $("statInterns").textContent = s.internsSkipped || 0;

  const isRunning = s.status === "running";
  const isPaused = s.status === "paused";
  $("btnStart").disabled = isRunning || isPaused;
  $("btnPause").disabled = !isRunning && !isPaused;
  $("btnPause").textContent = isPaused ? "Resume" : "Pause";
  $("btnStop").disabled = !isRunning && !isPaused;
  updateCompanyButtons();

  if (s.status === "blocked" && s.blocker) {
    $("blockerAlert").textContent = s.blocker;
    $("blockerAlert").hidden = false;
  } else {
    $("blockerAlert").hidden = true;
  }
}

async function ensureContentScript(tabId) {
  try {
    const ping = await chrome.tabs.sendMessage(tabId, { type: "PING" });
    return ping;
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["shared/defaults.js", "content.js"]
    });
    return chrome.tabs.sendMessage(tabId, { type: "PING" });
  }
}

async function checkActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTabUrl = (tab && tab.url) || "";
  if (!tab || !isSupportedLinkedInUrl(activeTabUrl)) {
    isLinkedInSearchTab = false;
    activeTabId = null;
    $("pageNotice").className = "notice info";
    $("btnStart").disabled = false;
    $("btnPreviewPage").disabled = true;
    updateCompanyButtons();
    return;
  }

  activeTabId = tab.id;
  isLinkedInSearchTab = true;
  $("btnPreviewPage").disabled = false;

  try {
    const ping = await ensureContentScript(tab.id);
    const label = ping.isCompanyPeoplePage ? "Company People tab" : `Page ${ping.page}`;
    lastConnectedNotice = `Connected • ${label} • ${ping.cardCount} cards detected`;
    if (doesTabMatchTargetCompany(activeTabUrl, currentSettings.targetCompany)) {
      $("pageNotice").className = "notice ok";
      $("pageNotice").textContent = lastConnectedNotice;
    } else {
      $("pageNotice").className = "notice info";
    }
    updateCompanyButtons();
    const stateResp = await chrome.tabs.sendMessage(tab.id, { type: "GET_STATE" });
    if (stateResp && stateResp.state) {
      renderRunState(stateResp.state);
    }
  } catch {
    $("pageNotice").className = "notice error";
    $("pageNotice").textContent = "Reload the LinkedIn tab once after installing/updating the extension.";
    $("btnStart").disabled = true;
  }
}

$("btnStart").addEventListener("click", async () => {
  await saveSettings(true);
  const rawTarget = (currentSettings.targetCompany || "").trim();
  if (!activeTabId || !doesTabMatchTargetCompany(activeTabUrl, rawTarget)) {
    await openCompanySearch({ autoStart: true });
    return;
  }
  try {
    await ensureContentScript(activeTabId);
    await chrome.tabs.sendMessage(activeTabId, { type: "START_RUN" });
    startPolling();
  } catch (err) {
    renderRunState({ status: "stopped", message: `Could not start: ${err.message}` });
  }
});

$("btnPause").addEventListener("click", async () => {
  if (!activeTabId) return;
  const res = await chrome.tabs.sendMessage(activeTabId, { type: "TOGGLE_PAUSE" });
  if (res && res.state) renderRunState(res.state);
});

$("btnStop").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "CANCEL_PENDING_FLOW" }).catch(() => {});
  if (activeTabId) {
    try {
      const res = await chrome.tabs.sendMessage(activeTabId, { type: "STOP_RUN" });
      if (res && res.state) {
        renderRunState(res.state);
        return;
      }
    } catch {}
  }
  const stoppedState = {
    status: "stopped",
    message: "Stopped by user",
    sent: Number($("statSent").textContent) || 0,
    matched: Number($("statMatched").textContent) || 0,
    skipped: Number($("statSkipped").textContent) || 0,
    internsSkipped: Number($("statInterns").textContent) || 0
  };
  await chrome.storage.local.set({ [RUN_STATE_KEY]: stoppedState });
  renderRunState(stoppedState);
});

$("btnPreviewPage").addEventListener("click", async () => {
  if (!activeTabId) return;
  await saveSettings(true);
  try {
    await ensureContentScript(activeTabId);
    const res = await chrome.tabs.sendMessage(activeTabId, { type: "SCAN_PREVIEW" });
    const box = $("previewBox");
    box.hidden = false;
    if (!res || !res.items || res.items.length === 0) {
      box.innerHTML = `<div class="empty-state">No profile cards detected on this page.</div>`;
      return;
    }
    box.innerHTML = "";
    res.items.forEach((p) => {
      const div = document.createElement("div");
      div.className = "preview-item";
      const pillClass = p.match ? "match" : p.isIntern ? "intern" : "skip";
      const pillLabel = p.match ? "MATCH" : p.isIntern ? "INTERN/SKIP" : "SKIP";
      div.innerHTML = `
        <div><strong>${escapeHtml(p.name)}</strong><span class="pill ${pillClass}">${pillLabel}</span>
        <span class="pill skip">${escapeHtml(p.actionStatus)}</span></div>
        <div style="color:#475569;margin-top:2px;">${escapeHtml(p.designation)}</div>
        <div style="color:#64748b;font-size:10px;">${escapeHtml(p.reason)}</div>
      `;
      box.appendChild(div);
    });
  } catch (err) {
    $("previewBox").hidden = false;
    $("previewBox").textContent = `Preview failed: ${err.message}`;
  }
});

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ---------- Log Tab ----------
async function loadLogsAndRender() {
  const data = await chrome.storage.local.get([LOG_KEY]);
  allLogs = Array.isArray(data[LOG_KEY]) ? data[LOG_KEY] : [];
  $("logCountBadge").textContent = String(allLogs.length);
  renderLogs();
}

function classifyLogStatus(status) {
  const s = String(status || "").toLowerCase();
  if (/^sent/.test(s)) return "connected";
  if (s.includes("follow")) return "follow";
  if (s.includes("dry run") || s.startsWith("matched")) return "dryrun";
  return "other";
}

function getNormalizedLogFields(r) {
  const cleanName = globalThis.LRC.cleanPersonName(r.name || "");
  const company = r.company || "";
  const split =
    typeof r.current === "string" || typeof r.ex === "string"
      ? {
          current: globalThis.LRC.cleanCurrentRole(r.current || "", company),
          ex: (r.ex || "")
            .split(/\s*\|\s*/)
            .map((s) => globalThis.LRC.formatExEntry(s))
            .filter(Boolean)
            .join(", ")
        }
      : globalThis.LRC.splitDesignation(r.designation || "", "", company);
  return {
    name: cleanName || r.name || "",
    profileUrl: r.profileUrl || "",
    current: split.current,
    company,
    ex: split.ex,
    location: globalThis.LRC.cleanLocation(r.location || ""),
    status: r.status || "",
    reason: r.reason || "",
    connectedAt: r.connectedAt || "",
    timestamp: r.timestamp || ""
  };
}

function getFilteredLogs() {
  const q = ($("logSearch").value || "").toLowerCase().trim();
  return allLogs.filter((r) => {
    if (activeLogFilter !== "all" && classifyLogStatus(r.status) !== activeLogFilter) {
      return false;
    }
    if (q) {
      const f = getNormalizedLogFields(r);
      return `${f.name} ${f.current} ${f.ex} ${r.designation} ${f.status} ${f.reason} ${f.location} ${f.company} ${f.profileUrl}`.toLowerCase().includes(q);
    }
    return true;
  });
}

function updateFilterChipCounts() {
  const counts = { all: allLogs.length, connected: 0, follow: 0, dryrun: 0, other: 0 };
  for (const r of allLogs) {
    counts[classifyLogStatus(r.status)]++;
  }
  $("fcAll").textContent = String(counts.all);
  $("fcConnected").textContent = String(counts.connected);
  $("fcFollow").textContent = String(counts.follow);
  $("fcDryRun").textContent = String(counts.dryrun);
  $("fcOther").textContent = String(counts.other);
}

function renderLogs() {
  updateFilterChipCounts();
  const filtered = getFilteredLogs();

  const list = $("logList");
  list.innerHTML = "";
  if (filtered.length === 0) {
    list.innerHTML = `<div class="empty-state">${
      allLogs.length === 0
        ? "No profiles logged yet. Run a scan or send requests to populate this log."
        : "No logged profiles match this filter."
    }</div>`;
    return;
  }

  for (const r of filtered.slice(0, 200)) {
    const f = getNormalizedLogFields(r);
    const card = document.createElement("div");
    card.className = "log-entry";
    const kind = classifyLogStatus(f.status);
    const statusClass =
      kind === "connected" ? "match" : kind === "follow" ? "follow" : kind === "dryrun" ? "dry" : "skip";
    card.innerHTML = `
      <div class="log-head">
        <a class="log-name" href="${escapeHtml(f.profileUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(f.name)}</a>
        <div>
          <span class="pill ${statusClass}">${escapeHtml(f.status)}</span>
          ${r.sheetSynced ? `<span class="pill synced">Sheet ✓</span>` : ""}
        </div>
      </div>
      <div class="log-role">${escapeHtml(f.current || "Not listed")}${f.ex ? `<div style="color:#64748b;font-size:10.5px;margin-top:2px;">Ex: ${escapeHtml(f.ex)}</div>` : ""}${/^skipped/i.test(f.status) && f.reason ? `<div style="color:#92400e;font-size:10.5px;margin-top:2px;">${escapeHtml(f.reason)}</div>` : ""}</div>
      <div class="log-meta">
        <span>${escapeHtml(f.location || f.company || "")}</span>
        <span>${escapeHtml(formatDate(f.timestamp))}</span>
      </div>
    `;
    list.appendChild(card);
  }
}

document.querySelectorAll("#logFilters .chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    document.querySelectorAll("#logFilters .chip").forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");
    activeLogFilter = chip.dataset.filter || "all";
    renderLogs();
  });
});

$("logSearch").addEventListener("input", renderLogs);

$("btnExportCsv").addEventListener("click", () => {
  const rowsToExport = getFilteredLogs();
  if (rowsToExport.length === 0) {
    showFeedback("logFeedback", "No logged entries match the current filter.", true);
    return;
  }
  const headers = ["Name", "Profile URL", "Current", "Company", "Ex", "Location", "Status", "Match Reason", "Connected At", "Timestamp", "Sheet Synced"];
  const rows = [
    headers.join(","),
    ...rowsToExport.map((r) => {
      const f = getNormalizedLogFields(r);
      return [
        f.name,
        f.profileUrl,
        f.current,
        f.company,
        f.ex,
        f.location,
        f.status,
        f.reason,
        f.connectedAt,
        f.timestamp,
        r.sheetSynced ? "Yes" : "No"
      ]
        .map(escapeCsvCell)
        .join(",");
    })
  ];
  const blob = new Blob([rows.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const suffix = activeLogFilter === "all" ? "" : `-${activeLogFilter}`;
  a.download = `linkedin-referrals${suffix}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  showFeedback("logFeedback", `Exported ${rowsToExport.length} row(s) to CSV.`);
});

$("btnCopyTsv").addEventListener("click", async () => {
  const rowsToCopy = getFilteredLogs();
  if (rowsToCopy.length === 0) {
    showFeedback("logFeedback", "No logged entries match the current filter.", true);
    return;
  }
  const headers = ["Name", "Profile URL", "Current", "Company", "Ex", "Location", "Status", "Match Reason", "Connected At", "Timestamp"];
  const lines = [
    headers.join("\t"),
    ...rowsToCopy.map((r) => {
      const f = getNormalizedLogFields(r);
      return [
        f.name,
        f.profileUrl,
        f.current,
        f.company,
        f.ex,
        f.location,
        f.status,
        f.reason,
        f.connectedAt,
        formatDate(f.timestamp)
      ]
        .map(escapeTsvCell)
        .join("\t");
    })
  ];
  await navigator.clipboard.writeText(lines.join("\n"));
  showFeedback("logFeedback", "Copied! Paste directly into your Google Sheet.");
});

$("btnSyncSheet").addEventListener("click", async () => {
  await saveSettings(true);
  if (!globalThis.LRC.isValidAppsScriptUrl(currentSettings.appsScriptUrl)) {
    showFeedback("logFeedback", "Add your Apps Script Web App URL in Sheet & Rules first.", true);
    return;
  }
  const res = await chrome.runtime.sendMessage({
    type: "SYNC_ALL_UNSYNCED",
    appsScriptUrl: currentSettings.appsScriptUrl
  });
  if (res && res.ok) {
    showFeedback("logFeedback", `Synced ${res.syncedCount} new row(s) to Google Sheet.`);
    loadLogsAndRender();
  } else {
    showFeedback("logFeedback", (res && res.error) || "Sync failed.", true);
  }
});

$("btnClearLog").addEventListener("click", async () => {
  if (!confirm("Clear all locally saved profile logs? (This won't delete rows already in Google Sheets.)")) {
    return;
  }
  allLogs = [];
  await chrome.storage.local.set({ [LOG_KEY]: [] });
  $("logCountBadge").textContent = "0";
  renderLogs();
  showFeedback("logFeedback", "Local log cleared.");
});

// ---------- Live Polling ----------
function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    let gotState = false;
    if (activeTabId) {
      try {
        const res = await chrome.tabs.sendMessage(activeTabId, { type: "GET_STATE" });
        if (res && res.state) {
          renderRunState(res.state);
          gotState = true;
        }
      } catch {}
    }
    const data = await chrome.storage.local.get([LOG_KEY, RUN_STATE_KEY]);
    if (!gotState && data[RUN_STATE_KEY]) {
      renderRunState(data[RUN_STATE_KEY]);
    }
    const count = Array.isArray(data[LOG_KEY]) ? data[LOG_KEY].length : 0;
    $("logCountBadge").textContent = String(count);
  }, 1000);
}

// ---------- Init ----------
(async function init() {
  const data = await chrome.storage.local.get([SETTINGS_KEY, RUN_STATE_KEY, LOG_KEY, SLUG_CACHE_KEY]);
  currentSettings = globalThis.LRC.mergeSettings(data[SETTINGS_KEY]);
  companySlugCache = data[SLUG_CACHE_KEY] || {};
  allLogs = Array.isArray(data[LOG_KEY]) ? data[LOG_KEY] : [];
  $("logCountBadge").textContent = String(allLogs.length);
  populateSettingsUI();
  if (data[RUN_STATE_KEY]) renderRunState(data[RUN_STATE_KEY]);
  await checkActiveTab();
  startPolling();
})();
