importScripts("shared/defaults.js");

const SETTINGS_KEY = "lrc_settings";
const LOG_KEY = "lrc_logs";
const RUN_STATE_KEY = "lrc_run_state";
const PENDING_FLOW_KEY = "lrc_pending_flow";
const SLUG_CACHE_KEY = "lrc_company_slug_cache";
const DM_STATE_KEY = "lrc_dm_state";
const DM_SETTINGS_KEY = "lrc_dm_settings";
const RESUME_KEY = "lrc_resume_pdf";
const WATCHER_STATE_KEY = "lrc_watcher_state";
const WATCHER_SEEN_KEY = "lrc_watcher_seen";
const AUTO_QUEUE_KEY = "lrc_auto_queue";
const CHAT_STATE_KEY = "lrc_company_chat_state";
const WORKER_WINDOW_KEY = "lrc_worker_window_id";
const NOTIF_MAP_KEY = "lrc_notif_map";
const WATCHER_ALARM_NAME = "lrc_acceptance_watcher";
const MAX_SEEN_URLS = 800;
const MAX_NOTIF_MAP = 60;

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
  autoPrepareMode: "notify", // "notify" | "auto_draft" | "auto_prefill"
  maxProfilesPerChat: 6,
  autoDeleteChatAtLimit: true,
  dailyCompanyCap: 3,
  useWorkerWindow: true
};

let watcherCheckInFlight = false;
let pipelineBusy = false;
let autoQueueRunning = false;

let pendingPdfRename = null;

function sanitizeFilenamePart(str) {
  return String(str || "")
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .trim();
}

function buildProfilePdfFilename(name, company) {
  const cleanedName = sanitizeFilenamePart(globalThis.LRC.cleanPersonName(name || ""));
  const cleanedCompany = sanitizeFilenamePart(globalThis.LRC.extractCompanyName(company || ""));
  let stem = "";
  if (cleanedName && cleanedCompany) {
    stem = `${cleanedName} - ${cleanedCompany}`;
  } else if (cleanedName) {
    stem = cleanedName;
  } else if (cleanedCompany) {
    stem = `Profile - ${cleanedCompany}`;
  } else {
    stem = "Profile";
  }
  stem = stem.slice(0, 120).replace(/[.\s]+$/g, "").trim() || "Profile";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem)) {
    stem = `${stem} Profile`;
  }
  return `${stem}.pdf`;
}

if (chrome.downloads && chrome.downloads.onDeterminingFilename) {
  chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
    if (!pendingPdfRename || Date.now() > pendingPdfRename.expiresAt) {
      pendingPdfRename = null;
      return;
    }
    if (item && chrome.runtime && item.byExtensionId === chrome.runtime.id) {
      return;
    }
    const urlStr = String((item && (item.finalUrl || item.url)) || "");
    const nameStr = String((item && item.filename) || "");
    const mimeStr = String((item && item.mime) || "");
    const isPdf =
      /\.pdf$/i.test(nameStr) ||
      /pdf/i.test(mimeStr) ||
      /\.pdf([?#]|$)/i.test(urlStr) ||
      /x-ambry-um-filename=[^&]*\.pdf/i.test(urlStr);
    const isAmbryNonImage = /linkedin\.com\/ambry\//i.test(urlStr) && !/^image\//i.test(mimeStr);
    if (!isPdf && !isAmbryNonImage) {
      return;
    }
    const targetName = pendingPdfRename.filename;
    pendingPdfRename = null;
    suggest({ filename: `Profiles/${targetName}`, conflictAction: "uniquify" });
  });
}

function isCompanySearchUrl(url) {
  return (
    typeof url === "string" &&
    /^https:\/\/www\.linkedin\.com\/search\/results\/companies/i.test(url)
  );
}

function isPeopleTargetUrl(url) {
  return (
    typeof url === "string" &&
    (/^https:\/\/www\.linkedin\.com\/company\/[^/]+\/people/i.test(url) ||
      /^https:\/\/www\.linkedin\.com\/search\/results\/people/i.test(url))
  );
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function setFlowStatus(status, message, blocker = null) {
  const next = {
    status,
    message,
    sent: 0,
    matched: 0,
    skipped: 0,
    internsSkipped: 0,
    page: 1,
    pagesProcessed: 0,
    blocker,
    updatedAt: new Date().toISOString()
  };
  await chrome.storage.local.set({ [RUN_STATE_KEY]: next });
  if (status === "running") {
    chrome.action.setBadgeText({ text: "…" });
    chrome.action.setBadgeBackgroundColor({ color: "#0a66c2" });
  } else if (status === "blocked") {
    chrome.action.setBadgeText({ text: "!" });
    chrome.action.setBadgeBackgroundColor({ color: "#dc2626" });
  } else if (status === "stopped") {
    chrome.action.setBadgeText({ text: "" });
  }
}

async function ensureInjected(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: "PING" });
    return true;
  } catch {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["shared/defaults.js", "content.js"]
      });
      return true;
    } catch {
      return false;
    }
  }
}

async function handleFindCompanyStage(tabId, flow) {
  await setFlowStatus("running", `Looking up "${flow.targetCompany}" company profile…`);

  let result = null;
  for (let attempt = 0; attempt < 12; attempt++) {
    await delay(attempt === 0 ? 1200 : 750);
    // Stop if the pending flow was cancelled or replaced
    const check = await chrome.storage.local.get([PENDING_FLOW_KEY]);
    if (!check[PENDING_FLOW_KEY] || check[PENDING_FLOW_KEY].tabId !== tabId || check[PENDING_FLOW_KEY].stage !== "find_company") {
      return;
    }
    const ok = await ensureInjected(tabId);
    if (!ok) continue;
    try {
      result = await chrome.tabs.sendMessage(tabId, {
        type: "FIND_COMPANY_URL",
        targetCompany: flow.targetCompany
      });
    } catch {
      continue;
    }
    if (result && (result.ok || result.blocked)) break;
  }

  if (!result || !result.ok) {
    await chrome.storage.local.remove([PENDING_FLOW_KEY]);
    if (result && result.blocked) {
      await setFlowStatus("blocked", result.error, result.error);
    } else {
      await setFlowStatus(
        "stopped",
        (result && result.error) || `Could not find LinkedIn company page for "${flow.targetCompany}".`
      );
    }
    return;
  }

  // Cache resolved company slug so future runs jump directly to /company/<slug>/people/
  const normKey = globalThis.LRC.normalizeText(flow.targetCompany);
  const cacheData = await chrome.storage.local.get([SLUG_CACHE_KEY]);
  const slugCache = cacheData[SLUG_CACHE_KEY] || {};
  if (normKey && result.slug) {
    slugCache[normKey] = result.slug;
    await chrome.storage.local.set({ [SLUG_CACHE_KEY]: slugCache });
  }

  await setFlowStatus("running", `Opening ${result.name || flow.targetCompany} → People…`);
  await chrome.storage.local.set({
    [PENDING_FLOW_KEY]: {
      ...flow,
      stage: flow.autoStart ? "run_people" : "done",
      targetSlug: result.slug,
      expiresAt: Date.now() + 90000
    }
  });
  chrome.tabs.update(tabId, { url: result.peopleUrl, active: true });
}

async function handleRunPeopleStage(tabId, flow) {
  await setFlowStatus("running", `Waiting for ${flow.targetCompany} employees to load…`);

  let ready = false;
  for (let attempt = 0; attempt < 14; attempt++) {
    await delay(attempt === 0 ? 1500 : 800);
    const check = await chrome.storage.local.get([PENDING_FLOW_KEY]);
    if (!check[PENDING_FLOW_KEY] || check[PENDING_FLOW_KEY].tabId !== tabId) {
      return;
    }
    const ok = await ensureInjected(tabId);
    if (!ok) continue;
    try {
      const ping = await chrome.tabs.sendMessage(tabId, { type: "PING" });
      if (ping && ping.cardCount > 0) {
        ready = true;
        break;
      }
    } catch {}
  }

  await chrome.storage.local.remove([PENDING_FLOW_KEY]);

  if (!ready) {
    // Still attempt START_RUN once so content.js can report login/verification blocker if any
    await ensureInjected(tabId);
  }
  try {
    await chrome.tabs.sendMessage(tabId, { type: "START_RUN" });
  } catch (err) {
    await setFlowStatus("stopped", `Could not start on People tab: ${err.message || "Reload the tab and retry."}`);
  }
}

let inFlightKey = "";

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete") return;
  chrome.storage.local.get([PENDING_FLOW_KEY], async (data) => {
    const flow = data[PENDING_FLOW_KEY];
    if (!flow || flow.tabId !== tabId) return;
    if (Date.now() > (flow.expiresAt || 0)) {
      chrome.storage.local.remove([PENDING_FLOW_KEY]);
      return;
    }
    const url = (tab && tab.url) || "";
    const key = `${tabId}:${flow.stage}`;
    if (inFlightKey === key) return;

    if (flow.stage === "find_company" && isCompanySearchUrl(url)) {
      inFlightKey = key;
      try {
        await handleFindCompanyStage(tabId, flow);
      } finally {
        if (inFlightKey === key) inFlightKey = "";
      }
    } else if (flow.stage === "run_people" && isPeopleTargetUrl(url)) {
      inFlightKey = key;
      try {
        await handleRunPeopleStage(tabId, flow);
      } finally {
        if (inFlightKey === key) inFlightKey = "";
      }
    } else if (flow.stage === "done" && isPeopleTargetUrl(url)) {
      chrome.storage.local.remove([PENDING_FLOW_KEY]);
      await setFlowStatus("idle", `Opened ${flow.targetCompany} People tab.`);
    }
  });
});

async function connectViaProfileMoreTab(profileUrl, name, settings) {
  let tempTab = null;
  let shouldKeepOpen = false;
  try {
    tempTab = await chrome.tabs.create({ url: profileUrl, active: false });
    if (!tempTab || !tempTab.id) {
      return { outcome: "tab_create_failed" };
    }
    const tabId = tempTab.id;

    // Wait for page load complete (up to 15s), checking current status immediately to avoid races
    await waitForTabComplete(tabId, 15000);

    // Retry while profile top-card buttons hydrate
    let lastRes = { outcome: "profile_loading" };
    for (let attempt = 0; attempt < 8; attempt++) {
      await delay(attempt === 0 ? 1500 : 900);
      const ok = await ensureInjected(tabId);
      if (!ok) continue;
      try {
        lastRes = await chrome.tabs.sendMessage(tabId, {
          type: "CONNECT_FROM_PROFILE_PAGE",
          name,
          settings
        });
      } catch (err) {
        lastRes = { outcome: "error", reason: err.message };
        continue;
      }
      if (!lastRes || (lastRes.outcome !== "profile_loading" && lastRes.outcome !== "profile_card_missing")) {
        break;
      }
    }

    if (lastRes && lastRes.outcome === "blocked") {
      // Surface the verification/login tab so the user can see and resolve it manually
      shouldKeepOpen = true;
      try {
        await chrome.tabs.update(tabId, { active: true });
      } catch {}
    }

    return lastRes || { outcome: "no_connect_option" };
  } catch (err) {
    return { outcome: "error", reason: err.message };
  } finally {
    if (tempTab && tempTab.id && !shouldKeepOpen) {
      try {
        await chrome.tabs.remove(tempTab.id);
      } catch {}
    }
  }
}

