(() => {
  if (window.__LRC_GEMINI_LOADED__) return;
  window.__LRC_GEMINI_LOADED__ = true;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function cleanText(text) {
    return String(text || "").replace(/\s+/g, " ").trim();
  }

  function isVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
      return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function base64ToFile(base64, filename, mimeType) {
    const clean = String(base64 || "").replace(/^data:[^;]+;base64,/, "");
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new File([bytes], filename || "Profile.pdf", {
      type: mimeType || "application/pdf"
    });
  }

  function detectLoginOrBlock() {
    const url = location.href || "";
    if (/accounts\.google\.com/i.test(url)) {
      return "Please sign in to Gemini in this tab, then retry.";
    }
    const body = cleanText(document.body && document.body.innerText).slice(0, 1500);
    if (/sign in to continue|unusual traffic|captcha/i.test(body)) {
      return "Gemini requires sign-in or verification. Please complete it in this tab.";
    }
    return null;
  }

  function normalizeName(text) {
    return cleanText(text).toLowerCase();
  }

  function stripTrailingSpaceBeforePunct(text) {
    return normalizeName(text).replace(/\s+([!?.:,;]+)/g, "$1");
  }

  function escapeRegExp(str) {
    return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function extractNotebookId(notebookUrl) {
    const m = String(notebookUrl || "").match(/\/notebook\/([a-zA-Z0-9_-]+)/i);
    return m ? m[1] : "";
  }

  function findEditor() {
    return (
      document.querySelector('div[data-test-id="textarea-wrapper"] rich-textarea div.ql-editor[contenteditable="true"]') ||
      document.querySelector('rich-textarea div.ql-editor[contenteditable="true"]') ||
      document.querySelector('div[contenteditable="true"][aria-label*="Enter a prompt for Gemini" i]') ||
      document.querySelector('div[contenteditable="true"][aria-label*="Ask Gemini" i]') ||
      document.querySelector('div[contenteditable="true"][data-placeholder*="Ask Gemini" i]') ||
      document.querySelector('div[contenteditable="true"][role="textbox"]') ||
      document.querySelector('textarea[placeholder]') ||
      document.querySelector('div[contenteditable="true"]')
    );
  }

  async function waitForEditor(timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const ed = findEditor();
      if (ed && isVisible(ed)) return ed;
      await sleep(400);
    }
    return null;
  }

  function focusEditor(editor) {
    // Live Gemini DOM: empty ql-editor can miss click hit-testing, so focus container + editor directly
    const rich = editor.closest("rich-textarea");
    if (rich && typeof rich.focus === "function") rich.focus();
    editor.focus();
    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {}
  }

  function hasSkillChipInEditor(editor, skillName) {
    const target = cleanText(skillName || "").toLowerCase();
    const scope = editor || findEditor();
    if (!scope) return false;
    const chips = Array.from(
      scope.querySelectorAll('[data-doc-chip-title], [data-chip-raw-text], [data-at-mention-chip="true"], .inline-chip-label, .inline-chip')
    );
    return chips.some((el) => {
      const title = cleanText(el.getAttribute("data-doc-chip-title") || "").toLowerCase();
      const raw = cleanText(el.getAttribute("data-chip-raw-text") || "").toLowerCase();
      const txt = cleanText(el.innerText || el.textContent || "").toLowerCase();
      if (!target) return Boolean(title || raw);
      return title === target || raw.includes(target) || txt === target || txt.includes(target);
    });
  }

  function dispatchAtKeyEvents(editor, ch) {
    const code = ch === "@" ? "Digit2" : `Key${String(ch || "").toUpperCase()}`;
    try {
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: ch, code, shiftKey: ch === "@", bubbles: true, cancelable: true }));
    } catch {}
  }

  function dispatchInputAndKeyup(editor, ch) {
    const code = ch === "@" ? "Digit2" : `Key${String(ch || "").toUpperCase()}`;
    try {
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: ch }));
    } catch {
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    }
    try {
      editor.dispatchEvent(new KeyboardEvent("keyup", { key: ch, code, shiftKey: ch === "@", bubbles: true }));
    } catch {}
  }

  function findSkillMenuItem(skillName) {
    const target = cleanText(skillName || "").toLowerCase();
    const panels = Array.from(
      document.querySelectorAll('#at-mentions-v2-panel, .at-mentions-menu-redesign-panel, at-mentions-menu-v2 [role="menu"], [role="menu"]')
    ).filter(isVisible);

    for (const panel of panels) {
      // Strictly prefer items under the "Skills" group when present
      const items = Array.from(
        panel.querySelectorAll('button[role="menuitem"].at-mentions-v2-item, [role="menuitem"], [role="option"]')
      ).filter(isVisible);
      const exact = items.find((el) => {
        const txt = cleanText(el.innerText || el.textContent).toLowerCase();
        const aria = cleanText(el.getAttribute("aria-label") || "").toLowerCase();
        const firstLine = cleanText(String(el.innerText || el.textContent || "").split(/\r?\n/)[0]).toLowerCase();
        return firstLine === target || txt.startsWith(`${target} `) || aria.startsWith(target);
      });
      if (exact) return exact;
      const partial = items.find((el) => {
        const txt = cleanText(el.innerText || el.textContent).toLowerCase();
        const aria = cleanText(el.getAttribute("aria-label") || "").toLowerCase();
        return txt.includes(target) || aria.includes(target);
      });
      if (partial) return partial;
    }
    return null;
  }

  async function invokeSkillViaAtMention(editor, skillName) {
    const cleanSkill = cleanText(skillName || "linkedin-outreach-drafter");
    const target = cleanSkill.toLowerCase();
    if (!target) return { selected: false, reason: "empty_skill_name" };

    // Already attached?
    if (hasSkillChipInEditor(editor, target)) {
      return { selected: true, method: "already_present" };
    }

    const insertChar = (ch) => {
      focusEditor(editor);
      dispatchAtKeyEvents(editor, ch);
      try {
        document.execCommand("insertText", false, ch);
      } catch {
        editor.appendChild(document.createTextNode(ch));
      }
      dispatchInputAndKeyup(editor, ch);
    };

    const waitForSkillItem = async (maxTicks = 8) => {
      for (let i = 0; i < maxTicks; i++) {
        const found = findSkillMenuItem(target);
        if (found) return found;
        await sleep(300);
      }
      return null;
    };

    // Step 1: Type bare "@" first — matches Gemini's live popup showing full Skills list
    focusEditor(editor);
    await sleep(200);
    insertChar("@");
    let item = await waitForSkillItem(8);

    // Step 2: If menu didn't show the skill yet, type the prefix (e.g. "linkedin") to filter it
    if (!item) {
      const prefix = target.split("-")[0] || target;
      for (const ch of prefix) {
        insertChar(ch);
        await sleep(40);
      }
      item = await waitForSkillItem(8);
    }

    if (!item) {
      // Clear raw @text cleanly so nothing bogus stays in the prompt box
      try {
        focusEditor(editor);
        document.execCommand("selectAll", false, null);
        document.execCommand("delete", false, null);
      } catch {}
      return { selected: false, reason: `Skill "@${cleanSkill}" was not found in Gemini's @-mention Skills popup.` };
    }

    // Step 3: Click the menu item reliably (pointerdown + mousedown + click + mouseup)
    item.scrollIntoView({ behavior: "instant", block: "nearest" });
    await sleep(150);
    try {
      item.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    } catch {}
    try {
      item.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    } catch {}
    item.click();
    try {
      item.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
    } catch {}
    await sleep(700);

    if (hasSkillChipInEditor(findEditor() || editor, target)) {
      return { selected: true, method: "at_mention_chip_click" };
    }

    // Fallback: re-filter directly to the item and press Enter on the active row
    const activeEditor = findEditor() || editor;
    focusEditor(activeEditor);
    const retryItem = findSkillMenuItem(target);
    if (retryItem) {
      retryItem.focus && retryItem.focus();
      retryItem.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
      activeEditor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
      await sleep(700);
      if (hasSkillChipInEditor(findEditor() || activeEditor, target)) {
        return { selected: true, method: "at_mention_chip_enter" };
      }
    }

    return {
      selected: false,
      reason: `Found "${cleanSkill}" in @-mention menu, but clicking it did not insert the skill chip.`
    };
  }

  function closeOpenMenuOverlay() {
    try {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
    } catch {}
    const backdrop = document.querySelector(".cdk-overlay-backdrop");
    if (backdrop && isVisible(backdrop)) {
      backdrop.click();
    }
  }

  function getNotebookHeadingMatches(targetNorm) {
    const targetTight = stripTrailingSpaceBeforePunct(targetNorm);
    const headings = Array.from(document.querySelectorAll('main h1, main h2, main [role="heading"], h1, h2'));
    return headings.some((el) => {
      if (!isVisible(el)) return false;
      const t = normalizeName(el.innerText || el.textContent);
      return t === targetNorm || (targetTight && stripTrailingSpaceBeforePunct(t) === targetTight);
    });
  }

  function isOnTargetNotebook(notebookName, notebookUrl) {
    const targetId = extractNotebookId(notebookUrl);
    if (targetId && location.href.includes(`/notebook/${targetId}`)) {
      return true;
    }
    const targetNorm = normalizeName(notebookName);
    if (!targetNorm) {
      return /\/notebook\//i.test(location.pathname || "");
    }
    return getNotebookHeadingMatches(targetNorm);
  }

  function findNotebooksSectionRoots(sidebar) {
    const labels = Array.from(
      sidebar.querySelectorAll('h1, h2, h3, h4, p, div, span, [role="heading"]')
    ).filter((el) => isVisible(el) && /^notebooks$/i.test(cleanText(el.innerText || el.textContent)));
    if (!labels.length) return [];
    labels.sort((a, b) => a.children.length - b.children.length);
    const heading = labels[0];
    let container = heading.parentElement;
    for (let depth = 0; depth < 3 && container && container !== sidebar; depth++) {
      const txt = normalizeName(container.innerText || container.textContent);
      // Avoid walking into a wrapper that also holds the sidebar "All" chats section
      const hasAllHeading = Array.from(
        container.querySelectorAll('h1, h2, h3, h4, p, div, span, [role="heading"]')
      ).some((el) => isVisible(el) && el !== heading && /^all$/i.test(cleanText(el.innerText || el.textContent)));
      if (hasAllHeading) break;
      const hasLinks = container.querySelectorAll('a, button, [role="link"], [role="listitem"], [role="button"], li').length > 0;
      if (hasLinks && txt.length > 0) return [container];
      container = container.parentElement;
    }
    if (heading.nextElementSibling) return [heading.nextElementSibling];
    if (heading.parentElement && heading.parentElement.nextElementSibling) return [heading.parentElement.nextElementSibling];
    return [];
  }

  function findNotebookSidebarItem(notebookName) {
    const targetNorm = normalizeName(notebookName);
    if (!targetNorm) return null;
    const targetTight = stripTrailingSpaceBeforePunct(targetNorm);

    const searchInRoots = (roots) => {
      const candidates = [];
      for (const root of roots) {
        const els = Array.from(
          root.querySelectorAll('a, button, [role="link"], [role="listitem"], [role="menuitem"], [role="button"], mat-list-item, [data-test-id*="notebook" i]')
        );
        for (const el of els) {
          if (!isVisible(el)) continue;
          const r = el.getBoundingClientRect();
          if (r.height > 90) continue;
          const txt = normalizeName(el.innerText || el.textContent);
          if (!txt) continue;
          if (txt === targetNorm || stripTrailingSpaceBeforePunct(txt) === targetTight) {
            candidates.push({ el, score: txt === targetNorm ? 3 : 2, tagScore: /^(A|BUTTON)$/.test(el.tagName) ? 1 : 0 });
          }
        }
      }
      if (!candidates.length) return null;
      candidates.sort((a, b) => b.score - a.score || b.tagScore - a.tagScore);
      return candidates[0].el;
    };

    const sidebars = Array.from(
      document.querySelectorAll('bard-sidenav, aside, nav, [class*="sidenav" i], [class*="sidebar" i]')
    ).filter(isVisible);
    if (sidebars.length) {
      // Strictly prefer the "Notebooks" section so a chat under "All" with the same title is never clicked instead
      for (const sb of sidebars) {
        const nbRoots = findNotebooksSectionRoots(sb);
        if (nbRoots.length) {
          const inNb = searchInRoots(nbRoots);
          if (inNb) return inNb;
        }
      }
      const inSidebar = searchInRoots(sidebars);
      if (inSidebar) return inSidebar;
    }
    return searchInRoots([document]);
  }

  async function ensureSidebarOpen() {
    const menuBtn = document.querySelector(
      'button[aria-label*="Main menu" i], button[aria-label*="Open menu" i], button[aria-label*="sidebar" i], button[data-test-id*="side-nav-menu" i]'
    );
    if (menuBtn && isVisible(menuBtn)) {
      const expanded = menuBtn.getAttribute("aria-expanded");
      if (expanded !== "true") {
        menuBtn.click();
        await sleep(700);
        return true;
      }
    }
    return false;
  }

  async function ensureNotebook(notebookName, notebookUrl) {
    const targetName = cleanText(notebookName || "Referrals !");
    const targetUrl = cleanText(notebookUrl || "");

    // Allow brief SPA hydration before deciding we aren't on the notebook
    for (let i = 0; i < 6; i++) {
      if (isOnTargetNotebook(targetName, targetUrl)) {
        return { ok: true, alreadyOpen: true, name: targetName };
      }
      await sleep(500);
    }

    let item = findNotebookSidebarItem(targetName);
    if (!item) {
      await ensureSidebarOpen();
      await sleep(400);
      item = findNotebookSidebarItem(targetName);
    }

    if (!item) {
      const allNotebooksBtn = Array.from(document.querySelectorAll("a, button, [role='link'], [role='button']")).find(
        (el) => isVisible(el) && /^all notebooks$/i.test(cleanText(el.innerText || el.textContent))
      );
      if (allNotebooksBtn) {
        allNotebooksBtn.click();
        await sleep(1200);
        item = findNotebookSidebarItem(targetName);
      }
    }

    if (!item) {
      return {
        ok: false,
        error: `Could not open Gemini notebook "${targetName}". Open it manually or check the Notebook URL in Setup.`
      };
    }

    item.click();
    for (let i = 0; i < 16; i++) {
      await sleep(500);
      if (isOnTargetNotebook(targetName, targetUrl)) {
        await sleep(600);
        return { ok: true, alreadyOpen: false, name: targetName };
      }
    }
    return {
      ok: false,
      error: `Clicked notebook "${targetName}", but Gemini did not navigate into it in time.`
    };
  }

  function isInSidebar(el) {
    return Boolean(el && el.closest && el.closest('bard-sidenav, aside, nav, [class*="sidenav" i], [class*="sidebar" i]'));
  }

  function findPastChatsContainer() {
    // 1. Live verified Gemini Notebook DOM selectors:
    //    <infinite-scroller class="project-chat-history-scroller">
    //      <h2 data-test-id="past-chats-title" aria-label="Past chats in this notebook">Past chats</h2>
    const liveScroller = document.querySelector("infinite-scroller.project-chat-history-scroller");
    if (liveScroller && isVisible(liveScroller)) {
      const liveHeading =
        liveScroller.querySelector('h2[data-test-id="past-chats-title"], [aria-label="Past chats in this notebook" i]') ||
        null;
      return { heading: liveHeading, container: liveScroller };
    }
    const liveHeading = document.querySelector('h2[data-test-id="past-chats-title"], [aria-label="Past chats in this notebook" i]');
    if (liveHeading && isVisible(liveHeading)) {
      return {
        heading: liveHeading,
        container: liveHeading.closest("infinite-scroller") || liveHeading.parentElement || document.body
      };
    }

    const mainRoot = document.querySelector("main") || document.body;
    const labels = Array.from(
      mainRoot.querySelectorAll("h1, h2, h3, h4, p, div, span, [role='heading']")
    ).filter((el) => {
      if (!isVisible(el) || isInSidebar(el)) return false;
      const directTxt = cleanText(el.innerText || el.textContent);
      return /^past chats$/i.test(directTxt);
    });

    if (!labels.length) return null;
    // Prefer the deepest/innermost element matching "Past chats"
    labels.sort((a, b) => a.children.length - b.children.length);
    const heading = labels[0];

    const hasPageHeaderOrComposer = (node) => {
      if (!node) return false;
      if (node.querySelector('rich-textarea, div[contenteditable="true"], textarea')) return true;
      if (node.querySelector("h1") && !heading.closest("h1")) return true;
      const btns = Array.from(node.querySelectorAll("button, [role='button']"));
      return btns.some((b) => isVisible(b) && /^add sources$/i.test(cleanText(b.innerText || b.textContent)));
    };

    const hasChatCandidates = (node) =>
      node.querySelectorAll(
        'a, button, [role="link"], [role="listitem"], [role="button"], li, div[tabindex="0"], [data-test-id*="conversation" i], [data-test-id*="chat" i], [class*="chat-row" i], [class*="chat-item" i], [class*="conversation" i]'
      ).length > 0;

    // Walk up a couple of ancestors until the container has clickable items or sibling list
    let container = heading.parentElement;
    for (let depth = 0; depth < 4 && container && container !== document.body; depth++) {
      if (hasPageHeaderOrComposer(container)) {
        if (heading.nextElementSibling) return { heading, container: heading.nextElementSibling };
        if (heading.parentElement && heading.parentElement !== container && heading.parentElement.nextElementSibling) {
          return { heading, container: heading.parentElement.nextElementSibling };
        }
        break;
      }
      if (hasChatCandidates(container)) {
        return { heading, container };
      }
      container = container.parentElement;
    }

    if (heading.nextElementSibling) return { heading, container: heading.nextElementSibling };
    if (heading.parentElement && heading.parentElement.nextElementSibling && !hasPageHeaderOrComposer(heading.parentElement.nextElementSibling)) {
      return { heading, container: heading.parentElement.nextElementSibling };
    }
    return { heading, container: heading.parentElement };
  }

  function extractChatRowTitle(el) {
    const titleEl = el.querySelector(
      '[class*="title" i], [data-test-id*="title" i], h3, h4, strong'
    );
    let raw = titleEl && isVisible(titleEl)
      ? (titleEl.innerText || titleEl.textContent || "")
      : (el.innerText || el.textContent || "");

    const lines = String(raw)
      .split(/\r?\n/)
      .map((line) => cleanText(line))
      .filter(Boolean);
    if (!lines.length) return "";

    let candidate = lines[0];
    // Handle adjacent inline spans whose textContent concatenates without whitespace (e.g. <span>Flipkart</span><span>Today</span>)
    if (!titleEl && lines.length === 1 && el.children && el.children.length >= 2) {
      const childTexts = Array.from(el.children)
        .filter(isVisible)
        .map((c) => cleanText(c.innerText || c.textContent))
        .filter(Boolean);
      if (childTexts.length >= 2 && /^(today|yesterday|just now|\d+\s*(?:min|mins|hr|hrs|d|wk|mo)\s*ago|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2})/i.test(childTexts[childTexts.length - 1])) {
        candidate = childTexts[0];
      }
    }
    // Strip trailing relative date labels (e.g. "Flipkart Today" or "Flipkart · Today")
    candidate = candidate
      .replace(/(?:\s*[·•–—-]\s*|\s+)(?:today|yesterday|just now|\d+\s*(?:min|mins|minute|minutes|hr|hrs|hour|hours|d|day|days|wk|wks|week|weeks|mo|mos|month|months)\s*ago|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2}(?:,\s*\d{4})?)$/i, "")
      .trim();
    return candidate;
  }

  function findCompanyChatRow(companyName) {
    const targetNorm = normalizeName(companyName);
    if (!targetNorm) return null;

    const section = findPastChatsContainer();
    if (!section || !section.container) return null;

    const heading = section.heading;
    const container = section.container;
    const wordRe = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(targetNorm)}(?:$|[^a-z0-9])`, "i");
    const prefixRe = new RegExp(`^${escapeRegExp(targetNorm)}(?:$|[^a-z0-9])`, "i");

    // 1. Live verified Gemini Notebook chat row selector:
    //    <project-chat-row> -> <a data-test-id="navigate-to-recent-chat"><h2 data-test-id="chat-title">Flipkart</h2></a>
    const verifiedLinks = Array.from(
      container.querySelectorAll('project-chat-row a[data-test-id="navigate-to-recent-chat"], a[data-test-id="navigate-to-recent-chat"]')
    ).filter(isVisible);
    if (verifiedLinks.length > 0) {
      const scoredVerified = [];
      for (const el of verifiedLinks) {
        const titleEl = el.querySelector('[data-test-id="chat-title"], h2, .chat-title');
        const title = cleanText(titleEl ? (titleEl.innerText || titleEl.textContent) : extractChatRowTitle(el));
        const titleNorm = normalizeName(title);
        if (!titleNorm) continue;
        if (titleNorm === targetNorm) scoredVerified.push({ el, title, score: 100 });
        else if (prefixRe.test(titleNorm)) scoredVerified.push({ el, title, score: 80 });
        else if (wordRe.test(titleNorm)) scoredVerified.push({ el, title, score: 60 });
      }
      if (scoredVerified.length > 0) {
        scoredVerified.sort((a, b) => b.score - a.score);
        return { el: scoredVerified[0].el, title: scoredVerified[0].title };
      }
      return null;
    }

    const scoreItems = (rawItems) => {
      const scored = [];
      for (const el of rawItems) {
        if (!isVisible(el)) continue;
        if (heading && (el === heading || el.contains(heading))) continue;
        const r = el.getBoundingClientRect();
        if (r.height <= 0 || r.height > 140) continue;
        const title = extractChatRowTitle(el);
        const titleNorm = normalizeName(title);
        if (!titleNorm || /^past chats$/i.test(titleNorm)) continue;
        if (/^(show|see|view)\s+(more|all)\b/i.test(titleNorm)) continue;
        if (/^(add sources|share screen|new chat|more options|delete|rename|pin)$/i.test(titleNorm)) continue;
        const aria = normalizeName(el.getAttribute("aria-label") || "");
        if (/^(more options|chat options|delete|rename|pin)/i.test(aria)) continue;

        let matchScore = 0;
        if (titleNorm === targetNorm) {
          matchScore = 100;
        } else if (prefixRe.test(titleNorm)) {
          matchScore = 80;
        } else if (wordRe.test(titleNorm)) {
          matchScore = 60;
        }
        if (!matchScore) continue;

        const tagBonus = /^(A|BUTTON)$/.test(el.tagName) ? 8 : el.getAttribute("role") === "link" || el.getAttribute("role") === "button" ? 5 : 0;
        const depthBonus = el.querySelectorAll("a, button, [role='link']").length === 0 ? 4 : 0;
        scored.push({ el, title, score: matchScore + tagBonus + depthBonus, height: r.height });
      }
      return scored;
    };

    const semanticItems = Array.from(
      container.querySelectorAll(
        'a, button, [role="link"], [role="listitem"], [role="button"], li, div[tabindex="0"], [data-test-id*="conversation" i], [data-test-id*="chat" i]'
      )
    );
    let scored = scoreItems(semanticItems);
    if (!scored.length) {
      // Fallback for plain clickable <div> rows (e.g. Angular (click) chat rows without role/tabindex)
      const fallbackItems = Array.from(
        container.querySelectorAll('[class*="chat-row" i], [class*="chat-item" i], [class*="conversation" i], [class*="row" i], [class*="item" i]')
      );
      scored = scoreItems(fallbackItems);
    }

    if (!scored.length) return null;
    scored.sort((a, b) => b.score - a.score || a.height - b.height);
    return { el: scored[0].el, title: scored[0].title };
  }

  async function waitForResponsesToSettle(timeoutMs = 8000) {
    const start = Date.now();
    let prevCount = -1;
    let prevLast = "";
    let stable = 0;
    while (Date.now() - start < timeoutMs) {
      await sleep(500);
      const list = getModelResponses();
      const last = list.length ? list[list.length - 1] : "";
      if (list.length === prevCount && last === prevLast && !isGenerating()) {
        stable++;
        if (stable >= 2) break;
      } else {
        prevCount = list.length;
        prevLast = last;
        stable = 0;
      }
    }
  }

  async function openOrCreateCompanyChat(companyName, notebookName, notebookUrl, options = {}) {
    const cleanCompany = cleanText(companyName);
    const forceNewChat = Boolean(options.forceNewChat);
    const exactTitle = Boolean(options.exactTitle);
    if (!cleanCompany) {
      return { ok: true, created: true, matched: false, title: "", reason: "no_company_name" };
    }

    // If Past chats section isn't currently visible (e.g. an old chat inside the notebook is open),
    // try clicking the notebook item in the sidebar to return to notebook home first.
    if (!findPastChatsContainer()) {
      const nbItem = findNotebookSidebarItem(notebookName);
      if (nbItem) {
        nbItem.click();
        for (let i = 0; i < 8; i++) {
          await sleep(500);
          if (findPastChatsContainer()) break;
        }
      }
    }

    // Starting a brand-new numbered chat (e.g. "Flipkart #1", "Flipkart #2"): stay on notebook home!
    if (forceNewChat) {
      if (!isOnTargetNotebook(notebookName, notebookUrl)) {
        const nbCheck = await ensureNotebook(notebookName, notebookUrl);
        if (!nbCheck.ok) return nbCheck;
      }
      return { ok: true, created: true, matched: false, title: cleanCompany, forcedNew: true };
    }

    const findMatchingRow = () => {
      const found = findCompanyChatRow(cleanCompany);
      if (!found) return null;
      if (exactTitle) {
        const gotNorm = normalizeName(found.title);
        const wantNorm = normalizeName(cleanCompany);
        // Strictly match "Flipkart #1" so we never collide with "Flipkart #10" or old unnumbered "Flipkart"
        if (gotNorm !== wantNorm) return null;
      }
      return found;
    };

    // Wait briefly for Past chats list to hydrate
    let match = null;
    for (let i = 0; i < 10; i++) {
      match = findMatchingRow();
      if (match) break;
      await sleep(400);
    }

    // Expand "Show more" / "View all" inside Past chats if no match yet
    if (!match) {
      const section = findPastChatsContainer();
      if (section && section.container) {
        const moreBtn = Array.from(section.container.querySelectorAll("button, a, [role='button']")).find(
          (el) => isVisible(el) && /^(show|see|view)\s+(more|all)\b/i.test(cleanText(el.innerText || el.textContent))
        );
        if (moreBtn) {
          moreBtn.click();
          await sleep(800);
          match = findMatchingRow();
        }
      }
    }

    if (match) {
      const beforeUrl = location.href;
      match.el.scrollIntoView({ behavior: "instant", block: "center" });
      await sleep(200);
      match.el.click();

      // Wait for navigation / existing chat messages to render
      for (let i = 0; i < 16; i++) {
        await sleep(400);
        if (location.href !== beforeUrl || getModelResponses().length > 0 || !findPastChatsContainer()) {
          break;
        }
      }
      await waitForResponsesToSettle(7000);
      return { ok: true, created: false, matched: true, title: match.title };
    }

    // No matching chat found: ensure we're on the target notebook home so sending creates a new chat inside it
    if (!isOnTargetNotebook(notebookName, notebookUrl)) {
      const nbCheck = await ensureNotebook(notebookName, notebookUrl);
      if (!nbCheck.ok) return nbCheck;
    }
    return { ok: true, created: true, matched: false, title: cleanCompany };
  }

  function findModelPickerButtons() {
    // 1. Live verified Gemini DOM (both Notebook home and open chat header):
    //    <gem-button data-test-id="bard-mode-menu-button"><button aria-label="Open mode picker, currently ...">
    const directSelectors = [
      'gem-button[data-test-id="bard-mode-menu-button"] button',
      '[data-test-id="bard-mode-menu-button"] button',
      '[data-test-id="bard-mode-menu-button"]',
      'button[aria-label*="Open mode picker" i]',
      'button[aria-label*="mode picker" i]',
      'button[aria-label*="model picker" i]'
    ];
    for (const sel of directSelectors) {
      const found = Array.from(document.querySelectorAll(sel)).filter((el) => isVisible(el) && !el.disabled);
      if (found.length > 0) return found;
    }

    // 2. Fallback heuristic near the prompt editor or header
    const editor = findEditor();
    const wrapper =
      (editor && (editor.closest('div[data-test-id="textarea-wrapper"]') || editor.closest("form") || editor.parentElement?.parentElement?.parentElement)) ||
      document;

    const modelWordRe = /\b(neon|helium|carbon|flash|pro|fast|thinking|gemini|argos|low|medium|high|auto|reasoning|experimental|lite)\b/i;
    const excludeRe = /^(add sources|share screen|send|send message|upload|voice|microphone|stop|new chat|more|settings|help)$/i;

    const collectFrom = (root) =>
      Array.from(root.querySelectorAll('button, [role="button"]')).filter((el) => {
        if (!isVisible(el) || el.disabled || isInSidebar(el)) return false;
        const txt = cleanText(el.innerText || el.textContent);
        const aria = cleanText(el.getAttribute("aria-label") || "");
        const testId = cleanText(el.getAttribute("data-test-id") || "");
        if (!txt && !aria) return false;
        if (excludeRe.test(txt) || /^(upload and tools|use microphone|send message|stop response|share screen)/i.test(aria)) {
          return false;
        }
        if (testId && /bard-mode|model-picker|mode-picker|thinking/i.test(testId)) return true;
        if (modelWordRe.test(txt) && txt.length <= 40) return true;
        if (/(model|mode|thinking)/i.test(aria) && (el.getAttribute("aria-haspopup") || modelWordRe.test(txt))) return true;
        return false;
      });

    let buttons = collectFrom(wrapper);
    if (!buttons.length && wrapper !== document) {
      buttons = collectFrom(document);
    }

    // Score buttons with aria-haspopup and model names highest
    buttons.sort((a, b) => {
      const score = (el) => {
        let s = 0;
        if (el.getAttribute("aria-haspopup") === "menu" || el.getAttribute("aria-haspopup") === "listbox") s += 10;
        if (/bard-mode|model|thinking/i.test(el.getAttribute("data-test-id") || "")) s += 8;
        if (/model|mode|thinking/i.test(el.getAttribute("aria-label") || "")) s += 6;
        if (/\b(neon|helium|carbon|flash|pro|fast|thinking)\b/i.test(cleanText(el.innerText || el.textContent))) s += 5;
        return s;
      };
      return score(b) - score(a);
    });
    return buttons;
  }

  function hasTextWord(text, word) {
    if (!word) return true;
    return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(word)}(?:$|[^a-z0-9])`, "i").test(String(text || ""));
  }

  function findOpenModeMenu() {
    // Live verified inline menu inside div[role="group"].pill-ui-logo-container
    const inlineMenu = document.querySelector('gem-menu[data-test-id="gem-mode-menu"][data-visible="true"], gem-menu[data-test-id="gem-mode-menu"]');
    if (inlineMenu && isVisible(inlineMenu)) return inlineMenu;
    return (
      Array.from(document.querySelectorAll('.cdk-overlay-pane [role="menu"], [role="menu"], [role="listbox"], .mat-mdc-menu-panel')).find(
        (p) => isVisible(p) && /auto|helium|neon|thinking level/i.test(cleanText(p.innerText || p.textContent))
      ) || null
    );
  }

  function getOpenOverlayItems() {
    const panels = Array.from(
      document.querySelectorAll(
        'gem-menu[data-test-id="gem-mode-menu"], gem-menu[role="menu"], .cdk-overlay-pane, [role="menu"], [role="listbox"], .mat-mdc-menu-panel'
      )
    ).filter(isVisible);
    const items = [];
    for (const panel of panels) {
      const found = Array.from(
        panel.querySelectorAll(
          'gem-menu-item[role="menuitemradio"], gem-menu-item[role="menuitem"], gem-menu-item, [role="menuitem"], [role="menuitemradio"], [role="option"], [role="radio"], [role="tab"], button'
        )
      ).filter((el) => isVisible(el) && el.getAttribute("aria-disabled") !== "true" && !el.disabled);
      for (const el of found) {
        if (!items.includes(el)) items.push(el);
      }
    }
    return items;
  }

  function findOverlayChoice(items, target, alsoMatch = "") {
    const tNorm = normalizeName(target);
    const aNorm = normalizeName(alsoMatch);
    if (!tNorm) return null;

    const scored = [];
    for (const el of items) {
      const txt = cleanText(el.innerText || el.textContent);
      const aria = cleanText(el.getAttribute("aria-label") || "");
      const combined = `${txt} ${aria}`;
      if (!hasTextWord(combined, tNorm)) continue;
      if (aNorm && !hasTextWord(combined, aNorm)) continue;

      const firstLine = normalizeName(String(el.innerText || el.textContent || "").split(/\r?\n/)[0]);
      let score = 10;
      if (firstLine === tNorm || (aNorm && hasTextWord(firstLine, tNorm) && hasTextWord(firstLine, aNorm))) score += 20;
      if (firstLine.startsWith(tNorm)) score += 10;
      if (el.getAttribute("role") === "menuitemradio" || el.getAttribute("role") === "menuitem" || el.getAttribute("role") === "option") {
        score += 5;
      }
      // Shorter labels are less likely to be full parent menu wrappers
      score -= Math.min(8, Math.floor(txt.length / 40));
      scored.push({ el, score });
    }
    if (!scored.length) return null;
    scored.sort((a, b) => b.score - a.score);
    return scored[0].el;
  }

  async function ensureModelAndThinkingLevel(modelName, thinkingLevel) {
    const wantModel = cleanText(modelName || "Neon");
    const wantLevel = cleanText(thinkingLevel || "High");

    const getBtnLabel = (b) =>
      `${cleanText(b.innerText || b.textContent)} ${cleanText(b.getAttribute("aria-label") || "")}`.trim();

    // Wait briefly for the header mode picker to finish hydrating after navigation
    let triggerButtons = [];
    for (let i = 0; i < 10; i++) {
      triggerButtons = findModelPickerButtons();
      if (triggerButtons.length) break;
      await sleep(400);
    }

    if (!triggerButtons.length) {
      return {
        ok: false,
        error: `Could not find Gemini's model/thinking picker button to select "${wantModel}" (${wantLevel}).`
      };
    }

    const readTriggerSummary = () =>
      findModelPickerButtons().map(getBtnLabel).join(" | ");

    // Fast path: live chat pill explicitly shows both model & level (e.g. "Open mode picker, currently Neon High")
    const mainTrigger = triggerButtons[0];
    const initialLabel = getBtnLabel(mainTrigger);
    if (hasTextWord(initialLabel, wantModel) && hasTextWord(initialLabel, wantLevel)) {
      return {
        ok: true,
        alreadySelected: true,
        model: wantModel,
        thinkingLevel: wantLevel,
        triggerText: initialLabel
      };
    }

    // Live verified Gemini menu flow: open inline <gem-menu data-test-id="gem-mode-menu">
    // inside div[role="group"].pill-ui-logo-container, verify/select BOTH Model (Neon)
    // AND expandable Thinking level -> High via aria-checked="true".
    const openMenu = async () => {
      let menu = findOpenModeMenu();
      if (menu) return menu;
      const btn = findModelPickerButtons()[0] || mainTrigger;
      btn.click();
      for (let i = 0; i < 8; i++) {
        await sleep(250);
        menu = findOpenModeMenu();
        if (menu) return menu;
      }
      return null;
    };

    const findModelOption = (menu) => {
      const radios = Array.from(menu.querySelectorAll('gem-menu-item[role="menuitemradio"], [role="menuitemradio"], [role="option"]')).filter(isVisible);
      return (
        radios.find((el) => {
          const sub = el.querySelector(".sublabel");
          return sub && hasTextWord(cleanText(sub.innerText || sub.textContent), wantModel);
        }) ||
        radios.find((el) => {
          const lbl = el.querySelector(".label");
          return lbl && hasTextWord(cleanText(lbl.innerText || lbl.textContent), wantModel);
        }) ||
        findOverlayChoice(radios, wantModel)
      );
    };

    const expandThinkingSection = async (menu) => {
      const expandable = Array.from(menu.querySelectorAll('gem-menu-item.expandable, gem-menu-item[aria-expanded], [role="menuitem"][aria-expanded]')).find(
        (el) => isVisible(el) && /\bthinking\s*level\b/i.test(cleanText(el.innerText || el.textContent))
      );
      if (!expandable) return null;
      if (expandable.getAttribute("aria-expanded") !== "true") {
        expandable.click();
        await sleep(400);
      }
      return menu.querySelector(".expand-content") || expandable.parentElement || menu;
    };

    const findThinkingOption = (scope) => {
      if (!scope) return null;
      const radios = Array.from(scope.querySelectorAll('gem-menu-item[role="menuitemradio"], [role="menuitemradio"], [role="option"]')).filter(isVisible);
      return (
        radios.find((el) => {
          const lbl = el.querySelector(".label");
          return lbl && normalizeName(lbl.innerText || lbl.textContent) === normalizeName(wantLevel);
        }) || findOverlayChoice(radios, wantLevel)
      );
    };

    let modelConfirmed = false;
    let levelConfirmed = false;

    const menu = await openMenu();
    if (menu) {
      // 1. Check / select Model ("Neon")
      const modelItem = findModelOption(menu);
      if (modelItem) {
        if (modelItem.getAttribute("aria-checked") === "true" || modelItem.classList.contains("selected")) {
          modelConfirmed = true;
        } else {
          modelItem.click();
          await sleep(550);
          const refreshedMenu = await openMenu();
          if (refreshedMenu) {
            const refreshedModel = findModelOption(refreshedMenu);
            modelConfirmed = Boolean(
              refreshedModel &&
                (refreshedModel.getAttribute("aria-checked") === "true" || refreshedModel.classList.contains("selected"))
            );
          }
        }
      }

      // 2. Expand "Thinking level" and check / select "High"
      const activeMenu = await openMenu();
      if (activeMenu) {
        const expandScope = await expandThinkingSection(activeMenu);
        const levelItem = findThinkingOption(expandScope || activeMenu);
        if (levelItem) {
          if (levelItem.getAttribute("aria-checked") === "true" || levelItem.classList.contains("selected")) {
            levelConfirmed = true;
          } else {
            levelItem.click();
            await sleep(500);
            const verifyMenu = await openMenu();
            if (verifyMenu) {
              const verifyScope = await expandThinkingSection(verifyMenu);
              const verifyLevel = findThinkingOption(verifyScope || verifyMenu);
              levelConfirmed = Boolean(
                verifyLevel &&
                  (verifyLevel.getAttribute("aria-checked") === "true" || verifyLevel.classList.contains("selected"))
              );
            }
          }
        }
      }

      closeOpenMenuOverlay();
      await sleep(300);
    }

    const finalSummary = readTriggerSummary();
    if (
      (modelConfirmed && levelConfirmed) ||
      (hasTextWord(finalSummary, wantModel) && hasTextWord(finalSummary, wantLevel)) ||
      (modelConfirmed && hasTextWord(finalSummary, wantLevel))
    ) {
      return {
        ok: true,
        alreadySelected: false,
        model: wantModel,
        thinkingLevel: wantLevel,
        triggerText: finalSummary
      };
    }

    return {
      ok: false,
      error: `Could not confirm model "${wantModel}" (ok=${modelConfirmed}) and thinking level "${wantLevel}" (ok=${levelConfirmed}) in Gemini (picker shows: "${finalSummary || "unknown"}").`
    };
  }

  async function tryRenameCurrentChat(newTitle) {
    const clean = cleanText(newTitle);
    if (!clean) return { renamed: false, reason: "empty_title" };
    try {
      // 1. Live verified Gemini active chat actions menu button:
      //    <conversation-actions-icon> -> <button aria-label="Open menu for conversation actions.">
      const headerCandidates = Array.from(
        document.querySelectorAll(
          'conversation-actions-icon button[aria-label*="conversation actions" i], button[aria-label="Open menu for conversation actions."], header button[aria-label*="conversation actions" i], header button[aria-label*="chat options" i], header button[aria-label*="More options" i], main header button[aria-label*="More" i]'
        )
      ).filter((btn) => isVisible(btn) && !isInSidebar(btn));

      let moreBtn = headerCandidates[0] || null;
      if (!moreBtn) {
        const curPath = (location.pathname || "").replace(/\/+$/, "");
        if (/\/(app|notebook\/[^/]+)\/[^/]+$/i.test(curPath)) {
          const activeRow = Array.from(
            document.querySelectorAll('[aria-current="page"], [aria-current="true"], [aria-selected="true"]')
          ).find((el) => isVisible(el));
          if (activeRow) {
            moreBtn = Array.from(
              activeRow.querySelectorAll('button[aria-label*="More options" i], button[aria-label*="conversation" i], button[aria-label*="options" i]')
            ).find(isVisible) || null;
          }
        }
      }

      if (!moreBtn) return { renamed: false, reason: "active_chat_menu_not_found" };
      moreBtn.click();
      await sleep(450);

      const items = getOpenOverlayItems();
      const renameItem = items.find((el) => /^rename$/i.test(cleanText(el.innerText || el.textContent)) || /\brename\b/i.test(cleanText(el.getAttribute("aria-label") || "")));
      if (!renameItem) {
        closeOpenMenuOverlay();
        return { renamed: false, reason: "rename_item_not_found" };
      }

      renameItem.click();
      await sleep(450);

      const dialog = document.querySelector('[role="dialog"], .cdk-overlay-pane');
      const input = dialog
        ? dialog.querySelector('input[type="text"], input:not([type="hidden"]), textarea')
        : null;
      if (!input || !isVisible(input)) {
        closeOpenMenuOverlay();
        return { renamed: false, reason: "rename_input_not_found" };
      }

      input.focus();
      input.value = clean;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await sleep(250);

      const saveBtn = dialog
        ? Array.from(dialog.querySelectorAll("button")).find(
            (b) => isVisible(b) && !b.disabled && /^(rename|save|confirm|ok)$/i.test(cleanText(b.innerText || b.textContent))
          )
        : null;
      if (saveBtn) {
        saveBtn.click();
      } else {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
      }
      await sleep(400);
      return { renamed: true };
    } catch (err) {
      closeOpenMenuOverlay();
      return { renamed: false, reason: err.message || "rename_error" };
    }
  }

  async function tryDeleteCurrentChat(expectedTitle = "") {
    try {
      const curPath = (location.pathname || "").replace(/\/+$/, "");
      // Safety guard: only delete an active open chat (never notebook home or sidebar pinned items)
      if (!/\/(?:app|notebook\/[^/]+)\/[a-zA-Z0-9_-]+$/i.test(curPath)) {
        return { deleted: false, reason: "not_on_open_chat_url" };
      }

      const headerCandidates = Array.from(
        document.querySelectorAll(
          'conversation-actions-icon button[aria-label*="conversation actions" i], button[aria-label="Open menu for conversation actions."], header button[aria-label*="conversation actions" i], header button[aria-label*="chat options" i], header button[aria-label*="More options" i], main header button[aria-label*="More" i]'
        )
      ).filter((btn) => isVisible(btn) && !isInSidebar(btn));

      const moreBtn = headerCandidates[0] || null;
      if (!moreBtn) {
        return { deleted: false, reason: "active_chat_menu_not_found" };
      }

      const beforeUrl = location.href;
      moreBtn.click();
      await sleep(450);

      const items = getOpenOverlayItems();
      const deleteItem = items.find(
        (el) =>
          /^delete(\s+chat|\s+conversation)?$/i.test(cleanText(el.innerText || el.textContent)) ||
          /\bdelete\b/i.test(cleanText(el.getAttribute("aria-label") || ""))
      );
      if (!deleteItem) {
        closeOpenMenuOverlay();
        return { deleted: false, reason: "delete_item_not_found" };
      }

      deleteItem.click();
      await sleep(500);

      // Confirm deletion inside Gemini's modal dialog
      const dialogs = Array.from(
        document.querySelectorAll('[role="dialog"], mat-dialog-container, .cdk-overlay-pane')
      ).filter(isVisible);
      const confirmDialog = dialogs.find((d) => /\bdelete\b/i.test(cleanText(d.innerText || d.textContent))) || dialogs[0];
      if (!confirmDialog) {
        return { deleted: false, reason: "delete_confirm_dialog_not_found" };
      }

      const confirmBtn = Array.from(confirmDialog.querySelectorAll("button")).find((b) => {
        if (!isVisible(b) || b.disabled) return false;
        const txt = cleanText(b.innerText || b.textContent);
        return /^delete(\s+chat|\s+conversation)?$/i.test(txt);
      });
      if (!confirmBtn) {
        closeOpenMenuOverlay();
        return { deleted: false, reason: "delete_confirm_button_not_found" };
      }

      confirmBtn.click();
      for (let i = 0; i < 12; i++) {
        await sleep(350);
        if (location.href !== beforeUrl || findPastChatsContainer()) {
          return { deleted: true, expectedTitle };
        }
      }
      return { deleted: true, expectedTitle, note: "confirm_clicked" };
    } catch (err) {
      closeOpenMenuOverlay();
      return { deleted: false, reason: err.message || "delete_error" };
    }
  }

  async function uploadPdfFile(file) {
    // 1. Live Gemini DOM already mounts 3 hidden <input type="file" hidden multiple> elements.
    //    Clicking "+" -> "Files" ensures the document upload handler binds to the active input.
    const uploadTrigger = document.querySelector('button[aria-label="Upload and tools"][aria-haspopup="menu"]');
    if (uploadTrigger && isVisible(uploadTrigger)) {
      uploadTrigger.click();
      await sleep(500);
      const filesItem = Array.from(document.querySelectorAll('gem-menu-item[role="menuitem"], [role="menuitem"]')).find(
        (el) =>
          isVisible(el) &&
          (/^files$/i.test(cleanText(el.innerText || el.textContent)) ||
            /^files\b/i.test(cleanText(el.getAttribute("aria-label") || "")))
      );
      if (filesItem) {
        // Close menu cleanly after confirming document upload menu is mounted
        closeOpenMenuOverlay();
        await sleep(250);
      } else {
        closeOpenMenuOverlay();
        await sleep(200);
      }
    }

    // Try file inputs strictly preferring PDF/document inputs and excluding image/*, audio/*, video/*
    const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
    const isMediaOnlyAccept = (el) => {
      const acc = cleanText(el.getAttribute("accept") || "").toLowerCase();
      if (!acc) return false;
      return /(image|audio|video)\//i.test(acc) && !/(pdf|application\/|msword|officedocument|\*\/\*|\.pdf|\.doc)/i.test(acc);
    };
    const fileInput =
      inputs.find((el) => /(application\/pdf|\.pdf\b|msword|officedocument)/i.test(el.getAttribute("accept") || "")) ||
      inputs.find((el) => cleanText(el.getAttribute("accept") || "") === "*/*") ||
      inputs.find((el) => !isMediaOnlyAccept(el)) ||
      null;

    if (fileInput) {
      const dt = new DataTransfer();
      dt.items.add(file);
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
      fileInput.dispatchEvent(new Event("input", { bubbles: true }));
      await sleep(1600);
      return { uploaded: true, method: "file_input" };
    }

    // 2. Fallback: dispatch drag/drop event with the PDF file on the textarea wrapper
    const editor = findEditor();
    if (editor) {
      try {
        const dt = new DataTransfer();
        dt.items.add(file);
        const dropTarget =
          editor.closest('div[data-test-id="textarea-wrapper"]') || editor.closest("rich-textarea") || editor;
        dropTarget.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt }));
        dropTarget.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
        dropTarget.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
        await sleep(1600);
        return { uploaded: true, method: "drop_event" };
      } catch (err) {
        return { uploaded: false, error: err.message };
      }
    }

    return { uploaded: false, error: "Could not find Gemini's file upload input." };
  }

  function insertPrompt(editor, promptText, keepExistingChip = false) {
    focusEditor(editor);
    if (editor.tagName === "TEXTAREA") {
      editor.value = keepExistingChip ? `${editor.value} ${promptText}`.trim() : promptText;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    try {
      if (!keepExistingChip) {
        document.execCommand("selectAll", false, null);
      }
      document.execCommand("insertText", false, keepExistingChip ? ` ${promptText}` : promptText);
    } catch {
      const text = keepExistingChip ? ` ${promptText}` : promptText;
      editor.appendChild(document.createTextNode(text));
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    }
  }

  function findSendButton() {
    return (
      document.querySelector('button[aria-label="Send message"]') ||
      document.querySelector("button.send-button.submit.gem-button") ||
      Array.from(document.querySelectorAll("button")).find((btn) => {
        if (!isVisible(btn) || btn.disabled) return false;
        const aria = cleanText(btn.getAttribute("aria-label") || "");
        return /^send( message)?$/i.test(aria) || btn.classList.contains("send-button");
      })
    );
  }

  function getModelResponses() {
    const nodes = Array.from(
      document.querySelectorAll(
        "message-content, model-response .model-response-text, model-response .markdown, [data-response-id]"
      )
    );
    return nodes
      .map((n) => (n.innerText || n.textContent || "").trim())
      .filter((t) => t.length > 0);
  }

  function extractLastResponseNode() {
    const nodes = Array.from(
      document.querySelectorAll(
        "message-content, model-response .model-response-text, model-response .markdown, [data-response-id]"
      )
    ).filter((n) => cleanText(n.innerText || n.textContent).length > 0);
    return nodes.length ? nodes[nodes.length - 1] : null;
  }

  function cleanOutreachReply(rawText, pdfFilename = "") {
    let text = String(rawText || "").replace(/\r\n/g, "\n").replace(/\u00A0/g, " ");
    if (!text.trim()) return "";

    // 1. Remove inline PDF citation chips (e.g. "Brijesh Mahala - Flipkart.pdf")
    const citationTerms = [];
    const basePdf = String(pdfFilename || "").split(/[\\/]/).pop().trim();
    if (basePdf) citationTerms.push(basePdf);
    for (const term of citationTerms) {
      const re = new RegExp(`[ \\t]*${escapeRegExp(term)}[ \\t]*`, "gi");
      text = text.replace(re, " ");
    }
    // Strip any leftover inline "<Name - Company>.pdf" citation chip lines/tokens (preserve newlines!)
    text = text.replace(/^[ \t]*[^\n]{1,120}\.pdf[ \t]*$/gim, "");
    text = text.replace(/(?<=[.!?,;: \t])[^\n]{2,100}\.pdf(?=[ \t]*$|[ \t])/gim, " ");

    // Normalize line whitespace while preserving paragraph breaks
    text = text
      .split("\n")
      .map((line) => line.replace(/[ \t]{2,}/g, " ").replace(/[ \t]+([.,!?;:])/g, "$1").trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    // 2. Strip metadata preamble (e.g. "Detected Persona: ... | Highlighted Details: ...")
    const lines = text.split("\n");
    const greetingRe = /^(?:hi|hello|hey|dear|good\s+(?:morning|afternoon|evening))\b/i;
    const metaLineRe =
      /^(?:\*{0,2})(?:detected\s+persona|persona|highlighted\s+details|target\s+persona|recipient\s+persona|profile\s+summary|key\s+highlights|context|tone|analysis|outreach\s+message|draft\s+message|message|referral\s+message)(?:\*{0,2})\s*:/i;

    let startIdx = 0;
    const greetingIdx = lines.findIndex((l) => greetingRe.test(l.trim()));
    if (greetingIdx > 0) {
      const before = lines.slice(0, greetingIdx).join("\n").trim();
      if (metaLineRe.test(before) || /\bdetected\s+persona\b/i.test(before) || /\bhighlighted\s+details\b/i.test(before) || before.includes("|")) {
        startIdx = greetingIdx;
      }
    }
    // Also strip leading metadata lines even if the message doesn't open with "Hi ..."
    while (startIdx < lines.length && (!lines[startIdx] || metaLineRe.test(lines[startIdx]))) {
      startIdx++;
    }
    text = lines.slice(startIdx).join("\n").trim();

    // Drop trailing horizontal rule + meta explanation if present
    text = text.replace(/\n\s*---+\s*\n[\s\S]*$/i, "").trim();

    // 3. Replace AI-tell long dashes (em-dash —, en-dash –, spaced --) with natural commas
    text = text
      .replace(/[ \t]*[—–][ \t]*/g, ", ")
      .replace(/[ \t]+--[ \t]+/g, ", ")
      .replace(/,[ \t]*,+/g, ", ")
      .replace(/([.!?])[ \t]*,/g, "$1")
      .replace(/,[ \t]*([.!?])/g, "$1")
      .replace(/^[ \t]*,[ \t]*/gm, "");

    // Strip raw Markdown formatting (LinkedIn DMs show ** and * literally!)
    text = text
      .replace(/\*\*([^\n*]+?)\*\*/g, "$1")
      .replace(/__([^\n_]+?)__/g, "$1")
      .replace(/(^|[\s(])\*([^*\n]+?)\*(?=$|[\s.,!?;:)])/g, "$1$2")
      .replace(/`([^`\n]+?)`/g, "$1");

    // Strip trailing AI assistant meta chatter lines (e.g. "Let me know if you want a shorter version!")
    const metaFooterRe =
      /^(?:let me know if you(?:'d| would)?\s+(?:like|want)|hope this helps|feel free to (?:adjust|tweak|edit|let me know)|would you like me to|want me to (?:shorten|tweak|adjust|rewrite)|note:|tip:|word count:|character count:|\(word count|\(\d+\s+words?\))/i;
    const cleanedLines = text.split("\n");
    while (cleanedLines.length > 1) {
      const tail = cleanedLines[cleanedLines.length - 1].trim();
      if (!tail || metaFooterRe.test(tail)) {
        cleanedLines.pop();
      } else {
        break;
      }
    }
    text = cleanedLines.join("\n").trim();

    // Normalize curly quotes/apostrophes to plain keyboard characters
    text = text
      .replace(/[’‘]/g, "'")
      .replace(/[“”]/g, '"');

    // Final whitespace cleanup (keep clean single blank line between paragraphs)
    return text
      .split("\n")
      .map((line) => line.replace(/[ \t]{2,}/g, " ").replace(/[ \t]+([.,!?;:])/g, "$1").trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function validateOutreachReply(text, targetName = "", targetCompany = "") {
    const warnings = [];
    const blockingIssues = [];
    const clean = String(text || "").trim();

    // 1. Unfilled placeholder tokens like [Your Name], [Job ID], [Company], <Role>
    const placeholderMatches = clean.match(/\[[A-Za-z][^\]\n]{1,40}\]/g) || [];
    const filteredPlaceholders = placeholderMatches.filter((m) => !/^\[(?:power bi|sql|excel)\]$/i.test(m));
    if (filteredPlaceholders.length > 0) {
      blockingIssues.push(`Unfilled placeholder(s) found: ${filteredPlaceholders.slice(0, 3).join(", ")}`);
    }

    // 2. First-name sanity check (prevents sending Brijesh's draft to Rahul!)
    const targetFirst = cleanText(targetName)
      .replace(/^(mr|ms|mrs|dr)\.?\s+/i, "")
      .split(/\s+/)[0] || "";
    if (targetFirst.length >= 2) {
      const greetMatch = clean.match(/^(?:hi|hello|hey|dear)\s+([A-Za-z][A-Za-z'-]{1,30})(?=[\s,!.:]|$)/i);
      if (greetMatch) {
        const greeted = greetMatch[1].toLowerCase();
        const expected = targetFirst.toLowerCase();
        if (greeted !== expected && !expected.startsWith(greeted) && !greeted.startsWith(expected)) {
          blockingIssues.push(
            `Greeting says "${greetMatch[1]}" instead of "${targetFirst}" (possible context bleed).`
          );
        }
      }
    }

    // 3. Company mismatch warning (soft warning since some teams use subsidiaries like Cleartrip/Myntra)
    const cleanComp = cleanText(targetCompany);
    if (cleanComp && cleanComp.length >= 3 && !new RegExp(escapeRegExp(cleanComp), "i").test(clean)) {
      warnings.push(`Draft does not mention "${cleanComp}".`);
    }

    // 4. Length check (short 3-4 line referral DMs convert best)
    if (clean.length > 650) {
      warnings.push(`Draft is ${clean.length} chars (>650) — consider trimming for higher reply rate.`);
    }

    // 5. Leftover raw Markdown check
    if (/\*\*|__/.test(clean)) {
      warnings.push("Leftover Markdown characters (** or __) detected.");
    }

    return { ok: blockingIssues.length === 0, warnings, blockingIssues };
  }

  function extractCleanReplyText(rawFallback, pdfFilename = "") {
    const node = extractLastResponseNode();
    let text = rawFallback || "";
    if (node) {
      const cloned = node.cloneNode(true);
      const citationSelectors = [
        "source-footnote",
        "sources-carousel-inline",
        "sources-carousel",
        "source-inline-chip",
        "source-inline-chips",
        "[class*='citation' i]",
        "[class*='source-chip' i]",
        "[class*='source-footnote' i]",
        "[data-test-id*='citation' i]",
        "[data-test-id*='source-chip' i]"
      ];
      const basePdfLower = String(pdfFilename || "").split(/[\\/]/).pop().trim().toLowerCase();
      // Remove citation chip texts from rawFallback while preserving live innerText paragraph breaks
      if (node.innerText) {
        text = node.innerText;
        for (const sel of citationSelectors) {
          for (const chip of Array.from(node.querySelectorAll(sel))) {
            const chipText = cleanText(chip.innerText || chip.textContent);
            if (chipText && chipText.length <= 140) {
              text = text.replace(new RegExp(`[ \\t]*${escapeRegExp(chipText)}[ \\t]*`, "g"), " ");
            }
          }
        }
        // Also strip inline chip buttons/spans matching the uploaded PDF name
        if (basePdfLower) {
          for (const el of Array.from(node.querySelectorAll("button, a, span"))) {
            const t = cleanText(el.innerText || el.textContent).toLowerCase();
            if (t === basePdfLower) {
              text = text.replace(new RegExp(`[ \\t]*${escapeRegExp(cleanText(el.innerText || el.textContent))}[ \\t]*`, "gi"), " ");
            }
          }
        }
      } else {
        for (const sel of citationSelectors) {
          for (const chip of Array.from(cloned.querySelectorAll(sel))) {
            chip.remove && chip.remove();
          }
        }
        text = cloned.textContent || rawFallback || "";
      }
    }
    return cleanOutreachReply(text, pdfFilename);
  }

  function isGenerating() {
    const stopBtn = Array.from(document.querySelectorAll("button")).find((btn) => {
      if (!isVisible(btn)) return false;
      const aria = cleanText(btn.getAttribute("aria-label") || "");
      const testId = cleanText(btn.getAttribute("data-test-id") || "");
      if (/stop/i.test(testId) && !/notification/i.test(testId)) return true;
      return /^stop$/i.test(aria) || /stop (response|generating|answering|streaming|thinking)\b/i.test(aria);
    });
    return Boolean(stopBtn);
  }

  function isThinkingPlaceholder(text) {
    return /^(thinking|analyzing|generating|working|searching|drafting|reading)\.{0,3}$/i.test(cleanText(text));
  }

  async function waitForReply(initialCount, timeoutMs = 150000, initialLastText = "") {
    const start = Date.now();
    let lastText = "";
    let stableTicks = 0;

    while (Date.now() - start < timeoutMs) {
      await sleep(1000);
      const responses = getModelResponses();
      const latest = responses.length ? responses[responses.length - 1] : "";
      const isNewResponse =
        responses.length > initialCount ||
        (responses.length > 0 && initialLastText && latest !== initialLastText);
      if (!isNewResponse || !latest) continue;
      if (isThinkingPlaceholder(latest)) {
        stableTicks = 0;
        continue;
      }

      if (latest === lastText && !isGenerating()) {
        stableTicks++;
        if (stableTicks >= 3) {
          return { ok: true, text: latest };
        }
      } else {
        lastText = latest;
        stableTicks = 0;
      }
    }

    if (lastText && !isThinkingPlaceholder(lastText)) {
      return { ok: true, text: lastText, partial: true };
    }
    return { ok: false, error: "Timed out waiting for Gemini's response." };
  }

  async function generateFromPdf(payload) {
    const block = detectLoginOrBlock();
    if (block) return { ok: false, blocked: true, error: block };

    const {
      pdfBase64,
      pdfFilename,
      gemName,
      promptText,
      company,
      chatTitleOverride,
      forceNewChat,
      targetName,
      notebookName,
      notebookUrl,
      modelName,
      thinkingLevel
    } = payload || {};
    if (!pdfBase64) {
      return { ok: false, error: "No PDF data received for Gemini." };
    }

    const targetNotebook = cleanText(notebookName || "Referrals !");
    const targetNotebookUrl = cleanText(notebookUrl || "");
    const targetCompany = cleanText(company || "");
    const desiredChatTitle = cleanText(chatTitleOverride || targetCompany);
    const targetModel = cleanText(modelName || "Neon");
    const targetThinking = cleanText(thinkingLevel || "High");
    const targetSkill = cleanText(gemName || "linkedin-outreach-drafter");

    const editorInitial = await waitForEditor(20000);
    if (!editorInitial) {
      return { ok: false, error: "Gemini prompt box did not load in time." };
    }

    // 1. Ensure we are inside the target Notebook ("Referrals !")
    const nbStatus = await ensureNotebook(targetNotebook, targetNotebookUrl);
    if (!nbStatus.ok) {
      return { ok: false, error: nbStatus.error };
    }

    // 2. Open existing numbered chat (e.g. "Flipkart #1") or create a brand-new numbered chat on notebook home
    const chatStatus = await openOrCreateCompanyChat(desiredChatTitle, targetNotebook, targetNotebookUrl, {
      forceNewChat: Boolean(forceNewChat),
      exactTitle: Boolean(chatTitleOverride)
    });
    if (!chatStatus.ok) {
      return { ok: false, error: chatStatus.error };
    }

    const editor = (await waitForEditor(12000)) || findEditor();
    if (!editor) {
      return { ok: false, error: "Gemini prompt box did not load after opening the company chat." };
    }

    // 3. Always ensure Model = Neon and Thinking Level = High (after switching chats, since chats can retain prior models)
    const modelStatus = await ensureModelAndThinkingLevel(targetModel, targetThinking);
    if (!modelStatus.ok) {
      return { ok: false, error: modelStatus.error };
    }

    // Snapshot existing responses so reusing an existing company chat never grabs a stale reply
    await waitForResponsesToSettle(4000);
    const existingResponses = getModelResponses();
    const beforeCount = existingResponses.length;
    const initialLastText = existingResponses.length ? existingResponses[existingResponses.length - 1] : "";

    // 4. Upload the LinkedIn Profile PDF
    const file = base64ToFile(pdfBase64, pdfFilename || "Profile.pdf", "application/pdf");
    const uploadStatus = await uploadPdfFile(file);
    if (!uploadStatus.uploaded) {
      return {
        ok: false,
        needsManual: true,
        error: uploadStatus.error || "Could not auto-upload PDF to Gemini."
      };
    }

    // Give Gemini a moment to finish parsing/attaching the PDF chip
    await sleep(2200);

    // 5. Invoke the real Gemini Skill chip via @-mention menu (verified on live DOM)
    const activeEditor = findEditor() || editor;
    const gemStatus = await invokeSkillViaAtMention(activeEditor, targetSkill);

    if (targetSkill && !gemStatus.selected) {
      return {
        ok: false,
        needsManual: true,
        error: gemStatus.reason || `Could not attach skill chip "@${targetSkill}" from Gemini's @ menu.`
      };
    }

    const textToSend = cleanText(promptText);
    const promptEditor = findEditor() || activeEditor;

    // Respect an empty prompt box: only insert text when the user provided a prompt
    // (when empty, Gemini receives only the uploaded PDF + @skill chip).
    if (textToSend) {
      insertPrompt(promptEditor, textToSend, Boolean(gemStatus.selected));
      await sleep(600);
    } else {
      await sleep(500);
    }

    const sendBtn = findSendButton();
    if (sendBtn) {
      sendBtn.click();
    } else {
      // Fallback: Enter key
      promptEditor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
    }

    const reply = await waitForReply(beforeCount, 150000, initialLastText);
    let validation = { ok: true, warnings: [], blockingIssues: [] };
    if (reply.ok && reply.text) {
      const cleaned = extractCleanReplyText(reply.text, pdfFilename);
      if (cleaned) {
        reply.text = cleaned;
      }
      validation = validateOutreachReply(reply.text, targetName || "", targetCompany);
    }

    // 6. Best-effort rename of newly created chat to its numbered company title (e.g. "Flipkart #1")
    let renameNote = "";
    if (reply.ok && chatStatus.created && desiredChatTitle) {
      const renameRes = await tryRenameCurrentChat(desiredChatTitle);
      if (!renameRes.renamed) {
        renameNote = renameRes.reason || "";
      }
    }

    return {
      ...reply,
      notebook: targetNotebook,
      chatCreated: Boolean(chatStatus.created),
      chatTitle: chatStatus.title || desiredChatTitle,
      modelConfirmed: `${targetModel} ${targetThinking}`,
      renameNote,
      gemSelected: gemStatus.selected,
      gemNote: gemStatus.reason || "",
      validation
    };
  }

  async function runSelfCheck(payload) {
    const steps = { login: false, notebook: false, model: false, skill: false };
    const block = detectLoginOrBlock();
    if (block) {
      return { ok: false, blocked: true, steps, error: block };
    }
    steps.login = true;

    const targetNotebook = cleanText((payload && payload.notebookName) || "Referrals !");
    const targetNotebookUrl = cleanText((payload && payload.notebookUrl) || "");
    const targetModel = cleanText((payload && payload.modelName) || "Neon");
    const targetThinking = cleanText((payload && payload.thinkingLevel) || "High");
    const targetSkill = cleanText((payload && payload.gemName) || "linkedin-outreach-drafter");

    const editorInitial = await waitForEditor(20000);
    if (!editorInitial) {
      return { ok: false, steps, error: "Gemini prompt box did not load in time." };
    }

    const nbStatus = await ensureNotebook(targetNotebook, targetNotebookUrl);
    if (!nbStatus.ok) {
      return { ok: false, steps, error: nbStatus.error };
    }
    steps.notebook = true;

    const modelStatus = await ensureModelAndThinkingLevel(targetModel, targetThinking);
    if (!modelStatus.ok) {
      return { ok: false, steps, error: modelStatus.error };
    }
    steps.model = true;

    const activeEditor = findEditor() || editorInitial;
    const gemStatus = await invokeSkillViaAtMention(activeEditor, targetSkill);
    if (!gemStatus.selected) {
      return { ok: false, steps, error: gemStatus.reason || `Could not attach "@${targetSkill}" chip.` };
    }
    steps.skill = true;

    // Clean up test chip so the notebook editor is left spotless (never clicks Send!)
    try {
      const cleanupEditor = findEditor() || activeEditor;
      focusEditor(cleanupEditor);
      document.execCommand("selectAll", false, null);
      document.execCommand("delete", false, null);
    } catch {}

    return {
      ok: true,
      steps,
      message: `Verified: ${targetNotebook} • ${targetModel} ${targetThinking} • @${targetSkill} chip OK!`
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;

    if (msg.type === "GEMINI_PING") {
      sendResponse({ ok: true, url: location.href });
      return;
    }

    if (msg.type === "GEMINI_GENERATE_FROM_PDF") {
      generateFromPdf(msg)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (msg.type === "GEMINI_DELETE_CURRENT_CHAT") {
      tryDeleteCurrentChat(msg.expectedTitle || "")
        .then(sendResponse)
        .catch((err) => sendResponse({ deleted: false, reason: err.message }));
      return true;
    }

    if (msg.type === "GEMINI_SELF_CHECK") {
      runSelfCheck(msg)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }
  });
})();
