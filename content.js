(() => {
  if (window.__LRC_CONTENT_LOADED__) return;
  window.__LRC_CONTENT_LOADED__ = true;

  const LOG_KEY = "lrc_logs";
  const SETTINGS_KEY = "lrc_settings";
  const RUN_STATE_KEY = "lrc_run_state";

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function randomBetween(minSec, maxSec) {
    const lo = Math.max(2, Number(minSec) || 5);
    const hi = Math.max(lo, Number(maxSec) || lo);
    return (lo + Math.random() * (hi - lo)) * 1000;
  }

  function cleanText(text) {
    return (text || "")
      .replace(/\s+/g, " ")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .trim();
  }

  function getFirstName(fullName) {
    const cleaned = cleanText(fullName);
    if (!cleaned) return "there";
    return cleaned.split(/\s+/)[0].replace(/[^a-zA-Z'-]/g, "") || "there";
  }

  function isDegreeOnlyLine(text) {
    return /^([•·|]\s*)?(1st|2nd|3rd\+?)\s*$/i.test(cleanText(text));
  }

  function cleanPersonName(raw) {
    return globalThis.LRC.cleanPersonName(raw);
  }

  function cleanHeadlineText(raw) {
    let text = cleanText(raw);
    if (!text || isDegreeOnlyLine(text)) return "";
    text = text
      .replace(/^([•·|]\s*)?(1st|2nd|3rd\+?)\s*([•·|]\s*)?/i, "")
      .replace(/^Current:\s*/i, "")
      .trim();
    if (!text || isDegreeOnlyLine(text)) return "";
    return text;
  }

  function extractNameFromLink(linkEl) {
    if (!linkEl) return "";
    // Prefer hidden-free visible span inside the title link
    const candidates = [
      linkEl.querySelector('span[aria-hidden="true"]'),
      linkEl.querySelector(".entity-result__title-text span"),
      linkEl.querySelector(".artdeco-entity-lockup__title"),
      linkEl
    ].filter(Boolean);

    for (const el of candidates) {
      const text = cleanPersonName(el.textContent);
      if (text && text.length >= 2 && text.length <= 80 && !/^LinkedIn Member$/i.test(text) && !isDegreeOnlyLine(text)) {
        return text;
      }
      if (/^LinkedIn Member$/i.test(text)) return "LinkedIn Member";
    }
    return "";
  }

  function isCompanyPeoplePage() {
    return /^\/company\/[^/]+\/people/i.test(location.pathname || "");
  }

  function isCompanySearchPage() {
    return /^\/search\/results\/companies/i.test(location.pathname || "");
  }

  function findBestCompanyUrl(targetCompany) {
    const blocker = detectSafetyBlocker();
    if (blocker) return { ok: false, blocked: true, error: blocker };

    const target = globalThis.LRC.normalizeText(globalThis.LRC.extractCompanyName(targetCompany));
    if (!target) return { ok: false, error: "Target company name is empty." };
    const targetSlugGuess = target.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

    const main = document.querySelector("main") || document.body;
    const links = Array.from(main.querySelectorAll('a[href*="/company/"]'));
    const bySlug = new Map();

    for (const a of links) {
      const slug = globalThis.LRC.parseLinkedInCompanySlug(a.href);
      if (!slug || /^(setup|admin|unavailable)$/i.test(slug)) continue;
      const text = cleanText(a.textContent || a.getAttribute("aria-label") || "");
      const normText = globalThis.LRC.normalizeText(text.replace(/^view\s+/i, "").replace(/\s+page$/i, ""));
      const existing = bySlug.get(slug);
      // Prefer meaningful visible company name text over empty logo links
      if (!existing || (normText.length > 0 && (!existing.name || normText.length < existing.name.length || /followers|employees/i.test(existing.name)))) {
        if (!/followers|employees/i.test(normText) || !existing) {
          bySlug.set(slug, {
            slug,
            name: text || slug,
            normText
          });
        }
      }
    }

    if (bySlug.size === 0) {
      return { ok: false, error: `No LinkedIn company pages found for "${targetCompany}".` };
    }

    let best = null;
    let bestScore = -Infinity;
    let orderIdx = 0;

    for (const entry of bySlug.values()) {
      const normSlug = entry.slug.replace(/[-_]+/g, " ");
      let score = -orderIdx * 0.5; // slight preference for LinkedIn's top result on ties
      if (entry.normText === target) score += 120;
      else if (normSlug === target || entry.slug === targetSlugGuess) score += 110;
      else if (entry.normText.startsWith(target + " ")) score += 55;
      else if (globalThis.LRC.containsKeyword(entry.normText, target)) score += 35;
      else if (globalThis.LRC.containsKeyword(normSlug, target)) score += 25;
      else if (orderIdx === 0) score += 10;

      // Prefer exact/shorter names (e.g. "Flipkart" over "Flipkart Wholesale", "Amazon" over "Amazon Web Services")
      score -= Math.min(20, Math.abs((entry.normText || normSlug).length - target.length) * 0.6);

      if (score > bestScore) {
        bestScore = score;
        best = entry;
      }
      orderIdx++;
    }

    if (!best) {
      return { ok: false, error: `No matching company page found for "${targetCompany}".` };
    }

    return {
      ok: true,
      slug: best.slug,
      name: best.name,
      peopleUrl: globalThis.LRC.buildCompanyPeopleUrl(best.slug)
    };
  }

  function findResultCards() {
    const selectors = [
      'li.org-people-profile-card__profile-card-spacing',
      'section.org-people-profile-card',
      'li[class*="reusable-search__result-container"]',
      'div[data-view-name="search-entity-result-universal-template"]',
      'div[data-chameleon-result-urn]'
    ];

    for (const sel of selectors) {
      const nodes = Array.from(document.querySelectorAll(sel));
      const valid = nodes.filter((el) => el.querySelector('a[href*="/in/"]'));
      if (valid.length > 0) {
        return dedupeNestedElements(valid);
      }
    }

    // Fallback: group by profile links inside main search list
    const main = document.querySelector("main") || document.body;
    const links = Array.from(main.querySelectorAll('a[href*="/in/"]'));
    const cardSet = new Set();
    for (const a of links) {
      const card =
        a.closest('li') ||
        a.closest('[role="listitem"]') ||
        a.closest('div[componentkey]') ||
        a.closest('section');
      if (card && card !== main && card.textContent.trim().length > 20) {
        cardSet.add(card);
      }
    }
    return dedupeNestedElements(Array.from(cardSet));
  }

  function dedupeNestedElements(els) {
    return els.filter((el, idx) => !els.some((other, j) => j !== idx && other.contains(el)));
  }

  function extractAction(card) {
    const buttons = Array.from(card.querySelectorAll("button, a")).filter((el) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && !el.disabled;
    });

    for (const btn of buttons) {
      const label = cleanText(btn.getAttribute("aria-label") || "");
      const txt = cleanText(btn.textContent || "");
      const combined = `${txt} ${label}`.toLowerCase();

      if (/\bpending\b/.test(combined) || /\bwithdraw\b/.test(combined)) {
        return { status: "pending", button: btn, label: txt || label };
      }
    }

    for (const btn of buttons) {
      const label = cleanText(btn.getAttribute("aria-label") || "");
      const txt = cleanText(btn.textContent || "");
      if (/^connect$/i.test(txt) || /^invite\b.*\bto connect$/i.test(label)) {
        return { status: "connect", button: btn, label: txt || label };
      }
    }

    for (const btn of buttons) {
      const label = cleanText(btn.getAttribute("aria-label") || "");
      const txt = cleanText(btn.textContent || "");
      if (/^message$/i.test(txt) || /^message\b/i.test(label)) {
        return { status: "message", button: btn, label: txt || label };
      }
      if (/^follow$/i.test(txt) || /^following$/i.test(txt)) {
        return { status: "follow", button: btn, label: txt || label };
      }
    }

    return { status: "none", button: null, label: "" };
  }

  function parseCard(card) {
    const profileLinks = Array.from(card.querySelectorAll('a[href*="/in/"]'));
    let bestLink = null;
    let profileUrl = "";
    let name = "";

    for (const a of profileLinks) {
      const url = globalThis.LRC.cleanLinkedInProfileUrl(a.href);
      if (!url) continue;
      const candidateName = extractNameFromLink(a);
      if (candidateName && candidateName.length > name.length && !/mutual connection/i.test(candidateName)) {
        bestLink = a;
        profileUrl = url;
        name = candidateName;
      } else if (!profileUrl) {
        bestLink = a;
        profileUrl = url;
      }
    }

    if (!profileUrl) return null;

    // Extract structured text fields (works on both People search cards and Company People cards)
    const primarySubtitleEl =
      card.querySelector(".org-people-profile-card__profile-info .lt-line-clamp--multi-line") ||
      card.querySelector(".artdeco-entity-lockup__subtitle") ||
      card.querySelector(".entity-result__primary-subtitle") ||
      card.querySelector(".t-14.t-black.t-normal");

    const titleFallbackEl =
      card.querySelector(".org-people-profile-card__profile-title") ||
      card.querySelector(".artdeco-entity-lockup__title");
    if (titleFallbackEl) {
      const candidate = cleanPersonName(titleFallbackEl.textContent);
      if (candidate && candidate.length >= 2 && candidate.length <= 80 && !isDegreeOnlyLine(candidate)) {
        if (!name || name === "LinkedIn Member" || name.length > candidate.length + 10) {
          name = candidate;
        }
      }
    }

    const secondarySubtitleEl =
      card.querySelector(".entity-result__secondary-subtitle") ||
      card.querySelector(".artdeco-entity-lockup__caption") ||
      card.querySelector(".t-14.t-normal:not(.t-black)");

    const summaryEl =
      card.querySelector(".entity-result__summary") ||
      card.querySelector(".entity-result__summary--2-lines") ||
      card.querySelector('p[class*="summary"]');

    let headline = cleanHeadlineText(primarySubtitleEl?.textContent || "");
    let location = cleanHeadlineText(secondarySubtitleEl?.textContent || "");
    if (/mutual connection/i.test(location)) location = "";
    let currentRole = cleanHeadlineText(summaryEl?.textContent || "");
    if (/mutual connection/i.test(currentRole)) currentRole = "";
    let pastRole = "";

    // Fallback parsing from raw card lines when LinkedIn obfuscates class names
    const lines = (card.innerText || "")
      .split(/\n+/)
      .map(cleanText)
      .filter(Boolean)
      .filter(
        (line) =>
          !isDegreeOnlyLine(line) &&
          !/^(connect|pending|follow|following|message|send|save|view full profile|more)$/i.test(line) &&
          !/\bmutual\s+connections?\b/i.test(line)
      );

    if (!name && lines.length > 0) {
      name = cleanPersonName(lines[0]);
    }

    if (!headline || !currentRole || !location || !pastRole) {
      const nameIdx = lines.findIndex((l) => name && l.toLowerCase().includes(name.toLowerCase()));
      const afterName = nameIdx >= 0 ? lines.slice(nameIdx + 1) : lines.slice(1);
      for (const rawLine of afterName) {
        const line = cleanHeadlineText(rawLine);
        if (!line) continue;
        if (/^status is /i.test(line)) continue;
        if (/\bmutual\s+connections?\b/i.test(line)) continue;
        if (/^current:/i.test(rawLine)) {
          if (!currentRole) currentRole = line;
          continue;
        }
        if (/^past:/i.test(rawLine)) {
          const cleanedPast = cleanText(rawLine.replace(/^past:\s*/i, ""));
          if (cleanedPast && !pastRole) pastRole = cleanedPast;
          continue;
        }
        if (!headline) {
          headline = line;
          continue;
        }
        if (
          !location &&
          (/india|bengaluru|bangalore|mumbai|delhi|hyderabad|pune|chennai|kolkata|noida|gurgaon|gurugram|bhubaneswar|area|united states|uk|remote|karnataka|maharashtra|odisha|tamil nadu|telangana|uttar pradesh|haryana/i.test(
            line
          ) ||
            /,/.test(line))
        ) {
          location = line;
          continue;
        }
        if (!currentRole && line.length < 180) {
          currentRole = line;
        }
      }
    }

      // Build clean Current / Ex fields (and combined designation for display/matching)
    let designation = headline;
    if (currentRole) {
      const cleanedCurrent = currentRole.replace(/^Current:\s*/i, "").trim();
      if (!designation) {
        designation = cleanedCurrent;
      } else if (
        cleanedCurrent &&
        !designation.toLowerCase().includes(cleanedCurrent.toLowerCase()) &&
        cleanedCurrent.length <= 120
      ) {
        designation = `${designation} (Current: ${cleanedCurrent})`;
      }
    }
    const { current, ex } = globalThis.LRC.splitDesignation(designation, pastRole);

    const action = extractAction(card);
    return {
      card,
      name: name || "LinkedIn Member",
      profileUrl,
      headline,
      currentRole,
      pastRole,
      current,
      ex,
      designation: designation || "",
      location,
      actionStatus: action.status,
      actionButton: action.button
    };
  }

  function detectSafetyBlocker(root = document) {
    const bodyText = cleanText(
      (root.querySelector(".artdeco-modal, [role='dialog']")?.innerText || "") +
        " " +
        (document.querySelector(".global-alert, .artdeco-inline-feedback--error")?.innerText || "")
    ).toLowerCase();

    const pageTitle = (document.title || "").toLowerCase();
    const url = (location.href || "").toLowerCase();

    if (url.includes("/checkpoint/") || url.includes("/login") || url.includes("/uas/login")) {
      return "LinkedIn asked for login or a security verification check. Please complete it directly in the browser and resume.";
    }
    if (pageTitle.includes("security verification") || pageTitle.includes("sign in")) {
      return "LinkedIn displayed a security verification or sign-in screen. Stopping immediately.";
    }
    if (
      /verify (it['’]s|that it is|you are) (you|human)|security verification|complete this quick verification|let['’]s do a quick security check|captcha|(?:security|verification)\s+challenge|complete\s+(?:this|the)\s+challenge/i.test(
        bodyText
      )
    ) {
      return "LinkedIn displayed a human-verification / security check. Complete it manually before running again.";
    }
    if (
      /you['’]ve reached the weekly invitation limit|weekly limit for invitations|invitation limit reached|too many invitations|temporarily restricted|account has been restricted|unusual activity/i.test(
        bodyText
      )
    ) {
      return "LinkedIn invitation limit or restriction warning detected. Stopping immediately to protect your account.";
    }
    return null;
  }

  function isEmailRequiredModal(modal) {
    if (!modal) return false;
    const text = (modal.innerText || "").toLowerCase();
    return (
      Boolean(modal.querySelector('input[type="email"], input[name="email"]')) ||
      /enter their email|email address to connect|how do you know/i.test(text)
    );
  }

  function isElementVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    try {
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        return false;
      }
    } catch {}
    return true;
  }

  function clickElementClean(el) {
    if (!el) return;
    try {
      el.scrollIntoView({ block: "center", inline: "nearest" });
    } catch {}
    try {
      el.focus({ preventScroll: true });
    } catch {}
    try {
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
    } catch {}
    el.click();
  }

  function findModal() {
    const modals = Array.from(
      document.querySelectorAll('.artdeco-modal, [role="dialog"], [aria-modal="true"]')
    ).filter((m) => {
      const r = m.getBoundingClientRect();
      return r.width > 100 && r.height > 60 && isElementVisible(m);
    });
    return modals[modals.length - 1] || null;
  }

  function findModalButton(modal, regexList) {
    if (!modal) return null;
    const buttons = Array.from(modal.querySelectorAll("button")).filter((b) => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && !b.disabled;
    });
    for (const re of regexList) {
      const found = buttons.find((b) => {
        const txt = cleanText(b.textContent);
        const aria = cleanText(b.getAttribute("aria-label") || "");
        return re.test(txt) || re.test(aria);
      });
      if (found) return found;
    }
    return null;
  }

  function dismissModal(modal) {
    if (!modal) return;
    const closeBtn = findModalButton(modal, [/^dismiss$/i, /^cancel$/i, /^not now$/i, /^close$/i]);
    if (closeBtn) closeBtn.click();
  }

  function findNextPageButton() {
    if (isCompanyPeoplePage()) {
      const buttons = Array.from(document.querySelectorAll("button")).filter((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && !b.disabled && b.getAttribute("aria-disabled") !== "true";
      });
      return (
        buttons.find((b) => b.classList.contains("scaffold-finite-scroll__load-button")) ||
        buttons.find((b) => /show more results/i.test(cleanText(b.textContent))) ||
        null
      );
    }

    const selectors = [
      'button[aria-label="Next"]',
      "button.artdeco-pagination__button--next",
      'button[aria-label*="Next page"]'
    ];
    for (const sel of selectors) {
      const btn = document.querySelector(sel);
      if (btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true") {
        return btn;
      }
    }
    return null;
  }

  function getCurrentPageNumber() {
    try {
      const url = new URL(location.href);
      const p = Number(url.searchParams.get("page"));
      if (p >= 1) return p;
    } catch {}
    const active = document.querySelector(
      '.artdeco-pagination__indicator--number.active button, button[aria-current="true"]'
    );
    return Number(cleanText(active?.textContent)) || 1;
  }

  // ---------- Storage & Logging ----------
  async function loadStorage() {
    return new Promise((resolve) => {
      chrome.storage.local.get([SETTINGS_KEY, LOG_KEY, RUN_STATE_KEY], (data) => {
        resolve({
          settings: globalThis.LRC.mergeSettings(data[SETTINGS_KEY]),
          logs: Array.isArray(data[LOG_KEY]) ? data[LOG_KEY] : [],
          runState: data[RUN_STATE_KEY] || null
        });
      });
    });
  }

  async function saveRunState(state) {
    return new Promise((resolve) => {
      chrome.storage.local.set({ [RUN_STATE_KEY]: state }, resolve);
    });
  }

  async function appendLog(entry, settings) {
    const { logs } = await loadStorage();
    logs.unshift(entry);
    // Keep up to 1000 recent entries locally
    const trimmed = logs.slice(0, 1000);
    await new Promise((resolve) => {
      chrome.storage.local.set({ [LOG_KEY]: trimmed }, resolve);
    });

    // Optional live sync to Google Sheet via background service worker
    if (
      settings.autoSyncToSheet &&
      globalThis.LRC.isValidAppsScriptUrl(settings.appsScriptUrl) &&
      /^(sent|matched)/i.test(entry.status || "")
    ) {
      try {
        const resp = await chrome.runtime.sendMessage({
          type: "SYNC_ROW_TO_SHEET",
          appsScriptUrl: settings.appsScriptUrl,
          row: entry
        });
        if (resp && resp.ok) {
          entry.sheetSynced = true;
          const updated = await loadStorage();
          const idx = updated.logs.findIndex((r) => r.id === entry.id);
          if (idx >= 0) {
            updated.logs[idx].sheetSynced = true;
            await new Promise((resolve) => {
              chrome.storage.local.set({ [LOG_KEY]: updated.logs }, resolve);
            });
          }
        }
      } catch {
        // Leave sheetSynced: false so user can retry from Log tab
      }
    }
    return entry;
  }

  // ---------- On-Page Floating Status Toast ----------
  let overlayEl = null;

  function ensureOverlay() {
    if (overlayEl && document.body.contains(overlayEl)) return overlayEl;
    const host = document.createElement("div");
    host.id = "lrc-floating-status";
    host.style.cssText = [
      "position: fixed",
      "right: 18px",
      "bottom: 18px",
      "z-index: 2147483640",
      "width: 300px",
      "background: #0f172a",
      "color: #f8fafc",
      "border: 1px solid #334155",
      "border-radius: 12px",
      "box-shadow: 0 12px 28px rgba(2,6,23,.45)",
      "font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
      "font-size: 12px",
      "padding: 12px 14px",
      "line-height: 1.4"
    ].join(";");

    host.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
        <div style="font-weight:700;font-size:12.5px;color:#38bdf8;">Referral Connector</div>
        <button id="lrc-ov-close" style="background:none;border:none;color:#94a3b8;cursor:pointer;font-size:14px;padding:0 2px;">×</button>
      </div>
      <div id="lrc-ov-msg" style="color:#e2e8f0;margin-bottom:8px;word-break:break-word;">Ready</div>
      <div id="lrc-ov-stats" style="display:flex;gap:10px;font-size:11px;color:#94a3b8;margin-bottom:8px;"></div>
      <div id="lrc-ov-actions" style="display:flex;gap:6px;">
        <button id="lrc-ov-pause" style="flex:1;background:#1e293b;color:#f8fafc;border:1px solid #475569;border-radius:6px;padding:5px 8px;cursor:pointer;font-size:11px;font-weight:600;">Pause</button>
        <button id="lrc-ov-stop" style="flex:1;background:#7f1d1d;color:#fecaca;border:1px solid #991b1b;border-radius:6px;padding:5px 8px;cursor:pointer;font-size:11px;font-weight:600;">Stop</button>
      </div>
    `;
    document.body.appendChild(host);
    host.querySelector("#lrc-ov-close").addEventListener("click", () => host.remove());
    host.querySelector("#lrc-ov-pause").addEventListener("click", () => togglePause());
    host.querySelector("#lrc-ov-stop").addEventListener("click", () => stopRun("Stopped by user"));
    overlayEl = host;
    return host;
  }

  function updateOverlay(state, showOverlay) {
    if (!showOverlay) {
      if (overlayEl) overlayEl.remove();
      overlayEl = null;
      return;
    }
    const el = ensureOverlay();
    el.querySelector("#lrc-ov-msg").textContent = state.message || "Running...";
    el.querySelector("#lrc-ov-stats").textContent =
      `Sent: ${state.sent}/${state.maxRequests} • Matched: ${state.matched} • Skipped: ${state.skipped} • Page: ${state.page}`;
    const pauseBtn = el.querySelector("#lrc-ov-pause");
    const stopBtn = el.querySelector("#lrc-ov-stop");
    if (state.status === "running") {
      pauseBtn.textContent = "Pause";
      pauseBtn.style.display = "block";
      stopBtn.style.display = "block";
    } else if (state.status === "paused") {
      pauseBtn.textContent = "Resume";
      pauseBtn.style.display = "block";
      stopBtn.style.display = "block";
    } else {
      pauseBtn.style.display = "none";
      stopBtn.style.display = "none";
    }
  }

  // ---------- Runner Controller ----------
  let runner = {
    status: "idle", // idle | running | paused | stopped | completed | blocked
    message: "Idle",
    sent: 0,
    matched: 0,
    skipped: 0,
    internsSkipped: 0,
    page: 1,
    pagesProcessed: 0,
    maxRequests: 15,
    blocker: null
  };

  let abortRequested = false;
  let pausedFlag = false;

  async function syncState(settings) {
    await saveRunState({ ...runner, updatedAt: new Date().toISOString() });
    updateOverlay(runner, settings ? settings.showOverlay : true);
    try {
      chrome.runtime.sendMessage({ type: "RUN_STATE_UPDATED", state: runner });
    } catch {}
  }

  async function waitWhilePaused(settings) {
    while (pausedFlag && !abortRequested) {
      if (runner.status !== "paused") {
        runner.status = "paused";
        runner.message = "Paused — click Resume to continue";
        await syncState(settings);
      }
      await sleep(350);
    }
  }

  async function sleepInterruptible(ms, settings) {
    const end = Date.now() + ms;
    while (Date.now() < end && !abortRequested) {
      await waitWhilePaused(settings);
      await sleep(Math.min(250, Math.max(0, end - Date.now())));
    }
  }

  function togglePause() {
    if (runner.status === "running") {
      pausedFlag = true;
      runner.status = "paused";
      runner.message = "Paused";
      loadStorage().then(({ settings }) => syncState(settings));
    } else if (runner.status === "paused") {
      pausedFlag = false;
      runner.status = "running";
      runner.message = "Resuming...";
      loadStorage().then(({ settings }) => syncState(settings));
    }
  }

  function stopRun(reason = "Stopped by user") {
    abortRequested = true;
    pausedFlag = false;
    runner.status = "stopped";
    runner.message = reason;
    loadStorage().then(({ settings }) => syncState(settings));
  }

  async function handleInviteModal(personName, settings, verifyContainer = null, options = {}) {
    const blockerAfterClick = detectSafetyBlocker();
    if (blockerAfterClick) {
      return { outcome: "blocked", reason: blockerAfterClick };
    }

    const waitForModalMs = Math.max(0, options.waitForModalMs != null ? Number(options.waitForModalMs) : 2500);
    const deadline = Date.now() + waitForModalMs;
    let modal = findModal();
    while (!modal && Date.now() < deadline) {
      const midBlocker = detectSafetyBlocker();
      if (midBlocker) {
        return { outcome: "blocked", reason: midBlocker };
      }
      if (verifyContainer) {
        const updatedAction = extractAction(verifyContainer);
        if (updatedAction.status === "pending") {
          return { outcome: "sent" };
        }
      }
      await sleep(300);
      modal = findModal();
    }

    if (!modal) {
      if (verifyContainer) {
        await sleep(500);
        const updatedAction = extractAction(verifyContainer);
        if (updatedAction.status === "pending") {
          return { outcome: "sent" };
        }
      }
      return { outcome: "modal_missing" };
    }

    if (isEmailRequiredModal(modal)) {
      dismissModal(modal);
      await sleep(400);
      return { outcome: "email_required" };
    }

    if (settings.sendWithoutNote) {
      const sendNoNoteBtn = findModalButton(modal, [
        /^send without a note$/i,
        /^send now$/i,
        /^send invitation$/i,
        /^send$/i
      ]);
      if (!sendNoNoteBtn) {
        dismissModal(modal);
        return { outcome: "no_send_button" };
      }
      sendNoNoteBtn.click();
    } else {
      const addNoteBtn = findModalButton(modal, [/^add a note$/i]);
      if (addNoteBtn) {
        addNoteBtn.click();
        await sleep(400);
      }
      const textarea = modal.querySelector("textarea");
      if (textarea) {
        const noteText = (settings.noteTemplate || "")
          .replace(/\{firstName\}/gi, getFirstName(personName))
          .slice(0, 300);
        const nativeSetter = Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype,
          "value"
        )?.set;
        if (nativeSetter) {
          nativeSetter.call(textarea, noteText);
        } else {
          textarea.value = noteText;
        }
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
        textarea.dispatchEvent(new Event("change", { bubbles: true }));
        await sleep(400);
      }
      const sendBtn = findModalButton(modal, [/^send invitation$/i, /^send now$/i, /^send$/i]);
      if (!sendBtn) {
        dismissModal(modal);
        return { outcome: "no_send_button" };
      }
      sendBtn.click();
    }

    await sleep(900);
    const postBlocker = detectSafetyBlocker();
    if (postBlocker) {
      return { outcome: "blocked", reason: postBlocker };
    }

    if (verifyContainer) {
      const updatedAction = extractAction(verifyContainer);
      if (updatedAction.status === "pending" || !findModal()) {
        return { outcome: "sent" };
      }
    } else if (!findModal()) {
      return { outcome: "sent" };
    }
    return { outcome: "sent_unconfirmed" };
  }

  async function sendConnectionRequest(profile, settings) {
    const btn = profile.actionButton;
    if (!btn) return { outcome: "no_button" };

    btn.scrollIntoView({ behavior: "smooth", block: "center" });
    await sleepInterruptible(600, settings);
    if (abortRequested) return { outcome: "aborted" };

    btn.click();
    await sleep(1100);

    return handleInviteModal(profile.name, settings, profile.card);
  }

  function cleanProfileExperienceCompany(raw) {
    return cleanText(raw)
      .replace(/\s*[•·]\s*(full-time|part-time|internship|contract|self-employed|freelance|seasonal|trainee|apprenticeship|permanent).*$/i, "")
      .trim();
  }

  function extractProfileExperience(targetCompany = "", options = {}) {
    const blocker = detectSafetyBlocker();
    if (blocker) return { ok: false, blocked: true, reason: blocker };

    const autoScroll = Boolean(options.autoScroll);
    const anchor = document.querySelector("#experience");
    if (!anchor) {
      if (autoScroll) {
        try {
          const maxScroll = Math.max(0, document.body.scrollHeight - window.innerHeight);
          const nextY = Math.min(maxScroll, Math.max(window.scrollY + 550, Math.round(document.body.scrollHeight * 0.45)));
          if (nextY > window.scrollY) window.scrollTo(0, nextY);
        } catch {}
      }
      return { ok: false, loading: true, entries: [], exFormatted: "" };
    }
    const section = anchor.closest("section") || anchor.parentElement;
    if (!section) {
      return { ok: false, loading: true, entries: [], exFormatted: "" };
    }

    // Top-level experience items (avoid grabbing nested sub-role <li> elements directly)
    const allItems = Array.from(
      section.querySelectorAll("ul > li.artdeco-list__item, ul > li[class*='pvs-list__paged-list-item']")
    );
    const topItems = allItems.filter(
      (el) => !allItems.some((other) => other !== el && other.contains(el))
    );

    if (topItems.length === 0) {
      if (autoScroll) {
        try {
          anchor.scrollIntoView({ block: "center" });
        } catch {}
      }
      return { ok: false, loading: true, entries: [], exFormatted: "" };
    }

    const entries = [];
    for (const li of topItems) {
      const subList = li.querySelector("div.pvs-entity__sub-components ul, ul");
      const subItems = subList
        ? Array.from(subList.querySelectorAll(":scope > li")).filter((s) =>
            s.querySelector('span[aria-hidden="true"]')
          )
        : [];

      // Grouped multi-role entry at one company
      if (subItems.length > 0 && subItems.some((s) => /\b(19|20)\d{2}\b|\bpresent\b/i.test(s.textContent || ""))) {
        const companyHeaderEl = li.querySelector('.t-bold span[aria-hidden="true"]');
        const companyName = cleanProfileExperienceCompany(companyHeaderEl ? companyHeaderEl.textContent : "");
        for (const sub of subItems) {
          const roleEl = sub.querySelector('.t-bold span[aria-hidden="true"]');
          const role = cleanText(roleEl ? roleEl.textContent : "");
          if (!role) continue;
          const dateSpans = Array.from(sub.querySelectorAll('.pvs-entity__caption-wrapper, .t-black--light span[aria-hidden="true"]'))
            .map((e) => cleanText(e.textContent))
            .join(" ");
          const isCurrent = /\bpresent\b/i.test(dateSpans);
          entries.push({ role, company: companyName, isCurrent });
        }
        continue;
      }

      // Single-role entry
      const roleEl = li.querySelector('.t-bold span[aria-hidden="true"]');
      const compEl = li.querySelector('.t-14.t-normal:not(.t-black--light) span[aria-hidden="true"]');
      const dateSpans = Array.from(li.querySelectorAll('.pvs-entity__caption-wrapper, .t-black--light span[aria-hidden="true"]'))
        .map((e) => cleanText(e.textContent))
        .join(" ");
      const role = cleanText(roleEl ? roleEl.textContent : "");
      const companyName = cleanProfileExperienceCompany(compEl ? compEl.textContent : "");
      const isCurrent = /\bpresent\b/i.test(dateSpans);
      if (role || companyName) {
        entries.push({ role, company: companyName, isCurrent });
      }
    }

    if (entries.length === 0) {
      if (autoScroll) {
        try {
          anchor.scrollIntoView({ block: "center" });
        } catch {}
      }
      return { ok: false, loading: true, entries: [], exFormatted: "" };
    }

    const pastEntries = entries.filter((e) => !e.isCurrent);
    return {
      ok: true,
      entries,
      pastEntries,
      exFormatted: globalThis.LRC.formatExperienceList(pastEntries, targetCompany)
    };
  }

  function findProfileTopCard() {
    const main = document.querySelector("main") || document.body;
    const h1 = main.querySelector("h1");
    if (h1) {
      const sec = h1.closest("section");
      if (sec) return sec;
    }
    return main.querySelector("section.artdeco-card, section");
  }

  function findConnectItemInDropdown() {
    const isMenuVisible = (m) => {
      const r = m.getBoundingClientRect();
      return r.width > 40 && r.height > 40 && isElementVisible(m);
    };

    const primaryMenus = Array.from(
      document.querySelectorAll('.artdeco-dropdown__content--is-open, [role="menu"]')
    ).filter(isMenuVisible);
    const fallbackMenus = Array.from(document.querySelectorAll(".artdeco-dropdown__content")).filter(
      (m) => !primaryMenus.includes(m) && isMenuVisible(m)
    );
    const menus = [...primaryMenus, ...fallbackMenus];

    const isConnectElement = (el) => {
      const txt = cleanText(el.textContent || "");
      const aria = cleanText(el.getAttribute("aria-label") || "");
      return /^connect$/i.test(txt) || /^invite\b.*\bto connect$/i.test(aria) || /^connect\b/i.test(aria);
    };

    const tiers = [
      'button, a, [role="button"], [role="menuitem"]',
      "div.artdeco-dropdown__item",
      "li"
    ];

    for (const menu of menus) {
      const allItems = Array.from(menu.querySelectorAll(tiers.join(", "))).filter(
        (el) => isElementVisible(el) && !el.disabled && el.getAttribute("aria-disabled") !== "true"
      );

      const alreadyConn = allItems.find((el) => /remove connection/i.test(cleanText(el.textContent)));
      if (alreadyConn) return { status: "already_connected", el: null, menu };

      const pendingItem = allItems.find((el) => /^(pending|withdraw)$/i.test(cleanText(el.textContent)));
      if (pendingItem) return { status: "already_pending", el: null, menu };

      for (const selector of tiers) {
        const candidates = Array.from(menu.querySelectorAll(selector)).filter(
          (el) =>
            isElementVisible(el) &&
            !el.disabled &&
            el.getAttribute("aria-disabled") !== "true" &&
            isConnectElement(el)
        );
        if (candidates.length === 0) continue;

        // Prefer the innermost matching element (avoid outer <li> wrappers)
        const innermost = candidates.filter(
          (el) => !candidates.some((other) => other !== el && el.contains(other))
        );
        const preferred =
          innermost.find((el) => /^invite\b.*\bto connect$/i.test(cleanText(el.getAttribute("aria-label") || ""))) ||
          innermost[0];

        if (preferred) {
          const innerInteractive =
            selector === "li"
              ? preferred.querySelector('button, a, [role="button"], [role="menuitem"], div.artdeco-dropdown__item')
              : null;
          return { status: "connect", el: innerInteractive || preferred, menu };
        }
      }
    }
    return { status: "none", el: null, menu: null };
  }

  async function connectFromProfilePage(personName, settings) {
    const blocker = detectSafetyBlocker();
    if (blocker) return { outcome: "blocked", reason: blocker };

    const topCard = findProfileTopCard();
    if (!topCard) return { outcome: "profile_card_missing" };

    // Wait briefly if top card buttons are still hydrating
    const buttons = Array.from(topCard.querySelectorAll("button, a")).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && !el.disabled;
    });
    if (buttons.length === 0) return { outcome: "profile_loading" };

    const getExIfEnabled = async () => {
      if (!settings || !settings.fetchExRoles) return "";
      for (let attempt = 0; attempt < 4; attempt++) {
        const exp = extractProfileExperience(settings.targetCompany || "", { autoScroll: true });
        if (exp && exp.ok) return exp.exFormatted || "";
        if (!exp || !exp.loading) break;
        await sleep(700);
      }
      return "";
    };

    // Check if Pending already
    const pendingBtn = buttons.find((b) => {
      const t = cleanText(b.textContent);
      const a = cleanText(b.getAttribute("aria-label") || "");
      return /^pending$/i.test(t) || /\bpending\b/i.test(a) || /\bwithdraw\b/i.test(a);
    });
    if (pendingBtn) return { outcome: "already_pending" };

    // 1. Try direct Connect button on top card first
    const directConnect = buttons.find((b) => {
      const t = cleanText(b.textContent);
      const a = cleanText(b.getAttribute("aria-label") || "");
      return /^connect$/i.test(t) || /^invite\b.*\bto connect$/i.test(a);
    });
    if (directConnect) {
      clickElementClean(directConnect);
      await sleep(700);
      const res = await handleInviteModal(personName, settings, topCard, { waitForModalMs: 4500 });
      return { ...res, exFormatted: res.outcome === "sent" || res.outcome === "sent_unconfirmed" ? await getExIfEnabled() : "" };
    }

    // 2. Otherwise click "More" button on top card -> "Connect"
    const moreBtn = buttons.find((b) => {
      const t = cleanText(b.textContent);
      const a = cleanText(b.getAttribute("aria-label") || "");
      return /^more$/i.test(t) || /^more actions$/i.test(a);
    });
    if (!moreBtn) {
      return { outcome: "no_more_button" };
    }

    moreBtn.click();
    await sleep(800);

    const blockerAfterMore = detectSafetyBlocker();
    if (blockerAfterMore) return { outcome: "blocked", reason: blockerAfterMore };

    const menuRes = findConnectItemInDropdown();
    if (menuRes.status === "already_connected") {
      document.body.click();
      return { outcome: "already_connected" };
    }
    if (menuRes.status === "already_pending") {
      document.body.click();
      return { outcome: "already_pending" };
    }
    if (menuRes.status !== "connect" || !menuRes.el) {
      document.body.click();
      return { outcome: "no_connect_option" };
    }

    clickElementClean(menuRes.el);
    await sleep(450);

    // If clicking the item left the dropdown open with no modal, try its inner clickable child once
    if (!findModal() && menuRes.menu && document.contains(menuRes.menu) && isElementVisible(menuRes.menu)) {
      const innerTarget = menuRes.el.querySelector('button, a, [role="button"], [role="menuitem"], span');
      if (innerTarget && innerTarget !== menuRes.el) {
        innerTarget.click();
        await sleep(300);
      }
    }

    const res = await handleInviteModal(personName, settings, topCard, { waitForModalMs: 4500 });
    return { ...res, exFormatted: res.outcome === "sent" || res.outcome === "sent_unconfirmed" ? await getExIfEnabled() : "" };
  }

  async function startRun() {
    if (runner.status === "running" || runner.status === "paused") {
      return { ok: false, error: "A run is already active." };
    }

    const { settings, logs } = await loadStorage();
    const initialBlocker = detectSafetyBlocker();
    if (initialBlocker) {
      runner = {
        ...runner,
        status: "blocked",
        blocker: initialBlocker,
        message: initialBlocker
      };
      await syncState(settings);
      return { ok: false, error: initialBlocker };
    }

    abortRequested = false;
    pausedFlag = false;
    const seenUrls = new Set(
      logs
        .filter((l) => /^(sent|pending)/i.test(l.status || ""))
        .map((l) => globalThis.LRC.cleanLinkedInProfileUrl(l.profileUrl))
        .filter(Boolean)
    );
    const visitedInRun = new Set();

    runner = {
      status: "running",
      message: settings.dryRun ? "Scanning page (Dry Run)..." : "Starting run...",
      sent: 0,
      matched: 0,
      skipped: 0,
      internsSkipped: 0,
      page: getCurrentPageNumber(),
      pagesProcessed: 0,
      maxRequests: Math.max(1, Number(settings.maxRequests) || 15),
      blocker: null
    };
    await syncState(settings);

    const maxPages = settings.autoNextPage ? Math.max(1, Number(settings.maxPages) || 5) : 1;

    while (!abortRequested && runner.sent < runner.maxRequests && runner.pagesProcessed < maxPages) {
      await waitWhilePaused(settings);
      if (abortRequested) break;

      const blocker = detectSafetyBlocker();
      if (blocker) {
        runner.status = "blocked";
        runner.blocker = blocker;
        runner.message = blocker;
        await syncState(settings);
        return { ok: false, error: blocker };
      }

      runner.page = isCompanyPeoplePage() ? runner.pagesProcessed + 1 : getCurrentPageNumber();
      runner.message = isCompanyPeoplePage()
        ? `Scanning company People batch ${runner.page}...`
        : `Scanning page ${runner.page}...`;
      await syncState(settings);

      // Gentle scroll so lazy-loaded cards render
      window.scrollTo({ top: document.body.scrollHeight * 0.5, behavior: "smooth" });
      await sleepInterruptible(800, settings);
      window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
      await sleepInterruptible(900, settings);
      window.scrollTo({ top: 0, behavior: "smooth" });
      await sleepInterruptible(500, settings);

      const cards = findResultCards();
      if (cards.length === 0) {
        runner.status = "completed";
        runner.message = "No LinkedIn profile cards found on this page.";
        await syncState(settings);
        return { ok: true, state: runner };
      }

      for (const card of cards) {
        if (abortRequested) break;
        await waitWhilePaused(settings);
        if (abortRequested) break;
        if (runner.sent >= runner.maxRequests) break;

        const profile = parseCard(card);
        if (!profile || visitedInRun.has(profile.profileUrl)) continue;
        visitedInRun.add(profile.profileUrl);

        // Skip duplicates already logged as Sent
        if (settings.skipDuplicates && seenUrls.has(profile.profileUrl)) {
          runner.skipped++;
          runner.message = `Skipped duplicate: ${profile.name}`;
          await syncState(settings);
          continue;
        }

        const evalRes = globalThis.LRC.evaluateProfile(profile, settings, {
          onCompanyPeoplePage: isCompanyPeoplePage()
        });
        const companyLabel = globalThis.LRC.extractCompanyName(settings.targetCompany) || "";
        const cleanedLocation = globalThis.LRC.cleanLocation(profile.location || "");
        const splitFields = globalThis.LRC.splitDesignation(profile.designation || "", profile.pastRole || "", companyLabel);
        profile.current = splitFields.current;
        profile.ex = splitFields.ex;
        profile.location = cleanedLocation;

        if (!evalRes.match) {
          runner.skipped++;
          if (evalRes.isIntern) runner.internsSkipped++;
          runner.message = `Skipped ${profile.name}: ${evalRes.reason}`;
          await syncState(settings);
          continue;
        }

        // Check button availability
        if (profile.actionStatus === "pending") {
          runner.skipped++;
          runner.message = `Already pending: ${profile.name}`;
          seenUrls.add(profile.profileUrl);
          await syncState(settings);
          continue;
        }

        if (profile.actionStatus !== "connect") {
          // Follow-only fallback: open profile in background tab -> More -> Connect
          if (profile.actionStatus === "follow" && settings.connectViaProfileMore && !settings.dryRun) {
            runner.matched++;
            runner.message = `Opening ${profile.name} → More → Connect…`;
            await syncState(settings);

            let res;
            try {
              res = await chrome.runtime.sendMessage({
                type: "CONNECT_VIA_PROFILE_MORE",
                profileUrl: profile.profileUrl,
                name: profile.name,
                settings
              });
            } catch (err) {
              res = { outcome: "error", reason: err.message };
            }

            if (res && res.outcome === "blocked") {
              runner.status = "blocked";
              runner.blocker = res.reason;
              runner.message = res.reason;
              await syncState(settings);
              return { ok: false, error: res.reason };
            }

            if (res && (res.outcome === "sent" || res.outcome === "sent_unconfirmed")) {
              runner.sent++;
              seenUrls.add(profile.profileUrl);
              if (res.exFormatted) profile.ex = res.exFormatted;
              if (settings.logProfiles) {
                await appendLog(
                  {
                    id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                    timestamp: new Date().toISOString(),
                    name: profile.name,
                    profileUrl: profile.profileUrl,
                    current: profile.current,
                    company: companyLabel,
                    ex: profile.ex,
                    designation: profile.designation,
                    location: profile.location || "",
                    status: "Sent (via Profile)",
                    reason: `${evalRes.reason} • via Profile More → Connect`,
                    sheetSynced: false
                  },
                  settings
                );
              }
              runner.message = `Sent via Profile (${runner.sent}/${runner.maxRequests}): ${profile.name}`;
              await syncState(settings);
            } else if (res && (res.outcome === "already_pending" || res.outcome === "already_connected")) {
              runner.skipped++;
              seenUrls.add(profile.profileUrl);
              runner.message = `Already ${res.outcome === "already_pending" ? "pending" : "connected"}: ${profile.name}`;
              await syncState(settings);
            } else {
              runner.skipped++;
              if (settings.logProfiles) {
                const statusLabel =
                  res && res.outcome === "email_required"
                    ? "Skipped (Email Required)"
                    : "Skipped (Follow-only)";
                await appendLog(
                  {
                    id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                    timestamp: new Date().toISOString(),
                    name: profile.name,
                    profileUrl: profile.profileUrl,
                    current: profile.current,
                    company: companyLabel,
                    ex: profile.ex,
                    designation: profile.designation,
                    location: profile.location || "",
                    status: statusLabel,
                    reason: `${evalRes.reason}${res && res.outcome ? ` • ${res.outcome}` : ""}`,
                    sheetSynced: false
                  },
                  settings
                );
              }
              runner.message = `Skipped ${profile.name} (${(res && res.outcome) || "follow_only"})`;
              await syncState(settings);
            }

            if (runner.sent < runner.maxRequests && !abortRequested) {
              const delayMs = randomBetween(settings.minDelaySec, settings.maxDelaySec);
              runner.message = `Waiting ${(delayMs / 1000).toFixed(1)}s... (Sent: ${runner.sent}/${runner.maxRequests})`;
              await syncState(settings);
              await sleepInterruptible(delayMs, settings);
            }
            continue;
          }

          runner.skipped++;
          if (settings.logProfiles && settings.dryRun) {
            await appendLog(
              {
                id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                timestamp: new Date().toISOString(),
                name: profile.name,
                profileUrl: profile.profileUrl,
                current: profile.current,
                company: companyLabel,
                ex: profile.ex,
                designation: profile.designation,
                location: profile.location || "",
                status: `Skipped (${profile.actionStatus === "follow" ? "Follow-only" : profile.actionStatus === "message" ? "1st degree" : "No Connect"})`,
                reason:
                  profile.actionStatus === "follow" && settings.connectViaProfileMore
                    ? `${evalRes.reason} • Live mode tries Profile → More → Connect`
                    : evalRes.reason,
                sheetSynced: false
              },
              settings
            );
          }
          runner.message = `No Connect button: ${profile.name} (${profile.actionStatus})`;
          await syncState(settings);
          continue;
        }

        // Matched profile with Connect button!
        runner.matched++;

        if (settings.dryRun) {
          if (settings.logProfiles) {
            await appendLog(
              {
                id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                timestamp: new Date().toISOString(),
                name: profile.name,
                profileUrl: profile.profileUrl,
                current: profile.current,
                company: companyLabel,
                ex: profile.ex,
                designation: profile.designation,
                location: profile.location || "",
                status: "Matched (Dry Run)",
                reason: evalRes.reason,
                sheetSynced: false
              },
              settings
            );
          }
          runner.sent++; // counts toward preview cap
          runner.message = `[Dry Run] Matched: ${profile.name}`;
          await syncState(settings);
          await sleepInterruptible(600, settings);
          continue;
        }

        // Live send
        runner.message = `Connecting: ${profile.name}...`;
        await syncState(settings);

        const result = await sendConnectionRequest(profile, settings);

        if (result.outcome === "blocked") {
          runner.status = "blocked";
          runner.blocker = result.reason;
          runner.message = result.reason;
          await syncState(settings);
          return { ok: false, error: result.reason };
        }

        if (result.outcome === "aborted") break;

        if (result.outcome === "sent" || result.outcome === "sent_unconfirmed") {
          runner.sent++;
          seenUrls.add(profile.profileUrl);
          let expBlockedReason = null;
          if (settings.fetchExRoles) {
            runner.message = `Fetching past roles for ${profile.name}…`;
            await syncState(settings);
            try {
              const expRes = await chrome.runtime.sendMessage({
                type: "FETCH_PROFILE_EXPERIENCE",
                profileUrl: profile.profileUrl,
                targetCompany: companyLabel
              });
              if (expRes && expRes.blocked) {
                expBlockedReason = expRes.reason;
              } else if (expRes && expRes.ok && expRes.exFormatted) {
                profile.ex = expRes.exFormatted;
              }
            } catch {}
          }
          if (settings.logProfiles) {
            await appendLog(
              {
                id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                timestamp: new Date().toISOString(),
                name: profile.name,
                profileUrl: profile.profileUrl,
                current: profile.current,
                company: companyLabel,
                ex: profile.ex,
                designation: profile.designation,
                location: profile.location || "",
                status: "Sent",
                reason: evalRes.reason,
                sheetSynced: false
              },
              settings
            );
          }
          if (expBlockedReason) {
            runner.status = "blocked";
            runner.blocker = expBlockedReason;
            runner.message = expBlockedReason;
            await syncState(settings);
            return { ok: false, error: expBlockedReason };
          }
          runner.message = `Sent (${runner.sent}/${runner.maxRequests}): ${profile.name}`;
          await syncState(settings);
        } else {
          runner.skipped++;
          if (settings.logProfiles) {
            const statusLabel =
              result.outcome === "email_required"
                ? "Skipped (Email Required)"
                : "Skipped (Connect Failed)";
            const reasonText =
              result.outcome === "email_required"
                ? evalRes.reason
                : `${evalRes.reason}${result.outcome ? ` • ${result.outcome}` : ""}`;
            await appendLog(
              {
                id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                timestamp: new Date().toISOString(),
                name: profile.name,
                profileUrl: profile.profileUrl,
                current: profile.current,
                company: companyLabel,
                ex: profile.ex,
                designation: profile.designation,
                location: profile.location || "",
                status: statusLabel,
                reason: reasonText,
                sheetSynced: false
              },
              settings
            );
          }
          runner.message = `Skipped ${profile.name} (${result.outcome})`;
          await syncState(settings);
        }

        if (runner.sent < runner.maxRequests && !abortRequested) {
          const delayMs = randomBetween(settings.minDelaySec, settings.maxDelaySec);
          runner.message = `Waiting ${(delayMs / 1000).toFixed(1)}s... (Sent: ${runner.sent}/${runner.maxRequests})`;
          await syncState(settings);
          await sleepInterruptible(delayMs, settings);
        }
      }

      runner.pagesProcessed++;
      if (abortRequested || runner.sent >= runner.maxRequests || runner.pagesProcessed >= maxPages) {
        break;
      }

      const nextBtn = findNextPageButton();
      if (!nextBtn) {
        break;
      }

      if (isCompanyPeoplePage()) {
        runner.message = `Loading more employees...`;
        await syncState(settings);
        const prevCount = findResultCards().length;
        nextBtn.scrollIntoView({ behavior: "smooth", block: "center" });
        await sleepInterruptible(400, settings);
        nextBtn.click();

        const waitStart = Date.now();
        while (Date.now() - waitStart < 9000 && !abortRequested) {
          await sleep(500);
          if (findResultCards().length > prevCount) {
            await sleep(1000);
            break;
          }
        }
        if (findResultCards().length <= prevCount) {
          break;
        }
      } else {
        runner.message = `Moving to next page...`;
        await syncState(settings);
        const prevUrl = location.href;
        const prevPage = getCurrentPageNumber();
        nextBtn.click();

        // Wait for SPA navigation / new page results
        const waitStart = Date.now();
        while (Date.now() - waitStart < 10000 && !abortRequested) {
          await sleep(500);
          if (location.href !== prevUrl || getCurrentPageNumber() !== prevPage) {
            await sleep(1600);
            break;
          }
        }
      }
    }

    if (!abortRequested && runner.status !== "blocked") {
      runner.status = "completed";
      runner.message = settings.dryRun
        ? `Dry Run done: ${runner.matched} matched, ${runner.skipped} skipped (${runner.internsSkipped} interns).`
        : `Done! Sent: ${runner.sent}, Skipped: ${runner.skipped} (${runner.internsSkipped} interns).`;
      await syncState(settings);
    }

    return { ok: true, state: runner };
  }

  // ---------- Message Listener ----------
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;

    if (msg.type === "PING") {
      sendResponse({
        ok: true,
        page: getCurrentPageNumber(),
        cardCount: findResultCards().length,
        isCompanyPeoplePage: isCompanyPeoplePage(),
        isCompanySearchPage: isCompanySearchPage()
      });
      return true;
    }

    if (msg.type === "FIND_COMPANY_URL") {
      sendResponse(findBestCompanyUrl(msg.targetCompany || ""));
      return true;
    }

    if (msg.type === "CONNECT_FROM_PROFILE_PAGE") {
      connectFromProfilePage(msg.name || "", msg.settings || {})
        .then(sendResponse)
        .catch((err) => sendResponse({ outcome: "error", reason: err.message }));
      return true;
    }

    if (msg.type === "GET_PROFILE_EXPERIENCE") {
      sendResponse(extractProfileExperience(msg.targetCompany || "", { autoScroll: true }));
      return true;
    }

    if (msg.type === "GET_STATE") {
      sendResponse({ ok: true, state: runner });
      return true;
    }

    if (msg.type === "START_RUN") {
      startRun().catch((err) => {
        runner.status = "stopped";
        runner.message = `Error: ${err.message}`;
        loadStorage().then(({ settings }) => syncState(settings));
      });
      sendResponse({ ok: true, started: true });
      return true;
    }

    if (msg.type === "TOGGLE_PAUSE") {
      togglePause();
      sendResponse({ ok: true, state: runner });
      return true;
    }

    if (msg.type === "STOP_RUN") {
      stopRun("Stopped by user");
      sendResponse({ ok: true, state: runner });
      return true;
    }

    if (msg.type === "SCAN_PREVIEW") {
      loadStorage().then(({ settings }) => {
        const cards = findResultCards();
        const items = cards
          .map(parseCard)
          .filter(Boolean)
          .map((p) => {
            const ev = globalThis.LRC.evaluateProfile(p, settings, {
              onCompanyPeoplePage: isCompanyPeoplePage()
            });
            return {
              name: p.name,
              designation: p.designation,
              profileUrl: p.profileUrl,
              location: p.location,
              actionStatus: p.actionStatus,
              match: ev.match,
              reason: ev.reason,
              isIntern: ev.isIntern
            };
          });
        sendResponse({ ok: true, page: getCurrentPageNumber(), items });
      });
      return true;
    }
  });
})();