async function fetchProfileExperienceTab(profileUrl, targetCompany) {
  let tempTab = null;
  let shouldKeepOpen = false;
  try {
    tempTab = await chrome.tabs.create({ url: profileUrl, active: false });
    if (!tempTab || !tempTab.id) {
      return { ok: false, error: "tab_create_failed" };
    }
    const tabId = tempTab.id;

    await waitForTabComplete(tabId, 15000);

    let lastRes = { ok: false, loading: true, exFormatted: "" };
    for (let attempt = 0; attempt < 6; attempt++) {
      await delay(attempt === 0 ? 1500 : 800);
      const ok = await ensureInjected(tabId);
      if (!ok) continue;
      try {
        lastRes = await chrome.tabs.sendMessage(tabId, {
          type: "GET_PROFILE_EXPERIENCE",
          targetCompany
        });
      } catch (err) {
        lastRes = { ok: false, error: err.message };
        continue;
      }
      if (!lastRes || !lastRes.loading) break;
    }

    if (lastRes && lastRes.blocked) {
      shouldKeepOpen = true;
      try {
        await chrome.tabs.update(tabId, { active: true });
      } catch {}
    }

    return lastRes || { ok: false, exFormatted: "" };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    if (tempTab && tempTab.id && !shouldKeepOpen) {
      try {
        await chrome.tabs.remove(tempTab.id);
      } catch {}
    }
  }
}

async function postToAppsScript(appsScriptUrl, payload) {
  if (!globalThis.LRC.isValidAppsScriptUrl(appsScriptUrl)) {
    return { ok: false, error: "Invalid Google Apps Script Web App URL." };
  }

  try {
    // Use text/plain to avoid unnecessary CORS preflight while Apps Script still parses JSON body
    const res = await fetch(appsScriptUrl.trim(), {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
      redirect: "follow"
    });

    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}

    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}: ${text.slice(0, 120)}` };
    }
    if (json && json.ok === false) {
      return { ok: false, error: json.error || "Apps Script returned an error." };
    }
    return { ok: true, data: json || { raw: text.slice(0, 120) } };
  } catch (err) {
    return { ok: false, error: err.message || "Network error posting to Apps Script." };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === "SYNC_ROW_TO_SHEET") {
    const r = msg.row || {};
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
    postToAppsScript(msg.appsScriptUrl, {
      action: "append",
      rows: [
        {
          name: globalThis.LRC.cleanPersonName(r.name || ""),
          profileUrl: r.profileUrl || "",
          current: split.current,
          company,
          ex: split.ex,
          designation: r.designation || "",
          location: globalThis.LRC.cleanLocation(r.location || ""),
          status: r.status || "",
          reason: r.reason || "",
          timestamp: r.timestamp || new Date().toISOString()
        }
      ]
    }).then(sendResponse);
    return true;
  }

  if (msg.type === "SYNC_ALL_UNSYNCED") {
    chrome.storage.local.get([LOG_KEY], async (data) => {
      const logs = Array.isArray(data[LOG_KEY]) ? data[LOG_KEY] : [];
      const unsynced = logs.filter(
        (r) => !r.sheetSynced && /^(sent|matched)/i.test(r.status || "")
      );
      if (unsynced.length === 0) {
        sendResponse({ ok: true, syncedCount: 0 });
        return;
      }

      const payloadRows = unsynced.map((r) => {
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
          name: globalThis.LRC.cleanPersonName(r.name || ""),
          profileUrl: r.profileUrl || "",
          current: split.current,
          company,
          ex: split.ex,
          designation: r.designation || "",
          location: globalThis.LRC.cleanLocation(r.location || ""),
          status: r.status || "",
          reason: r.reason || "",
          timestamp: r.timestamp || new Date().toISOString()
        };
      });

      const res = await postToAppsScript(msg.appsScriptUrl, {
        action: "append",
        rows: payloadRows
      });

      if (!res.ok) {
        sendResponse(res);
        return;
      }

      const syncedIds = new Set(unsynced.map((r) => r.id));
      const updated = logs.map((r) => (syncedIds.has(r.id) ? { ...r, sheetSynced: true } : r));
      chrome.storage.local.set({ [LOG_KEY]: updated }, () => {
        sendResponse({ ok: true, syncedCount: unsynced.length, data: res.data });
      });
    });
    return true;
  }

  if (msg.type === "CONNECT_VIA_PROFILE_MORE") {
    connectViaProfileMoreTab(msg.profileUrl, msg.name || "", msg.settings || {})
      .then(sendResponse)
      .catch((err) => sendResponse({ outcome: "error", reason: err.message }));
    return true;
  }

  if (msg.type === "FETCH_PROFILE_EXPERIENCE") {
    fetchProfileExperienceTab(msg.profileUrl, msg.targetCompany || "")
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.type === "TEST_SHEET_WEBHOOK") {
    postToAppsScript(msg.appsScriptUrl, {
      action: "ping"
    }).then(sendResponse);
    return true;
  }

  if (msg.type === "OPEN_COMPANY_SEARCH") {
    const rawTarget = (msg.targetCompany || "Flipkart").trim();
    const companyName = globalThis.LRC.extractCompanyName(rawTarget) || rawTarget;
    const autoStart = Boolean(msg.autoStart);
    const reuseTabId = msg.reuseTabId || null;

    chrome.storage.local.get([SLUG_CACHE_KEY], (cacheData) => {
      const slugCache = cacheData[SLUG_CACHE_KEY] || {};
      const normKey = globalThis.LRC.normalizeText(rawTarget);
      const knownSlug =
        globalThis.LRC.parseLinkedInCompanySlug(rawTarget) ||
        slugCache[normKey] ||
        globalThis.LRC.KNOWN_COMPANY_SLUGS[normKey] ||
        "";

      const targetUrl = knownSlug
        ? globalThis.LRC.buildCompanyPeopleUrl(knownSlug)
        : globalThis.LRC.buildLinkedInCompanySearchUrl(companyName);
      const initialStage = knownSlug ? (autoStart ? "run_people" : "done") : "find_company";

      const handleTab = (tab) => {
        if (!tab || !tab.id) {
          sendResponse({ ok: false, error: "Could not open LinkedIn tab." });
          return;
        }
        const flow = {
          tabId: tab.id,
          stage: initialStage,
          targetCompany: companyName,
          targetSlug: knownSlug || null,
          autoStart,
          expiresAt: Date.now() + 90000
        };
        if (autoStart || initialStage === "find_company") {
          chrome.storage.local.set({ [PENDING_FLOW_KEY]: flow }, () => {
            sendResponse({ ok: true, tabId: tab.id, url: targetUrl, stage: initialStage, knownSlug });
          });
        } else {
          chrome.storage.local.remove([PENDING_FLOW_KEY], () => {
            sendResponse({ ok: true, tabId: tab.id, url: targetUrl, stage: "done", knownSlug });
          });
        }
      };

      if (reuseTabId) {
        chrome.tabs.update(reuseTabId, { url: targetUrl, active: true }, handleTab);
      } else {
        chrome.tabs.create({ url: targetUrl, active: true }, handleTab);
      }
    });
    return true;
  }

  if (msg.type === "CANCEL_PENDING_FLOW") {
    chrome.storage.local.remove([PENDING_FLOW_KEY], () => {
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === "RUN_STATE_UPDATED" && msg.state) {
    const s = msg.state;
    if (s.status === "running") {
      chrome.action.setBadgeText({ text: String(s.sent || 0) });
      chrome.action.setBadgeBackgroundColor({ color: "#0a66c2" });
    } else if (s.status === "blocked") {
      chrome.action.setBadgeText({ text: "!" });
      chrome.action.setBadgeBackgroundColor({ color: "#dc2626" });
    } else if (s.status === "paused") {
      chrome.action.setBadgeText({ text: "II" });
      chrome.action.setBadgeBackgroundColor({ color: "#d97706" });
    } else if (s.status === "completed") {
      chrome.action.setBadgeText({ text: "✓" });
      chrome.action.setBadgeBackgroundColor({ color: "#16a34a" });
    } else {
      refreshIdleBadgeFromWatcher();
    }
  }

  // ---------- Referral DM Pipeline (PDF -> Gemini UI -> Pre-fill + Resume) ----------

  if (msg.type === "OPEN_DASHBOARD") {
    const dashUrl = chrome.runtime.getURL("dashboard.html");
    chrome.tabs.query({ url: dashUrl }, (tabs) => {
      if (tabs && tabs.length > 0) {
        chrome.tabs.update(tabs[0].id, { active: true });
        sendResponse({ ok: true, tabId: tabs[0].id });
      } else {
        chrome.tabs.create({ url: dashUrl, active: true }, (tab) => {
          sendResponse({ ok: true, tabId: tab && tab.id });
        });
      }
    });
    return true;
  }

  if (msg.type === "CHECK_FILE_ACCESS") {
    if (chrome.extension && chrome.extension.isAllowedFileSchemeAccess) {
      chrome.extension.isAllowedFileSchemeAccess((allowed) => {
        sendResponse({ ok: true, allowed: Boolean(allowed) });
      });
    } else {
      sendResponse({ ok: true, allowed: false });
    }
    return true;
  }

  if (msg.type === "FETCH_DM_QUEUE") {
    postToAppsScript(msg.appsScriptUrl, {
      action: "listDue",
      delayHours: Number(msg.delayHours ?? 3)
    }).then(sendResponse);
    return true;
  }

  if (msg.type === "UPDATE_DM_ROW") {
    postToAppsScript(msg.appsScriptUrl, {
      action: "updateDm",
      profileUrl: msg.profileUrl || "",
      dmStatus: msg.dmStatus,
      dmSentAt: msg.dmSentAt,
      draftMessage: msg.draftMessage,
      profilePdf: msg.profilePdf
    }).then(sendResponse);
    return true;
  }

  if (msg.type === "PREFILL_ONLY") {
    prefillOnlyExclusive(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.type === "RUN_REFERRAL_PIPELINE") {
    runPipelineExclusive(msg)
      .then(sendResponse)
      .catch(async (err) => {
        await setDmState({
          status: "error",
          step: "Error",
          message: err.message || String(err),
          profileUrl: msg.profileUrl || "",
          name: msg.name || ""
        });
        sendResponse({ ok: false, error: err.message || String(err) });
      });
    return true;
  }

  if (msg.type === "WATCHER_CHECK_NOW") {
    checkAcceptedConnectionsNow({ trigger: "manual" })
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (msg.type === "TEST_NOTIFICATION") {
    showDesktopNotification({
      kind: "test",
      title: "LinkedIn Referral Connector",
      message: "Desktop alerts are working! New accepted connections will pop up here with a Prepare DM button."
    })
      .then((id) => sendResponse({ ok: Boolean(id), notificationId: id }))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (msg.type === "AUTO_MARK_SENT") {
    handleAutoMarkSent(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (msg.type === "TEST_GEMINI_SKILL") {
    runGeminiSkillSelfCheck()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (msg.type === "RUN_BATCH_PREPARE") {
    enqueueBatchPrepare(msg.items || [], Boolean(msg.draftOnly))
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (msg.type === "RESET_CHAT_COUNTERS") {
    chrome.storage.local.remove([CHAT_STATE_KEY], () => {
      sendResponse({ ok: true });
    });
    return true;
  }
});

async function setDmState(patch) {
  const prevData = await chrome.storage.local.get([DM_STATE_KEY]);
  const next = {
    ...(prevData[DM_STATE_KEY] || {}),
    ...patch,
    updatedAt: new Date().toISOString()
  };
  await chrome.storage.local.set({ [DM_STATE_KEY]: next });
  return next;
}

function waitForTabComplete(tabId, timeoutMs = 20000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpd);
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    const onUpd = (id, info) => {
      if (id === tabId && info.status === "complete") {
        finish(true);
      }
    };
    chrome.tabs.onUpdated.addListener(onUpd);
    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError || !tab) return;
      if (tab.status === "complete") {
        finish(true);
      }
    });
  });
}

async function ensureDmScript(tabId, pingType, file) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: pingType });
    return true;
  } catch {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: [file] });
      return true;
    } catch {
      return false;
    }
  }
}

function waitForPdfDownloadOrAmbry(startedAtMs, timeoutMs = 35000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.downloads.onChanged.removeListener(onChanged);
      chrome.downloads.onCreated.removeListener(onCreated);
      chrome.tabs.onUpdated.removeListener(onTabUpdated);
      chrome.tabs.onCreated.removeListener(onTabCreated);
      resolve(res);
    };

    const timer = setTimeout(() => {
      finish({ ok: false, error: "Timed out waiting for LinkedIn Profile PDF (download or /ambry/ tab)." });
    }, timeoutMs);

    const trackedIds = new Set();

    const inspectAmbryTab = (tabId, url) => {
      if (!url || !/^https:\/\/www\.linkedin\.com\/ambry\//i.test(url)) return;
      const nameMatch = url.match(/[?&]x-ambry-um-filename=([^&]+)/i);
      const filename = nameMatch ? decodeURIComponent(nameMatch[1]) : "Profile.pdf";
      finish({ ok: true, mode: "ambry", ambryUrl: url, tabId, filename });
    };

    const onTabCreated = (tab) => {
      if (!tab) return;
      const candidate = tab.pendingUrl || tab.url || "";
      inspectAmbryTab(tab.id, candidate);
    };

    const onTabUpdated = (tabId, changeInfo, tab) => {
      const candidate = (changeInfo && changeInfo.url) || (tab && tab.url) || "";
      inspectAmbryTab(tabId, candidate);
    };

    const inspectCompleted = (downloadId) => {
      chrome.downloads.search({ id: downloadId }, (items) => {
        const item = items && items[0];
        if (!item) return;
        const fname = item.filename || "";
        const isPdf = /\.pdf$/i.test(fname) || /pdf/i.test(item.mime || "");
        if (!isPdf) return;
        if (item.state === "complete") {
          finish({
            ok: true,
            mode: "download",
            id: item.id,
            filename: fname,
            url: item.url || "",
            finalUrl: item.finalUrl || ""
          });
        } else if (item.state === "interrupted") {
          finish({ ok: false, error: `PDF download interrupted (${item.error || "unknown"}).` });
        }
      });
    };

    const onCreated = (item) => {
      if (!item || !item.id) return;
      if (chrome.runtime && item.byExtensionId === chrome.runtime.id) return;
      const startTime = item.startTime ? Date.parse(item.startTime) : Date.now();
      if (startTime + 2000 < startedAtMs) return;
      const isPdf = /\.pdf$/i.test(item.filename || "") || /pdf/i.test(item.mime || "") || /linkedin.*(ambry|pdf)/i.test(item.url || "");
      if (isPdf) {
        trackedIds.add(item.id);
        if (item.state === "complete") {
          inspectCompleted(item.id);
        }
      }
    };

    const onChanged = (delta) => {
      if (!delta || !delta.id) return;
      if (!trackedIds.has(delta.id)) {
        if (delta.state && delta.state.current === "complete") {
          chrome.downloads.search({ id: delta.id }, (items) => {
            const item = items && items[0];
            if (!item) return;
            if (chrome.runtime && item.byExtensionId === chrome.runtime.id) return;
            const startTime = item.startTime ? Date.parse(item.startTime) : 0;
            if (startTime + 2000 < startedAtMs) return;
            if (/\.pdf$/i.test(item.filename || "") || /pdf/i.test(item.mime || "")) {
              finish({
                ok: true,
                mode: "download",
                id: item.id,
                filename: item.filename,
                url: item.url || "",
                finalUrl: item.finalUrl || ""
              });
            }
          });
        }
        return;
      }
      if (delta.state && (delta.state.current === "complete" || delta.state.current === "interrupted")) {
        inspectCompleted(delta.id);
      }
    };

    chrome.tabs.onCreated.addListener(onTabCreated);
    chrome.tabs.onUpdated.addListener(onTabUpdated);
    chrome.downloads.onCreated.addListener(onCreated);
    chrome.downloads.onChanged.addListener(onChanged);
  });
}

async function fetchAmbryPdfAsBase64(ambryUrl, fallbackName) {
  try {
    const res = await fetch(ambryUrl, { credentials: "include" });
    if (!res.ok) {
      return { ok: false, error: `Could not fetch LinkedIn PDF from Ambry (HTTP ${res.status}).` };
    }
    const buf = await res.arrayBuffer();
    if (!buf || buf.byteLength < 100) {
      return { ok: false, error: "Downloaded LinkedIn PDF appears empty." };
    }
    return { ok: true, base64: arrayBufferToBase64(buf), filename: fallbackName || "Profile.pdf" };
  } catch (err) {
    return { ok: false, error: `Failed to fetch Ambry PDF: ${err.message}` };
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function pathToFileUrl(winOrPosixPath) {
  let p = String(winOrPosixPath || "").replace(/\\/g, "/");
  if (!p.startsWith("/")) p = "/" + p;
  return "file://" + encodeURI(p).replace(/#/g, "%23").replace(/\?/g, "%3F");
}

function getBasename(filePath) {
  return String(filePath || "").split(/[\\/]/).pop() || "Profile.pdf";
}

async function readLocalPdfAsBase64(filePath, downloadUrl = "", finalUrl = "") {
  const filename = getBasename(filePath);
  const errors = [];

  // Method A (preferred in Chrome MV3): re-fetch the downloaded HTTPS URL directly
  // from the service worker with LinkedIn cookies (bypasses MV3's block on fetch("file://")).
  const remoteCandidates = [finalUrl, downloadUrl].filter(
    (u) => typeof u === "string" && /^https?:\/\//i.test(u)
  );
  for (const remoteUrl of Array.from(new Set(remoteCandidates))) {
    try {
      const res = await fetch(remoteUrl, { credentials: "include" });
      if (res.ok) {
        const buf = await res.arrayBuffer();
        if (buf && buf.byteLength > 100) {
          return { ok: true, base64: arrayBufferToBase64(buf), filename, method: "remote_url" };
        }
      } else {
        errors.push(`HTTP ${res.status} on download URL`);
      }
    } catch (err) {
      errors.push(`remote fetch: ${err.message}`);
    }
  }

  // Method B: Ask the open extension dashboard page to read file:// via XMLHttpRequest
  // (Chrome MV3 blocks file:// fetch in service workers, but allows XHR in extension pages
  // when "Allow access to file URLs" is enabled).
  const allowed = await new Promise((resolve) => {
    if (chrome.extension && chrome.extension.isAllowedFileSchemeAccess) {
      chrome.extension.isAllowedFileSchemeAccess((ok) => resolve(Boolean(ok)));
    } else {
      resolve(false);
    }
  });
  if (!allowed) {
    return {
      ok: false,
      needsFileAccess: true,
      error: `Could not read ${filename} (${errors.join("; ") || "no remote URL"}). Enable 'Allow access to file URLs' in chrome://extensions → Details.`
    };
  }

  const fileUrl = pathToFileUrl(filePath);
  try {
    const pageRes = await new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: "READ_LOCAL_PDF_VIA_PAGE", fileUrl, filename }, (resp) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(resp || { ok: false, error: "No response from dashboard page." });
      });
    });
    if (pageRes && pageRes.ok && pageRes.base64) {
      return { ok: true, base64: pageRes.base64, filename, method: "page_xhr" };
    }
    if (pageRes && pageRes.error) errors.push(`file XHR: ${pageRes.error}`);
  } catch (err) {
    errors.push(`page XHR: ${err.message}`);
  }

  return {
    ok: false,
    error: `Failed to read ${filename} (${errors.join(" | ") || "unknown error"}). Reload the extension & Dashboard tab, then retry.`
  };
}

function savePdfToProfilesFolder(pdfBase64, pdfFilename) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve({ ok: false, reason: "timeout" });
      }
    }, 5000);
    try {
      chrome.runtime.sendMessage(
        { type: "SAVE_PDF_TO_PROFILES_DIR", pdfBase64, filename: pdfFilename },
        (resp) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          if (chrome.runtime.lastError) {
            resolve({ ok: false, reason: chrome.runtime.lastError.message });
            return;
          }
          resolve(resp || { ok: false, reason: "no_response" });
        }
      );
    } catch (err) {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve({ ok: false, reason: err.message });
      }
    }
  });
}

function downloadRenamedPdfFallback(url, pdfFilename) {
  return new Promise((resolve) => {
    if (!chrome.downloads || !chrome.downloads.download || !url) {
      resolve({ ok: false, reason: "no_download_api_or_url" });
      return;
    }
    chrome.downloads.download(
      {
        url,
        filename: `Profiles/${pdfFilename}`,
        saveAs: false,
        conflictAction: "uniquify"
      },
      (downloadId) => {
        if (chrome.runtime.lastError || !downloadId) {
          resolve({
            ok: false,
            reason: (chrome.runtime.lastError && chrome.runtime.lastError.message) || "download_failed"
          });
          return;
        }
        resolve({ ok: true, downloadId, location: `Downloads/Profiles/${pdfFilename}` });
      }
    );
  });
}

async function waitForMessagingOrComplete(tabId, timeoutMs = 20000, requireMessagingUrl = false) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab && tab.status === "complete") {
        if (!requireMessagingUrl || /^https:\/\/www\.linkedin\.com\/messaging\//i.test(tab.url || "")) {
          return tab;
        }
      }
    } catch {
      return null;
    }
    await delay(400);
  }
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    return null;
  }
}

async function checkTabAuthBlocker(tabId, kind) {
  try {
    const tab = await chrome.tabs.get(tabId);
    const url = (tab && tab.url) || "";
    if (kind === "gemini" && /accounts\.google\.com/i.test(url)) {
      return "Please sign in to Gemini in this tab, then retry.";
    }
    if (kind === "linkedin" && /\/(checkpoint|challenge|uas\/login|authwall)/i.test(url)) {
      return "LinkedIn asked for login or security verification. Please complete it manually in this tab.";
    }
  } catch {}
  return "";
}

async function prefillLinkedInTab(tabId, { profileUrl, name, message, resume, appsScriptUrl, pdfFilename }) {
  const ready = await ensureDmScript(tabId, "DM_PING", "linkedin_dm.js");
  if (!ready) {
    const blocker = await checkTabAuthBlocker(tabId, "linkedin");
    if (blocker) return { ok: false, blocked: true, error: blocker };
  }

  const payload = {
    type: "PREFILL_MESSAGE_AND_RESUME",
    profileUrl: profileUrl || "",
    appsScriptUrl: appsScriptUrl || "",
    profilePdf: pdfFilename || "",
    targetName: name || "",
    message: message || "",
    resumeBase64: resume ? resume.base64 : "",
    resumeFilename: resume ? resume.filename : ""
  };

  let res = null;
  let sendError = "";
  try {
    res = await chrome.tabs.sendMessage(tabId, payload);
  } catch (err) {
    sendError = err.message || String(err);
  }

  // Handle full-page navigation to /messaging/* (e.g. clicking <a href="/messaging/compose/..."> unloaded /in/* content script)
  if (!res || (!res.ok && res.shouldNavigateTo)) {
    if (res && res.shouldNavigateTo && /^https:\/\/www\.linkedin\.com\/messaging\//i.test(res.shouldNavigateTo)) {
      await chrome.tabs.update(tabId, { url: res.shouldNavigateTo, active: true });
      await waitForMessagingOrComplete(tabId, 20000, true);
      await delay(1500);
    } else {
      await delay(500);
      const isNavError = Boolean(
        sendError && /back\/forward|message (?:port|channel) closed|receiving end|context invalidated/i.test(sendError)
      );
      const waitMs = isNavError ? 15000 : 2500;
      const tabNow = await waitForMessagingOrComplete(tabId, waitMs, true);
      if (tabNow && /^https:\/\/www\.linkedin\.com\/messaging\//i.test(tabNow.url || "")) {
        await delay(1200);
      } else if (isNavError) {
        await delay(1200);
      } else {
        return res || { ok: false, error: sendError || "Could not pre-fill LinkedIn message." };
      }
    }

    const ready2 = await ensureDmScript(tabId, "DM_PING", "linkedin_dm.js");
    if (!ready2) {
      const blocker = await checkTabAuthBlocker(tabId, "linkedin");
      if (blocker) return { ok: false, blocked: true, error: blocker };
    }
    try {
      res = await chrome.tabs.sendMessage(tabId, {
        type: "PREFILL_OPEN_COMPOSER",
        profileUrl: profileUrl || "",
        appsScriptUrl: appsScriptUrl || "",
        profilePdf: pdfFilename || "",
        targetName: name || "",
        message: message || "",
        resumeBase64: resume ? resume.base64 : "",
        resumeFilename: resume ? resume.filename : ""
      });
    } catch (err2) {
      res = { ok: false, error: err2.message || sendError || "Could not pre-fill LinkedIn Messaging compose box." };
    }
  }

  if (res && res.ok) {
    if (appsScriptUrl) {
      const patch = {
        action: "updateDm",
        profileUrl,
        dmStatus: "Pre-filled"
      };
      // Guard: never wipe an existing Draft Message in Sheets with an empty string
      if (message) patch.draftMessage = message;
      if (pdfFilename) patch.profilePdf = pdfFilename;
      await postToAppsScript(appsScriptUrl, patch);
    }
    await setDmState({
      status: "ready_to_send",
      step: "Ready for 1-click Send",
      message: res.resumeAttached
        ? `Draft + ${resume ? resume.filename : "resume"} attached for ${name || "contact"}. Click Send in LinkedIn!`
        : resume
          ? res.resumeReason === "preview_not_detected"
            ? `Draft pre-filled for ${name || "contact"}. Resume preview was not detected — verify or attach ${resume.filename} via paperclip before clicking Send.`
            : `Draft pre-filled for ${name || "contact"} (attach ${resume.filename} via paperclip if missing), then click Send.`
          : `Draft pre-filled for ${name || "contact"}. Review & click Send in LinkedIn!`,
      profileUrl,
      name: name || "",
      ...(pdfFilename ? { profilePdf: pdfFilename } : {}),
      draftMessage: message || ""
    });
  }
  return res || { ok: false, error: sendError || "Could not pre-fill LinkedIn message." };
}

function resolveGeminiTargetUrl(dmSettings) {
  const explicitNotebookUrl = (dmSettings.notebookUrl || "").trim();
  if (explicitNotebookUrl) return explicitNotebookUrl;

  const hasNotebookKey = Object.prototype.hasOwnProperty.call(dmSettings, "notebookUrl");
  if (!hasNotebookKey) {
    // Upgrade path from v1.6.0 where gemUrl defaulted to /app and notebookUrl didn't exist yet
    const legacyUrl = (dmSettings.gemUrl || "").trim();
    if (/\/notebook\//i.test(legacyUrl)) return legacyUrl;
    return DEFAULT_DM_SETTINGS.notebookUrl;
  }

  const fallbackGemUrl = (dmSettings.gemUrl || "").trim();
  if (fallbackGemUrl && !/\/app\/?$/i.test(fallbackGemUrl)) return fallbackGemUrl;
  return "https://gemini.google.com/app";
}

async function prefillOnlyExclusive(msg) {
  if (pipelineBusy) {
    return {
      ok: false,
      busy: true,
      error: "Another pipeline or pre-fill is currently running. Please wait for it to finish."
    };
  }
  pipelineBusy = true;
  try {
    return await prefillOnlyOnLinkedIn(msg);
  } finally {
    pipelineBusy = false;
  }
}

async function prefillOnlyOnLinkedIn(msg) {
  const stored = await chrome.storage.local.get([SETTINGS_KEY, RESUME_KEY]);
  const resume = stored[RESUME_KEY] || null;
  const appsScriptUrl = msg.appsScriptUrl || (stored[SETTINGS_KEY] && stored[SETTINGS_KEY].appsScriptUrl) || "";
  const profileUrl = msg.profileUrl;
  if (!profileUrl) return { ok: false, error: "Missing profile URL." };

  await setDmState({
    status: "running",
    step: "Pre-filling LinkedIn DM",
    message: `Opening ${msg.name || "profile"} to pre-fill draft & attach resume…`,
    profileUrl,
    name: msg.name || ""
  });

  const tab = await chrome.tabs.create({ url: profileUrl, active: true });
  await waitForTabComplete(tab.id, 20000);
  await delay(1500);

  const res = await prefillLinkedInTab(tab.id, {
    profileUrl,
    name: msg.name || "",
    message: msg.message || "",
    resume,
    appsScriptUrl,
    pdfFilename: msg.profilePdf || ""
  });

  if (!res || !res.ok) {
    await setDmState({
      status: res && res.blocked ? "blocked" : "error",
      step: res && res.blocked ? "Paused (LinkedIn check)" : "Pre-fill failed",
      message: (res && res.error) || "Could not pre-fill LinkedIn message.",
      profileUrl,
      name: msg.name || ""
    });
  }
  return res ? { ...res, tabId: tab.id } : { ok: false, tabId: tab.id };
}

async function runPipelineExclusive(msg) {
  if (pipelineBusy) {
    return {
      ok: false,
      busy: true,
      error: "Another PDF → Gemini pipeline is currently running. Please wait for it to finish."
    };
  }
  pipelineBusy = true;
  try {
    return await runReferralPipeline(msg);
  } finally {
    pipelineBusy = false;
  }
}

async function runReferralPipeline(msg) {
  const { profileUrl, name } = msg;
  const draftOnly = Boolean(msg.draftOnly);
  const company = String(msg.company || "").trim();
  if (!profileUrl) return { ok: false, error: "Missing LinkedIn profile URL." };

  const stored = await chrome.storage.local.get([SETTINGS_KEY, DM_SETTINGS_KEY, RESUME_KEY]);
  const extSettings = stored[SETTINGS_KEY] || {};
  const appsScriptUrl = msg.appsScriptUrl || extSettings.appsScriptUrl || "";
  const dmSettings = { ...DEFAULT_DM_SETTINGS, ...(stored[DM_SETTINGS_KEY] || {}) };
  const resume = stored[RESUME_KEY] || null;
  const notebookName = (dmSettings.notebookName || DEFAULT_DM_SETTINGS.notebookName).trim();
  const notebookUrl = resolveGeminiTargetUrl(stored[DM_SETTINGS_KEY] || {});
  const modelName = (dmSettings.modelName || DEFAULT_DM_SETTINGS.modelName).trim();
  const thinkingLevel = (dmSettings.thinkingLevel || DEFAULT_DM_SETTINGS.thinkingLevel).trim();
  const gemName = (dmSettings.gemName || DEFAULT_DM_SETTINGS.gemName).trim();
  const promptText = typeof dmSettings.geminiPrompt === "string" ? dmSettings.geminiPrompt.trim() : "";

  const expectedPdfFilename = buildProfilePdfFilename(name, company);

  const maxProfilesPerChat = Math.max(1, Math.min(20, Number(dmSettings.maxProfilesPerChat || 6)));
  const autoDeleteChatAtLimit = dmSettings.autoDeleteChatAtLimit !== false;
  const useWorkerWindow = Boolean(msg.useWorkerWindow);

  // Compute numbered company chat slot (e.g. "Flipkart #1", rotating & auto-deleting after Nth profile)
  const companyKey = normalizeCompanyChatKey(company);
  let chatSlot = null;
  let chatTitleOverride = "";
  let forceNewChat = false;
  let isFinalInChat = false;
  if (companyKey) {
    chatSlot = await getNextCompanyChatSlot(companyKey, company, maxProfilesPerChat);
    chatTitleOverride = chatSlot.title;
    forceNewChat = chatSlot.count === 0;
    isFinalInChat = chatSlot.count + 1 >= maxProfilesPerChat;
  }

  // Step 1: Open LinkedIn profile & download PDF
  await setDmState({
    status: "running",
    step: "1/4 Downloading Profile PDF",
    message: `Opening ${name || "profile"} on LinkedIn → More → Save to PDF (${expectedPdfFilename})…`,
    profileUrl,
    name: name || ""
  });

  const profileTab = await createPipelineTab(profileUrl, { useWorkerWindow });
  await waitForTabComplete(profileTab.id, 22000);
  await delay(1600);
  const profileReady = await ensureDmScript(profileTab.id, "DM_PING", "linkedin_dm.js");
  if (!profileReady) {
    const blocker = await checkTabAuthBlocker(profileTab.id, "linkedin");
    if (blocker) {
      await setDmState({
        status: "blocked",
        step: "Paused (LinkedIn check)",
        message: blocker,
        profileUrl,
        name: name || ""
      });
      return { ok: false, blocked: true, error: blocker };
    }
  }

  let profileSnapshot = null;
  if (profileReady) {
    try {
      const snap = await chrome.tabs.sendMessage(profileTab.id, {
        type: "GET_PROFILE_SNAPSHOT",
        includeExperience: true,
        autoScroll: false
      });
      if (snap && snap.ok) profileSnapshot = snap;
    } catch {}
  }

  pendingPdfRename = {
    filename: expectedPdfFilename,
    startedAt: Date.now(),
    expiresAt: Date.now() + 45000
  };

  const dlPromise = waitForPdfDownloadOrAmbry(Date.now(), 35000);
  let saveRes = null;
  try {
    saveRes = await chrome.tabs.sendMessage(profileTab.id, { type: "SAVE_PROFILE_PDF" });
  } catch (err) {
    saveRes = { ok: false, error: err.message };
  }

  if (!saveRes || !saveRes.ok) {
    pendingPdfRename = null;
    await setDmState({
      status: saveRes && saveRes.blocked ? "blocked" : "error",
      step: saveRes && saveRes.blocked ? "Paused (LinkedIn check)" : "PDF save failed",
      message: (saveRes && saveRes.error) || "Could not trigger Save to PDF on LinkedIn.",
      profileUrl,
      name: name || ""
    });
    return saveRes || { ok: false, error: "Save to PDF failed." };
  }

  const dlRes = await dlPromise;
  pendingPdfRename = null;

  if (!dlRes.ok) {
    await setDmState({
      status: "error",
      step: "PDF download timed out",
      message: dlRes.error,
      profileUrl,
      name: name || ""
    });
    return dlRes;
  }

  let savedPdfFilename = expectedPdfFilename;
  const rawDownloadBasename = getBasename(dlRes.filename);

  // Step 2: Read PDF bytes & save into unified Profiles folder
  await setDmState({
    status: "running",
    step: "2/4 Saving & Reading Profile PDF",
    message:
      dlRes.mode === "ambry"
        ? `Fetching "${savedPdfFilename}" directly from LinkedIn…`
        : `Reading "${rawDownloadBasename}"…`,
    profileUrl,
    name: name || "",
    profilePdf: savedPdfFilename
  });

  const pdfData =
    dlRes.mode === "ambry"
      ? await fetchAmbryPdfAsBase64(dlRes.ambryUrl, savedPdfFilename)
      : await readLocalPdfAsBase64(dlRes.filename, dlRes.url || "", dlRes.finalUrl || "");

  // Close the stray inline Ambry PDF tab once we have captured it (keep profileTab open!)
  if (dlRes.mode === "ambry" && dlRes.tabId && dlRes.tabId !== profileTab.id) {
    try {
      await chrome.tabs.remove(dlRes.tabId);
    } catch {}
  }

  const profileTabReplacedByAmbry = dlRes.mode === "ambry" && dlRes.tabId === profileTab.id;

  // Phase 2: if profileTab is still intact and we didn't get experience entries yet, scroll & capture them
  if (
    !profileTabReplacedByAmbry &&
    profileReady &&
    (!profileSnapshot || !Array.isArray(profileSnapshot.experienceEntries) || profileSnapshot.experienceEntries.length === 0)
  ) {
    try {
      const snap2 = await chrome.tabs.sendMessage(profileTab.id, {
        type: "GET_PROFILE_SNAPSHOT",
        includeExperience: true,
        autoScroll: true
      });
      if (snap2 && snap2.ok) {
        profileSnapshot = {
          ...(profileSnapshot || {}),
          ...snap2,
          name: (profileSnapshot && profileSnapshot.name) || snap2.name || "",
          headline: (profileSnapshot && profileSnapshot.headline) || snap2.headline || "",
          location: (profileSnapshot && profileSnapshot.location) || snap2.location || ""
        };
      }
    } catch {}
  }
  const backfillPatch = buildProfileBackfillPatch(profileSnapshot, company);

  if (!pdfData.ok) {
    if (appsScriptUrl) {
      await postToAppsScript(appsScriptUrl, {
        action: "updateDm",
        profileUrl,
        profilePdf: savedPdfFilename,
        ...backfillPatch
      });
    }
    await setDmState({
      status: "error",
      step: pdfData.needsFileAccess ? "Needs Chrome file permission" : "Could not read Profile PDF",
      message: pdfData.error,
      profileUrl,
      name: name || "",
      profilePdf: savedPdfFilename
    });
    return pdfData;
  }

  // Save directly to the unified extension Profiles folder if user connected it via Setup;
  // otherwise keep/save a renamed copy under Downloads/Profiles/<Name - Company>.pdf.
  const dirSaveRes = await savePdfToProfilesFolder(pdfData.base64, savedPdfFilename);
  let savedLocationNote = "";
  if (dirSaveRes && dirSaveRes.ok) {
    savedPdfFilename = dirSaveRes.savedName || expectedPdfFilename;
    savedLocationNote = `Saved to ${dirSaveRes.folderName || "Profiles"}/${savedPdfFilename}`;
    // Remove temp duplicate in Downloads when direct folder save succeeded so there's a single unified copy
    if (dlRes.mode === "download" && dlRes.id && chrome.downloads) {
      try {
        if (chrome.downloads.removeFile) await chrome.downloads.removeFile(dlRes.id);
        if (chrome.downloads.erase) await chrome.downloads.erase({ id: dlRes.id });
      } catch {}
    }
  } else if (dlRes.mode === "ambry") {
    const dlSave = await downloadRenamedPdfFallback(dlRes.ambryUrl, savedPdfFilename);
    savedLocationNote = dlSave.ok ? `Saved to ${dlSave.location}` : "";
  } else if (/[\\/]Profiles[\\/]/i.test(dlRes.filename || "")) {
    // Capture Chrome's actual filename (including any "(1)" uniquify suffix)
    savedPdfFilename = rawDownloadBasename || expectedPdfFilename;
    savedLocationNote = `Saved to Downloads/Profiles/${savedPdfFilename}`;
  } else {
    const fallbackUrl =
      dlRes.finalUrl ||
      dlRes.url ||
      (pdfData.base64 ? `data:application/pdf;base64,${pdfData.base64}` : "");
    const dlSave = await downloadRenamedPdfFallback(fallbackUrl, expectedPdfFilename);
    if (dlSave.ok) {
      savedLocationNote = `Saved to ${dlSave.location}`;
    } else {
      savedPdfFilename = rawDownloadBasename || expectedPdfFilename;
      savedLocationNote = `Saved to Downloads/${savedPdfFilename}`;
    }
  }

  // Step 3: Open Gemini Notebook ("Referrals !"), open/create numbered company chat, pick Neon High, upload PDF
  const chatLabel = chatTitleOverride
    ? `${chatTitleOverride} (${chatSlot.count + 1}/${maxProfilesPerChat})`
    : company || "New chat";
  await setDmState({
    status: "running",
    step: "3/4 Generating message in Gemini",
    message: `Opening "${notebookName}" → "${chatLabel}" (${modelName} ${thinkingLevel})…${savedLocationNote ? ` [${savedLocationNote}]` : ""}`,
    profileUrl,
    name: name || "",
    profilePdf: savedPdfFilename
  });

  const geminiTab = await createPipelineTab(notebookUrl, { useWorkerWindow });
  await waitForTabComplete(geminiTab.id, 25000);
  await delay(2200);
  const geminiReady = await ensureDmScript(geminiTab.id, "GEMINI_PING", "gemini_content.js");
  if (!geminiReady) {
    const blocker = await checkTabAuthBlocker(geminiTab.id, "gemini");
    if (blocker) {
      await setDmState({
        status: "blocked",
        step: "Gemini sign-in needed",
        message: blocker,
        profileUrl,
        name: name || "",
        profilePdf: savedPdfFilename
      });
      return { ok: false, blocked: true, error: blocker };
    }
  }

  let gemRes = null;
  try {
    gemRes = await chrome.tabs.sendMessage(geminiTab.id, {
      type: "GEMINI_GENERATE_FROM_PDF",
      pdfBase64: pdfData.base64,
      pdfFilename: savedPdfFilename,
      company,
      chatTitleOverride,
      forceNewChat,
      targetName: name || "",
      notebookName,
      notebookUrl,
      modelName,
      thinkingLevel,
      gemName,
      promptText
    });
  } catch (err) {
    gemRes = { ok: false, error: err.message };
  }

  if (!gemRes || !gemRes.ok || !gemRes.text) {
    await setDmState({
      status: gemRes && gemRes.blocked ? "blocked" : "error",
      step: gemRes && gemRes.blocked ? "Gemini sign-in needed" : "Gemini step paused",
      message: (gemRes && gemRes.error) || "Could not generate message in Gemini. Check the Gemini tab.",
      profileUrl,
      name: name || "",
      profilePdf: savedPdfFilename
    });
    return gemRes || { ok: false, error: "Gemini generation failed." };
  }

  const draftMessage = gemRes.text.trim();
  const validation = gemRes.validation || { ok: true, warnings: [], blockingIssues: [] };

  // Save draft to Google Sheet FIRST so nothing is ever lost (even before rotating/deleting the chat!)
  if (appsScriptUrl) {
    await postToAppsScript(appsScriptUrl, {
      action: "updateDm",
      profileUrl,
      dmStatus: "Draft Ready",
      draftMessage,
      profilePdf: savedPdfFilename,
      ...backfillPatch
    });
  }

  // Rotate numbered chat counter; if this was the Nth (e.g. 6th) profile, auto-delete the chat after saving!
  let deleteNote = "";
  if (companyKey && chatSlot) {
    if (isFinalInChat && autoDeleteChatAtLimit) {
      let delRes = { deleted: false, reason: "skipped" };
      try {
        delRes = await chrome.tabs.sendMessage(geminiTab.id, {
          type: "GEMINI_DELETE_CURRENT_CHAT",
          expectedTitle: chatTitleOverride
        });
      } catch (err) {
        delRes = { deleted: false, reason: err.message };
      }
      if (delRes && delRes.deleted) {
        deleteNote = `Auto-deleted "${chatTitleOverride}" after ${maxProfilesPerChat}/${maxProfilesPerChat} profiles.`;
      } else {
        deleteNote = `Draft saved, but could not auto-delete "${chatTitleOverride}" (${(delRes && delRes.reason) || "unknown"}).`;
      }
    }
    await advanceCompanyChatSlot(companyKey, chatSlot, maxProfilesPerChat);
  }

  // Safety gate: stop BEFORE LinkedIn pre-fill if draft has unfilled placeholders or wrong greeting name
  if (validation && Array.isArray(validation.blockingIssues) && validation.blockingIssues.length > 0) {
    const issueMsg = validation.blockingIssues.join(" ");
    try {
      if (draftOnly && profileTab && profileTab.id) await chrome.tabs.remove(profileTab.id);
    } catch {}
    await setDmState({
      status: "error",
      step: "Draft saved (safety check paused pre-fill)",
      message: `Review draft for ${name || "contact"} before sending: ${issueMsg}${deleteNote ? " • " + deleteNote : ""}`,
      profileUrl,
      name: name || "",
      profilePdf: savedPdfFilename,
      draftMessage
    });
    return {
      ok: false,
      needsReview: true,
      validation,
      draftMessage,
      profilePdf: savedPdfFilename,
      savedLocation: savedLocationNote,
      deleteNote,
      error: `Safety check paused pre-fill: ${issueMsg}`
    };
  }

  const warnSuffix =
    validation && Array.isArray(validation.warnings) && validation.warnings.length > 0
      ? ` ⚠️ ${validation.warnings.join(" ")}`
      : "";

  // Optional Auto-Prepare Draft mode: stop before LinkedIn DM compose so user clicks when ready
  if (draftOnly) {
    try {
      if (profileTab && profileTab.id) await chrome.tabs.remove(profileTab.id);
    } catch {}
    await setDmState({
      status: "draft_ready",
      step: "Draft ready (review & pre-fill)",
      message: `Saved PDF & generated draft for ${name || "contact"} (${chatLabel}).${deleteNote ? " " + deleteNote : ""}${warnSuffix}`,
      profileUrl,
      name: name || "",
      profilePdf: savedPdfFilename,
      draftMessage
    });
    return {
      ok: true,
      draftOnly: true,
      draftMessage,
      profilePdf: savedPdfFilename,
      savedLocation: savedLocationNote,
      deleteNote,
      validation,
      gemNote: gemRes.gemNote || "",
      renameNote: gemRes.renameNote || ""
    };
  }

  // Step 4: Return to LinkedIn profile, open Message box (overlay or /messaging/*), pre-fill draft + attach Resume PDF
  await setDmState({
    status: "running",
    step: "4/4 Pre-filling LinkedIn DM",
    message: `Opening chat with ${name || "contact"} and attaching resume…`,
    profileUrl,
    name: name || "",
    profilePdf: savedPdfFilename,
    draftMessage
  });

  if (profileTabReplacedByAmbry) {
    await chrome.tabs.update(profileTab.id, { url: profileUrl, active: true });
    await waitForTabComplete(profileTab.id, 22000);
    await delay(1400);
  } else {
    await chrome.tabs.update(profileTab.id, { active: true });
    await delay(900);
  }

  const prefillRes = await prefillLinkedInTab(profileTab.id, {
    profileUrl,
    name: name || "",
    message: draftMessage,
    resume,
    appsScriptUrl,
    pdfFilename: savedPdfFilename
  });

  if (!prefillRes || !prefillRes.ok) {
    await setDmState({
      status: "error",
      step: "Draft saved (pre-fill paused)",
      message: `Draft saved to Sheet! ${(prefillRes && prefillRes.error) || "Could not open LinkedIn chat automatically."}${deleteNote ? " • " + deleteNote : ""}`,
      profileUrl,
      name: name || "",
      profilePdf: savedPdfFilename,
      draftMessage
    });
  }

  return {
    ok: true,
    draftMessage,
    profilePdf: savedPdfFilename,
    savedLocation: savedLocationNote,
    deleteNote,
    validation,
    prefill: prefillRes,
    prefillTabId: profileTab && profileTab.id ? profileTab.id : null,
    gemNote: gemRes.gemNote || "",
    renameNote: gemRes.renameNote || ""
  };
}

// ---------- Worker Window, Numbered Company Chats, Auto-Mark-Sent & Self-Check ----------

function buildProfileBackfillPatch(snapshot, fallbackCompany = "") {
  if (!snapshot || !snapshot.ok) return {};
  const patch = {};
  const rawName = String(snapshot.name || "").trim();
  const rawHeadline = String(snapshot.headline || "").trim();
  const rawLocation = String(snapshot.location || "").trim();
  const entries = Array.isArray(snapshot.experienceEntries) ? snapshot.experienceEntries : [];

  if (rawName) patch.name = globalThis.LRC.cleanPersonName(rawName);
  if (rawLocation) patch.location = globalThis.LRC.cleanLocation(rawLocation);

  const currentExp = entries.find((e) => e && e.isCurrent && e.company);
  let detectedCompany = currentExp ? String(currentExp.company).trim() : "";
  if (!detectedCompany && rawHeadline) {
    const hlSplit = globalThis.LRC.splitDesignation(rawHeadline, "", "");
    const m = String(hlSplit.current || "").match(/^(.+?)\s+(?:at|@)\s+([^|]+)$/i);
    if (m && m[2]) detectedCompany = m[2].trim();
  }
  const effectiveCompany = detectedCompany || fallbackCompany || "";
  if (detectedCompany) patch.company = detectedCompany;

  if (rawHeadline) {
    const split = globalThis.LRC.splitDesignation(rawHeadline, "", effectiveCompany);
    if (split.current) patch.current = split.current;
    if (split.ex) patch.ex = split.ex;
  }

  const pastEntries = entries.filter((e) => e && !e.isCurrent);
  const expFormatted = globalThis.LRC.formatExperienceList(pastEntries, effectiveCompany);
  if (expFormatted) patch.ex = expFormatted;

  return patch;
}

function normalizeCompanyChatKey(company) {
  return String(company || "")
    .toLowerCase()
    .replace(/\b(?:internet|india|pvt\.?\s*ltd\.?|private\s+limited|limited|ltd\.?)\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

async function getNextCompanyChatSlot(companyKey, rawCompany, maxProfilesPerChat) {
  const data = await chrome.storage.local.get([CHAT_STATE_KEY]);
  const map = data[CHAT_STATE_KEY] && typeof data[CHAT_STATE_KEY] === "object" ? data[CHAT_STATE_KEY] : {};
  const existing = map[companyKey] || { chatNumber: 1, count: 0, label: String(rawCompany || "").trim() };
  let chatNumber = Math.max(1, Number(existing.chatNumber || 1));
  let count = Math.max(0, Number(existing.count || 0));
  if (count >= maxProfilesPerChat) {
    chatNumber += 1;
    count = 0;
  }
  const cleanLabel = String(rawCompany || existing.label || "Company").trim();
  return {
    chatNumber,
    count,
    label: cleanLabel,
    title: `${cleanLabel} #${chatNumber}`
  };
}

async function advanceCompanyChatSlot(companyKey, slot, maxProfilesPerChat) {
  const data = await chrome.storage.local.get([CHAT_STATE_KEY]);
  const map = data[CHAT_STATE_KEY] && typeof data[CHAT_STATE_KEY] === "object" ? data[CHAT_STATE_KEY] : {};
  const nextCount = slot.count + 1;
  if (nextCount >= maxProfilesPerChat) {
    map[companyKey] = {
      chatNumber: slot.chatNumber + 1,
      count: 0,
      label: slot.label,
      updatedAt: new Date().toISOString()
    };
  } else {
    map[companyKey] = {
      chatNumber: slot.chatNumber,
      count: nextCount,
      label: slot.label,
      updatedAt: new Date().toISOString()
    };
  }
  await chrome.storage.local.set({ [CHAT_STATE_KEY]: map });
  return map[companyKey];
}

async function createPipelineTab(url, { useWorkerWindow = false } = {}) {
  if (!useWorkerWindow || !chrome.windows || !chrome.windows.create) {
    return chrome.tabs.create({ url, active: true });
  }
  const stored = await chrome.storage.local.get([WORKER_WINDOW_KEY]);
  const savedId = stored[WORKER_WINDOW_KEY];
  if (savedId) {
    try {
      await chrome.windows.get(savedId);
      return await chrome.tabs.create({ windowId: savedId, url, active: true });
    } catch {
      // Window was closed — fall through and create a fresh unfocused Worker Window
    }
  }
  try {
    const win = await chrome.windows.create({
      url,
      focused: false,
      type: "normal",
      width: 1280,
      height: 860
    });
    if (win && win.id) {
      await chrome.storage.local.set({ [WORKER_WINDOW_KEY]: win.id });
    }
    const tab = win && Array.isArray(win.tabs) && win.tabs[0] ? win.tabs[0] : null;
    if (tab && tab.id) return tab;
  } catch {}
  return chrome.tabs.create({ url, active: true });
}

async function handleAutoMarkSent(msg) {
  const stored = await chrome.storage.local.get([SETTINGS_KEY]);
  const appsScriptUrl = msg.appsScriptUrl || (stored[SETTINGS_KEY] && stored[SETTINGS_KEY].appsScriptUrl) || "";
  if (!appsScriptUrl || !msg.profileUrl) {
    return { ok: false, error: "Missing Apps Script URL or profile URL." };
  }
  const patch = {
    action: "updateDm",
    profileUrl: msg.profileUrl,
    dmStatus: "Sent",
    dmSentAt: msg.dmSentAt || new Date().toISOString()
  };
  if (msg.draftMessage) patch.draftMessage = msg.draftMessage;
  if (msg.profilePdf) patch.profilePdf = msg.profilePdf;

  const res = await postToAppsScript(appsScriptUrl, patch);
  if (res && res.ok) {
    await setDmState({
      status: "ready_to_send",
      step: "Auto-marked Sent ✓",
      message: `Sent DM to ${msg.name || "contact"} and updated Google Sheet automatically!`,
      profileUrl: msg.profileUrl,
      name: msg.name || ""
    });
    // Refresh idle badge count softly
    checkAcceptedConnectionsNow({ trigger: "manual_silent" }).catch(() => {});
  }
  return res;
}

async function runGeminiSkillSelfCheck() {
  const stored = await chrome.storage.local.get([DM_SETTINGS_KEY]);
  const dmSettings = { ...DEFAULT_DM_SETTINGS, ...(stored[DM_SETTINGS_KEY] || {}) };
  const notebookName = (dmSettings.notebookName || DEFAULT_DM_SETTINGS.notebookName).trim();
  const notebookUrl = resolveGeminiTargetUrl(stored[DM_SETTINGS_KEY] || {});
  const modelName = (dmSettings.modelName || DEFAULT_DM_SETTINGS.modelName).trim();
  const thinkingLevel = (dmSettings.thinkingLevel || DEFAULT_DM_SETTINGS.thinkingLevel).trim();
  const gemName = (dmSettings.gemName || DEFAULT_DM_SETTINGS.gemName).trim();

  await setDmState({
    status: "running",
    step: "Gemini Skill Self-Check",
    message: `Verifying "${notebookName}" → ${modelName} ${thinkingLevel} → @${gemName} chip (no prompt sent)…`
  });

  const tab = await createPipelineTab(notebookUrl, { useWorkerWindow: Boolean(dmSettings.useWorkerWindow) });
  await waitForTabComplete(tab.id, 25000);
  await delay(2200);
  await ensureDmScript(tab.id, "GEMINI_PING", "gemini_content.js");

  let checkRes = null;
  try {
    checkRes = await chrome.tabs.sendMessage(tab.id, {
      type: "GEMINI_SELF_CHECK",
      notebookName,
      notebookUrl,
      modelName,
      thinkingLevel,
      gemName
    });
  } catch (err) {
    checkRes = { ok: false, error: err.message };
  }

  if (checkRes && checkRes.ok) {
    await setDmState({
      status: "ready_to_send",
      step: "Gemini Self-Check Passed ✓",
      message: checkRes.message || `Verified ${notebookName} (${modelName} ${thinkingLevel}) & @${gemName}!`
    });
  } else {
    await setDmState({
      status: checkRes && checkRes.blocked ? "blocked" : "error",
      step: "Gemini Self-Check Failed",
      message: (checkRes && checkRes.error) || "Could not verify Gemini setup."
    });
  }
  return checkRes;
}

// ---------- Live Accepted-Connection Watcher & Auto-Prepare ----------

function normalizeWatcherKey(url) {
  const raw = String(url || "").trim();
  const slugMatch = raw.match(/linkedin\.com\/(?:comm\/)?in\/([a-zA-Z0-9_%-]+)/i);
  if (slugMatch) {
    try {
      return `in:${decodeURIComponent(slugMatch[1]).toLowerCase().replace(/\/+$/, "")}`;
    } catch {
      return `in:${slugMatch[1].toLowerCase().replace(/\/+$/, "")}`;
    }
  }
  return raw.toLowerCase().split(/[?#]/)[0].replace(/\/+$/, "");
}

function openOrFocusDashboard() {
  const dashUrl = chrome.runtime.getURL("dashboard.html");
  chrome.tabs.query({ url: dashUrl }, (tabs) => {
    if (tabs && tabs.length > 0 && tabs[0].id) {
      chrome.tabs.update(tabs[0].id, { active: true });
      if (tabs[0].windowId) {
        chrome.windows.update(tabs[0].windowId, { focused: true }).catch(() => {});
      }
    } else {
      chrome.tabs.create({ url: dashUrl, active: true });
    }
  });
}

async function refreshIdleBadgeFromWatcher() {
  const data = await chrome.storage.local.get([RUN_STATE_KEY, DM_SETTINGS_KEY, WATCHER_STATE_KEY]);
  const runStatus = (data[RUN_STATE_KEY] && data[RUN_STATE_KEY].status) || "idle";
  if (runStatus === "running" || runStatus === "blocked" || runStatus === "paused") {
    return;
  }
  const dmSettings = { ...DEFAULT_DM_SETTINGS, ...(data[DM_SETTINGS_KEY] || {}) };
  const watcherState = data[WATCHER_STATE_KEY] || {};
  const dueCount = Number(watcherState.dueCount || 0);
  if (dmSettings.watcherEnabled && dueCount > 0) {
    chrome.action.setBadgeText({ text: dueCount > 99 ? "99+" : String(dueCount) });
    chrome.action.setBadgeBackgroundColor({ color: "#16a34a" });
  } else {
    chrome.action.setBadgeText({ text: "" });
  }
}

async function saveNotificationMeta(notifId, meta) {
  const data = await chrome.storage.local.get([NOTIF_MAP_KEY]);
  const map = data[NOTIF_MAP_KEY] && typeof data[NOTIF_MAP_KEY] === "object" ? data[NOTIF_MAP_KEY] : {};
  map[notifId] = { ...meta, createdAt: Date.now() };
  const keys = Object.keys(map);
  if (keys.length > MAX_NOTIF_MAP) {
    keys
      .sort((a, b) => (map[a].createdAt || 0) - (map[b].createdAt || 0))
      .slice(0, keys.length - MAX_NOTIF_MAP)
      .forEach((k) => delete map[k]);
  }
  await chrome.storage.local.set({ [NOTIF_MAP_KEY]: map });
}

async function showDesktopNotification({ kind, title, message, buttons = [], item = null, tabId = null }) {
  if (!chrome.notifications || !chrome.notifications.create) return null;
  const notifId = `lrc_${kind || "info"}_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const opts = {
    type: "basic",
    iconUrl: chrome.runtime.getURL("icons/icon128.png"),
    title: String(title || "LinkedIn Referral Connector"),
    message: String(message || ""),
    priority: 2
  };
  if (Array.isArray(buttons) && buttons.length > 0) {
    opts.buttons = buttons.slice(0, 2).map((b) => ({ title: String(b.title || b) }));
  }
  const createdId = await new Promise((resolve) => {
    try {
      chrome.notifications.create(notifId, opts, (id) => {
        if (chrome.runtime.lastError) resolve(null);
        else resolve(id || notifId);
      });
    } catch {
      resolve(null);
    }
  });
  if (createdId) {
    await saveNotificationMeta(createdId, { kind, item, tabId });
  }
  return createdId;
}

async function loadAutoQueue() {
  const data = await chrome.storage.local.get([AUTO_QUEUE_KEY]);
  return Array.isArray(data[AUTO_QUEUE_KEY]) ? data[AUTO_QUEUE_KEY] : [];
}

async function saveAutoQueue(queue) {
  await chrome.storage.local.set({ [AUTO_QUEUE_KEY]: queue.slice(0, 50) });
}

async function enqueueAutoPrepare(items, mode, { isBatch = false } = {}) {
  const queue = await loadAutoQueue();
  const existingKeys = new Set(queue.map((q) => q.key));
  let added = 0;
  for (const item of items) {
    const key = normalizeWatcherKey(item.profileUrl);
    if (!key || existingKeys.has(key)) continue;
    existingKeys.add(key);
    queue.push({ item, mode, key, isBatch, enqueuedAt: Date.now() });
    added++;
  }
  if (added > 0) {
    await saveAutoQueue(queue);
    drainAutoPrepareQueue();
  }
  return { ok: true, added, queueLength: queue.length };
}

async function enqueueBatchPrepare(items, draftOnly) {
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, error: "No contacts selected for batch prepare." };
  }
  const mode = draftOnly ? "auto_draft" : "auto_prefill";
  return enqueueAutoPrepare(items, mode, { isBatch: true });
}

async function drainAutoPrepareQueue() {
  if (autoQueueRunning) return;
  autoQueueRunning = true;
  let batchDone = 0;
  let batchTotal = 0;
  let hadBatch = false;
  try {
    while (true) {
      const queue = await loadAutoQueue();
      if (queue.length === 0) break;

      if (pipelineBusy) {
        await delay(5000);
        continue;
      }

      const next = queue[0];
      if (!next) break;
      const { item, mode, isBatch } = next;
      if (isBatch) {
        hadBatch = true;
        if (batchTotal === 0) batchTotal = queue.filter((q) => q.isBatch).length;
      }

      const storedSettings = await chrome.storage.local.get([DM_SETTINGS_KEY]);
      const dmSettings = { ...DEFAULT_DM_SETTINGS, ...(storedSettings[DM_SETTINGS_KEY] || {}) };
      const useWorkerWindow = dmSettings.useWorkerWindow !== false;
      const draftOnly = mode === "auto_draft";
      const label = [item.name || "Contact", item.company || ""].filter(Boolean).join(" — ");

      await showDesktopNotification({
        kind: "auto_start",
        title: isBatch
          ? `Batch (${batchDone + 1}/${Math.max(batchTotal, batchDone + 1)}): ${label}`
          : draftOnly
            ? `Auto-Drafting: ${label}`
            : `Auto-Preparing DM: ${label}`,
        message: draftOnly
          ? "Downloading Profile PDF & drafting via Gemini (will stop before LinkedIn DM)…"
          : "Saving PDF → Gemini → pre-filling LinkedIn DM + resume for 1-click Send…",
        item
      });

      const res = await runPipelineExclusive({
        profileUrl: item.profileUrl,
        name: item.name || "",
        company: item.company || "",
        draftOnly,
        useWorkerWindow
      });

      // Re-read & pop the finished item from persistent storage (safe across MV3 SW restarts!)
      const currentQueue = await loadAutoQueue();
      const idx = currentQueue.findIndex((q) => q.key === next.key);
      if (idx !== -1) {
        currentQueue.splice(idx, 1);
      }
      await saveAutoQueue(currentQueue);

      if (res && res.ok) {
        batchDone++;
        const delSuffix = res.deleteNote ? ` ${res.deleteNote}` : "";
        if (draftOnly) {
          await showDesktopNotification({
            kind: "auto_draft_ready",
            title: `Draft Ready: ${label}`,
            message: `Saved to Google Sheet! Click to pre-fill LinkedIn DM + resume.${delSuffix}`,
            buttons: [{ title: "Pre-fill DM + Resume" }, { title: "Open Queue" }],
            item: { ...item, draftMessage: res.draftMessage || "", profilePdf: res.profilePdf || "" }
          });
        } else {
          await showDesktopNotification({
            kind: "ready_to_send",
            title: `Ready to Send: ${label}`,
            message: `Draft + resume pre-filled in LinkedIn. Review and click Send once!${delSuffix}`,
            buttons: [{ title: "Open LinkedIn Tab" }, { title: "Open Queue" }],
            item: { ...item, draftMessage: res.draftMessage || "", profilePdf: res.profilePdf || "" },
            tabId: res.prefillTabId || null
          });
        }
      } else {
        await showDesktopNotification({
          kind: "auto_error",
          title: res && res.needsReview ? `Review Draft: ${label}` : `Auto-Prepare Paused: ${label}`,
          message: String((res && res.error) || "Check Queue for details.").slice(0, 180),
          buttons: [{ title: "Open Queue" }],
          item
        });
        if (res && res.blocked) {
          // Stop and clear remaining queued contacts if LinkedIn/Gemini needs manual sign-in/verification
          await saveAutoQueue([]);
          break;
        }
      }

      if (currentQueue.length > 0) {
        const cooldownMs = isBatch ? 8000 + Math.floor(Math.random() * 7000) : 2500;
        await delay(cooldownMs);
      }
    }

    if (hadBatch && batchDone > 0) {
      await showDesktopNotification({
        kind: "summary",
        title: `Batch complete: ${batchDone} contact(s) prepared!`,
        message: "Review your pre-filled tabs and click Send once on each.",
        buttons: [{ title: "Open Queue" }]
      });
    }
  } finally {
    autoQueueRunning = false;
  }
}

async function checkAcceptedConnectionsNow({ trigger = "alarm" } = {}) {
  if (watcherCheckInFlight) {
    return { ok: false, skipped: true, error: "Check already in progress." };
  }
  watcherCheckInFlight = true;
  try {
    const stored = await chrome.storage.local.get([
      SETTINGS_KEY,
      DM_SETTINGS_KEY,
      WATCHER_STATE_KEY,
      WATCHER_SEEN_KEY
    ]);
    const extSettings = stored[SETTINGS_KEY] || {};
    const dmSettings = { ...DEFAULT_DM_SETTINGS, ...(stored[DM_SETTINGS_KEY] || {}) };
    const prevState = stored[WATCHER_STATE_KEY] || {};
    const prevSeen = Array.isArray(stored[WATCHER_SEEN_KEY]) ? stored[WATCHER_SEEN_KEY] : [];

    if (!dmSettings.watcherEnabled && trigger === "alarm") {
      await refreshIdleBadgeFromWatcher();
      return { ok: true, skipped: true, reason: "watcher_disabled" };
    }

    if (!extSettings.appsScriptUrl) {
      const nextState = {
        ...prevState,
        lastCheckedAt: new Date().toISOString(),
        lastOk: false,
        lastError: "Apps Script URL not configured."
      };
      await chrome.storage.local.set({ [WATCHER_STATE_KEY]: nextState });
      return { ok: false, error: nextState.lastError };
    }

    const delayHours = Math.max(0, Number(dmSettings.delayHours ?? 3));
    const res = await postToAppsScript(extSettings.appsScriptUrl, {
      action: "listDue",
      delayHours
    });

    if (!res || !res.ok) {
      const nextState = {
        ...prevState,
        lastCheckedAt: new Date().toISOString(),
        lastOk: false,
        lastError: (res && res.error) || "Could not fetch queue from Apps Script."
      };
      await chrome.storage.local.set({ [WATCHER_STATE_KEY]: nextState });
      return { ok: false, error: nextState.lastError };
    }

    const due = res.data && Array.isArray(res.data.due) ? res.data.due : [];
    const seenSet = new Set(prevSeen);
    const mode = ["notify", "auto_draft", "auto_prefill"].includes(dmSettings.autoPrepareMode)
      ? dmSettings.autoPrepareMode
      : "notify";

    // First-run baseline seed: remember existing due contacts so we never spam 17 alerts/tabs at once
    if (!prevState.seeded) {
      for (const item of due) {
        const key = normalizeWatcherKey(item.profileUrl);
        if (key) seenSet.add(key);
      }
      const trimmedSeen = Array.from(seenSet).slice(-MAX_SEEN_URLS);
      const seededState = {
        seeded: true,
        lastCheckedAt: new Date().toISOString(),
        lastOk: true,
        lastError: "",
        dueCount: due.length,
        lastNewCount: 0,
        baselineCount: due.length,
        mode
      };
      await chrome.storage.local.set({
        [WATCHER_SEEN_KEY]: trimmedSeen,
        [WATCHER_STATE_KEY]: seededState
      });
      await refreshIdleBadgeFromWatcher();
      return { ok: true, seeded: true, dueCount: due.length, newCount: 0 };
    }

    const newItems = [];
    for (const item of due) {
      const key = normalizeWatcherKey(item.profileUrl);
      if (!key) continue;
      if (!seenSet.has(key)) {
        seenSet.add(key);
        const dmLower = String(item.dmStatus || "").trim().toLowerCase();
        if (!dmLower) {
          newItems.push(item);
        }
      }
    }

    const trimmedSeen = Array.from(seenSet).slice(-MAX_SEEN_URLS);
    const nextState = {
      ...prevState,
      seeded: true,
      lastCheckedAt: new Date().toISOString(),
      lastOk: true,
      lastError: "",
      dueCount: due.length,
      lastNewCount: newItems.length,
      mode
    };
    await chrome.storage.local.set({
      [WATCHER_SEEN_KEY]: trimmedSeen,
      [WATCHER_STATE_KEY]: nextState
    });
    await refreshIdleBadgeFromWatcher();

    if (newItems.length > 0 && dmSettings.watcherEnabled && trigger !== "manual_silent") {
      if (mode === "notify") {
        if (newItems.length <= 3) {
          for (const item of newItems) {
            const label = [item.name || "Connection", item.company || ""].filter(Boolean).join(" — ");
            const roleLine = [item.current, item.location].filter(Boolean).join(" • ");
            await showDesktopNotification({
              kind: "new_accepted",
              title: `Accepted: ${label}`,
              message: `${roleLine ? roleLine + "\n" : ""}Click to save PDF → Gemini → pre-fill DM + resume.`,
              buttons: [{ title: "Prepare DM + Resume" }, { title: "Open Queue" }],
              item
            });
          }
        } else {
          const preview = newItems.slice(0, 3).map((i) => i.name || "Contact").join(", ");
          await showDesktopNotification({
            kind: "summary",
            title: `${newItems.length} new connections accepted!`,
            message: `${preview} and ${newItems.length - 3} more are ready in Queue.`,
            buttons: [{ title: "Open Queue" }]
          });
        }
      } else {
        await enqueueAutoPrepare(newItems, mode);
      }
    }

    return { ok: true, seeded: false, dueCount: due.length, newCount: newItems.length };
  } finally {
    watcherCheckInFlight = false;
  }
}

async function syncWatcherAlarm({ runSoon = false } = {}) {
  if (!chrome.alarms) return;
  const stored = await chrome.storage.local.get([DM_SETTINGS_KEY]);
  const dmSettings = { ...DEFAULT_DM_SETTINGS, ...(stored[DM_SETTINGS_KEY] || {}) };
  if (!dmSettings.watcherEnabled) {
    await chrome.alarms.clear(WATCHER_ALARM_NAME);
    await refreshIdleBadgeFromWatcher();
    return;
  }
  const periodInMinutes = Math.max(1, Math.min(60, Number(dmSettings.watcherIntervalMin || 5)));
  chrome.alarms.create(WATCHER_ALARM_NAME, {
    delayInMinutes: runSoon ? 0.25 : periodInMinutes,
    periodInMinutes
  });
}

if (chrome.alarms && chrome.alarms.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm && alarm.name === WATCHER_ALARM_NAME) {
      checkAcceptedConnectionsNow({ trigger: "alarm" })
        .then(() => resumePendingAutoQueue())
        .catch(() => {});
    }
  });
}

async function resumePendingAutoQueue() {
  if (autoQueueRunning || pipelineBusy) return;
  const q = await loadAutoQueue();
  if (q.length > 0) {
    drainAutoPrepareQueue().catch(() => {});
  }
}

if (chrome.notifications) {
  const handleNotifAction = async (notifId, buttonIndex) => {
    const data = await chrome.storage.local.get([NOTIF_MAP_KEY]);
    const map = data[NOTIF_MAP_KEY] || {};
    const meta = map[notifId];
    chrome.notifications.clear(notifId);
    if (!meta) {
      openOrFocusDashboard();
      return;
    }

    if (meta.kind === "new_accepted" && meta.item) {
      if (buttonIndex === 1) {
        openOrFocusDashboard();
      } else {
        runPipelineExclusive({
          profileUrl: meta.item.profileUrl,
          name: meta.item.name || "",
          company: meta.item.company || ""
        }).catch(() => {});
      }
      return;
    }

    if (meta.kind === "auto_draft_ready" && meta.item) {
      if (buttonIndex === 1) {
        openOrFocusDashboard();
      } else if (meta.item.draftMessage) {
        prefillOnlyExclusive({
          profileUrl: meta.item.profileUrl,
          name: meta.item.name || "",
          company: meta.item.company || "",
          profilePdf: meta.item.profilePdf || "",
          message: meta.item.draftMessage
        }).catch(() => {});
      } else {
        openOrFocusDashboard();
      }
      return;
    }

    if (meta.kind === "ready_to_send") {
      if (buttonIndex === 1) {
        openOrFocusDashboard();
      } else if (meta.tabId) {
        try {
          const tab = await chrome.tabs.update(meta.tabId, { active: true });
          if (tab && tab.windowId) {
            await chrome.windows.update(tab.windowId, { focused: true });
          }
          return;
        } catch {
          openOrFocusDashboard();
        }
      } else {
        openOrFocusDashboard();
      }
      return;
    }

    if (meta.kind === "summary" || meta.kind === "auto_error") {
      openOrFocusDashboard();
    }
  };

  chrome.notifications.onClicked.addListener((notifId) => {
    handleNotifAction(notifId, 0).catch(() => {});
  });
  chrome.notifications.onButtonClicked.addListener((notifId, buttonIndex) => {
    handleNotifAction(notifId, buttonIndex).catch(() => {});
  });
}

chrome.runtime.onInstalled.addListener(() => {
  syncWatcherAlarm({ runSoon: true }).catch(() => {});
  resumePendingAutoQueue().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  syncWatcherAlarm({ runSoon: true }).catch(() => {});
  refreshIdleBadgeFromWatcher().catch(() => {});
  resumePendingAutoQueue().catch(() => {});
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[DM_SETTINGS_KEY]) {
    const oldVal = changes[DM_SETTINGS_KEY].oldValue || {};
    const newVal = changes[DM_SETTINGS_KEY].newValue || {};
    if (
      oldVal.watcherEnabled !== newVal.watcherEnabled ||
      oldVal.watcherIntervalMin !== newVal.watcherIntervalMin
    ) {
      syncWatcherAlarm({ runSoon: Boolean(newVal.watcherEnabled && !oldVal.watcherEnabled) }).catch(() => {});
    }
  }
  if (changes[WATCHER_STATE_KEY] || changes[DM_SETTINGS_KEY]) {
    refreshIdleBadgeFromWatcher().catch(() => {});
  }
});

// Ensure alarm exists and resume any leftover persistent auto-prepare queue when SW wakes up
syncWatcherAlarm({ runSoon: false }).catch(() => {});
resumePendingAutoQueue().catch(() => {});
