(() => {
  if (window.__LRC_LINKEDIN_DM_LOADED__) return;
  window.__LRC_LINKEDIN_DM_LOADED__ = true;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function cleanText(text) {
    return String(text || "")
      .replace(/\s+/g, " ")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .trim();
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

  function detectBlocker() {
    const url = location.href || "";
    if (/\/(checkpoint|challenge|uas\/login|authwall)/i.test(url)) {
      return "LinkedIn asked for login or security verification. Please complete it manually in this tab.";
    }
    const bodyText = cleanText(document.body && document.body.innerText).slice(0, 3000);
    if (/verify (that )?you('re| are) (a )?human|security verification|quick verification|let's do a quick security check/i.test(bodyText)) {
      return "LinkedIn displayed a human verification check. Please solve it manually and retry.";
    }
    if (/you('ve| have) reached the (weekly|monthly) (invitation|commercial|limit)|unusual activity/i.test(bodyText)) {
      return "LinkedIn displayed a limit or unusual-activity warning. Stopping immediately.";
    }
    return null;
  }

  function getTopCard() {
    return (
      document.querySelector("section.artdeco-card") ||
      document.querySelector('main section[data-view-name*="profile"]') ||
      document.querySelector("main section") ||
      document.querySelector("main") ||
      document.body
    );
  }

  function findTopCardMessageLink() {
    const card = getTopCard();
    const candidates = Array.from(
      card.querySelectorAll('a[href*="/messaging/"], a[role="button"], button')
    );
    // Prefer exact "Message" link without sidebar aria-label ("Message <Name>")
    const exactPrimary = candidates.find((el) => {
      if (!isVisible(el)) return false;
      const txt = cleanText(el.innerText || el.textContent || "");
      const aria = cleanText(el.getAttribute("aria-label") || "");
      return /^message$/i.test(txt) && !aria;
    });
    if (exactPrimary) return exactPrimary;

    // Fallback: any visible /messaging/ link in the upper viewport
    const upper = Array.from(document.querySelectorAll('main a[href*="/messaging/"], main button'));
    return (
      upper.find((el) => {
        if (!isVisible(el)) return false;
        const r = el.getBoundingClientRect();
        if (r.top > 900) return false;
        const txt = cleanText(el.innerText || el.textContent || "");
        return /^message$/i.test(txt);
      }) || null
    );
  }

  function findTopCardButton(regex, ariaRegex) {
    const card = getTopCard();
    const buttons = Array.from(card.querySelectorAll("button, a[role='button'], a[href*='/messaging/']"));
    for (const btn of buttons) {
      if (!isVisible(btn)) continue;
      const aria = cleanText(btn.getAttribute("aria-label") || "");
      const txt = cleanText(btn.innerText || btn.textContent || "");
      if (ariaRegex && ariaRegex.test(aria)) return btn;
      if (regex && regex.test(txt)) return btn;
    }
    // Fallback to document-wide visible buttons in the upper half of the viewport
    const all = Array.from(document.querySelectorAll("main button, main a[role='button'], main a[href*='/messaging/']"));
    for (const btn of all) {
      if (!isVisible(btn)) continue;
      const r = btn.getBoundingClientRect();
      if (r.top > 900) continue;
      const aria = cleanText(btn.getAttribute("aria-label") || "");
      const txt = cleanText(btn.innerText || btn.textContent || "");
      if (ariaRegex && ariaRegex.test(aria)) return btn;
      if (regex && regex.test(txt)) return btn;
    }
    return null;
  }

  function base64ToFile(base64, filename, mimeType) {
    const clean = String(base64 || "").replace(/^data:[^;]+;base64,/, "");
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new File([bytes], filename || "Resume.pdf", {
      type: mimeType || "application/pdf"
    });
  }

  function showBanner(text, kind = "info") {
    const existing = document.getElementById("lrc-dm-banner");
    if (existing) existing.remove();
    const banner = document.createElement("div");
    banner.id = "lrc-dm-banner";
    const bg = kind === "error" ? "#b91c1c" : kind === "ok" ? "#15803d" : "#0a66c2";
    banner.style.cssText = [
      "position:fixed",
      "top:16px",
      "right:16px",
      "z-index:2147483647",
      `background:${bg}`,
      "color:#fff",
      "padding:12px 16px",
      "border-radius:10px",
      "box-shadow:0 8px 28px rgba(0,0,0,0.28)",
      "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif",
      "font-size:13px",
      "line-height:1.4",
      "max-width:340px",
      "display:flex",
      "gap:10px",
      "align-items:flex-start"
    ].join(";");

    const msg = document.createElement("div");
    msg.textContent = text;
    msg.style.flex = "1";

    const close = document.createElement("button");
    close.textContent = "×";
    close.setAttribute("aria-label", "Dismiss");
    close.style.cssText = "background:none;border:none;color:#fff;font-size:18px;line-height:1;cursor:pointer;padding:0 2px;";
    close.onclick = () => banner.remove();

    banner.appendChild(msg);
    banner.appendChild(close);
    document.body.appendChild(banner);
  }

  async function saveProfilePdf() {
    const blocker = detectBlocker();
    if (blocker) return { ok: false, blocked: true, error: blocker };

    // Wait briefly for top-card actions to hydrate
    let moreBtn = null;
    for (let i = 0; i < 8; i++) {
      moreBtn = findTopCardButton(/^more$/i, /^more actions$/i);
      if (moreBtn) break;
      await sleep(700);
    }

    if (!moreBtn) {
      return { ok: false, error: "Could not find the 'More' button on this LinkedIn profile." };
    }

    moreBtn.scrollIntoView({ behavior: "instant", block: "center" });
    await sleep(250);
    // Avoid accidentally closing the menu if it's already expanded
    if (moreBtn.getAttribute("aria-expanded") !== "true") {
      moreBtn.click();
    }
    await sleep(600);

    // Find "Save to PDF" inside the opened dropdown menu
    // Live LinkedIn DOM: <div role="menuitem" tabindex="0"><svg id="arrow-tray-down-outline-medium">...</svg><p>Save to PDF</p></div>
    let saveItem = null;
    for (let i = 0; i < 6; i++) {
      const items = Array.from(
        document.querySelectorAll(
          '[role="menuitem"], [role="menu"] [role="menuitem"], .artdeco-dropdown__content [role="button"], .artdeco-dropdown__content li, .artdeco-dropdown__content div[tabindex]'
        )
      );
      saveItem =
        items.find((el) => isVisible(el) && /\bsave to pdf\b/i.test(cleanText(el.innerText || el.textContent))) ||
        items.find((el) => isVisible(el) && Boolean(el.querySelector("#arrow-tray-down-outline-medium")));
      if (saveItem) break;
      await sleep(400);
    }

    if (!saveItem) {
      // Close menu cleanly
      document.body.click();
      return {
        ok: false,
        error: "Could not find 'Save to PDF' inside the More menu. LinkedIn may have changed its layout or limited PDF saves."
      };
    }

    saveItem.click();
    showBanner("Downloading LinkedIn profile PDF…", "info");
    return { ok: true };
  }

  const COMPOSER_CONTAINER_SELECTORS =
    '[role="dialog"][aria-label="Messaging"], [role="dialog"][aria-label*="Message" i], .msg-overlay-conversation-bubble, .msg-convo-wrapper, .msg-thread, .msg-form, .scaffold-layout__detail';

  function findComposerBubbleForEditor(editor, fallbackContainer = null) {
    return (
      editor.closest('[role="dialog"][aria-label="Messaging"]') ||
      editor.closest('[role="dialog"][aria-label*="Message" i]') ||
      editor.closest(".msg-overlay-conversation-bubble") ||
      editor.closest(".msg-convo-wrapper") ||
      editor.closest(".msg-thread") ||
      editor.closest(".scaffold-layout__detail") ||
      editor.closest(".msg-form") ||
      fallbackContainer ||
      document
    );
  }

  function listVisibleComposerBubbles() {
    const bubbles = new Set();
    for (const c of Array.from(document.querySelectorAll(COMPOSER_CONTAINER_SELECTORS))) {
      if (!isVisible(c)) continue;
      const owner =
        c.closest('[role="dialog"][aria-label="Messaging"]') ||
        c.closest('[role="dialog"][aria-label*="Message" i]') ||
        c.closest(".msg-overlay-conversation-bubble") ||
        c.closest(".msg-convo-wrapper") ||
        c.closest(".msg-thread") ||
        c.closest(".scaffold-layout__detail") ||
        c;
      bubbles.add(owner);
    }
    return bubbles;
  }

  function findMessageComposer(targetName = "", opts = {}) {
    const excludeBubbles = opts.excludeBubbles instanceof Set ? opts.excludeBubbles : null;
    const requireTargetOrNew = Boolean(opts.requireTargetOrNew);
    const editorSelectors = [
      '.msg-form__contenteditable[contenteditable="true"]',
      'div[role="textbox"][contenteditable="true"][aria-label*="Write a message" i]',
      'div[contenteditable="true"][aria-label*="Write a message" i]',
      'div[contenteditable="true"][data-placeholder*="Write a message" i]',
      'div[contenteditable="true"][aria-placeholder*="Write a message" i]',
      'div[role="textbox"][contenteditable="true"]',
      'textarea[placeholder*="Write a message" i]'
    ];

    const findVisibleEditorIn = (root) => {
      for (const sel of editorSelectors) {
        const matches = Array.from(root.querySelectorAll(sel)).filter(
          (el) => isVisible(el) && !(el.closest && el.closest(".scaffold-layout__list"))
        );
        if (matches.length) return matches[matches.length - 1];
      }
      return null;
    };

    const containers = Array.from(document.querySelectorAll(COMPOSER_CONTAINER_SELECTORS)).filter(
      (c) => isVisible(c) && !(c.closest && c.closest(".scaffold-layout__list"))
    );
    const normTarget = cleanText(targetName).toLowerCase();

    let chosenEditor = null;
    let chosenContainer = null;
    let matchedTarget = false;

    if (normTarget && containers.length > 0) {
      for (const c of containers) {
        const ed = findVisibleEditorIn(c);
        if (!ed) continue;
        const headerText = cleanText(c.innerText || c.textContent || "").toLowerCase();
        if (headerText.includes(normTarget)) {
          chosenEditor = ed;
          chosenContainer = c;
          matchedTarget = true;
          break;
        }
      }
    }

    // Next, prefer a newly opened container that wasn't already open before clicking Message
    if (!chosenEditor && excludeBubbles && containers.length > 0) {
      for (let i = containers.length - 1; i >= 0; i--) {
        const ed = findVisibleEditorIn(containers[i]);
        if (!ed) continue;
        const owner = findComposerBubbleForEditor(ed, containers[i]);
        if (!excludeBubbles.has(owner)) {
          chosenEditor = ed;
          chosenContainer = containers[i];
          break;
        }
      }
    }

    if (!chosenEditor && !requireTargetOrNew && containers.length > 0) {
      for (let i = containers.length - 1; i >= 0; i--) {
        const ed = findVisibleEditorIn(containers[i]);
        if (ed) {
          chosenEditor = ed;
          chosenContainer = containers[i];
          break;
        }
      }
    }

    if (!chosenEditor && !requireTargetOrNew) {
      chosenEditor = findVisibleEditorIn(document);
    }
    if (!chosenEditor) return null;

    const bubble = findComposerBubbleForEditor(chosenEditor, chosenContainer);
    if (requireTargetOrNew && !matchedTarget && excludeBubbles && excludeBubbles.has(bubble)) {
      return null;
    }

    return { editor: chosenEditor, bubble, matchedTarget };
  }

  function editorHasText(editor, expectedText) {
    const rawActual = editor.tagName === "TEXTAREA" ? editor.value : (editor.innerText || editor.textContent || "");
    const actual = cleanText(rawActual).toLowerCase();
    const lines = String(expectedText || "")
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((l) => cleanText(l).toLowerCase())
      .filter(Boolean);
    if (!lines.length) return true;
    const targetFlat = cleanText(expectedText).toLowerCase();
    const probe = lines[0].slice(0, Math.min(24, lines[0].length));
    return actual.includes(probe) && actual.length >= Math.floor(targetFlat.length * 0.5);
  }

  function focusAndClearEditor(editor) {
    try {
      editor.click();
    } catch {}
    editor.focus();
    if (editor.tagName === "TEXTAREA") {
      editor.value = "";
      return;
    }
    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      sel.removeAllRanges();
      sel.addRange(range);
      document.execCommand("delete", false, null);
    } catch {}
  }

  function fireEditorEvents(editor, text, includeSyntheticInput = false) {
    if (includeSyntheticInput) {
      try {
        editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
      } catch {
        editor.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } else {
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    }
    editor.dispatchEvent(new Event("change", { bubbles: true }));
    editor.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "a" }));
  }

  async function insertTextIntoEditor(editor, text) {
    const normalizedText = String(text || "").replace(/\r\n/g, "\n").trim();
    if (!normalizedText) return { ok: true, method: "empty" };

    if (editor.tagName === "TEXTAREA") {
      editor.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      if (setter) setter.call(editor, normalizedText);
      else editor.value = normalizedText;
      fireEditorEvents(editor, normalizedText);
      await sleep(250);
      return { ok: editorHasText(editor, normalizedText), method: "textarea" };
    }

    // Method 1: execCommand line-by-line (preserves paragraphs & notifies contenteditable listeners)
    focusAndClearEditor(editor);
    const lines = normalizedText.split("\n");
    try {
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].length > 0) {
          document.execCommand("insertText", false, lines[i]);
        }
        if (i < lines.length - 1) {
          const broke = document.execCommand("insertParagraph", false, null);
          if (!broke) document.execCommand("insertLineBreak", false, null);
        }
      }
      fireEditorEvents(editor, normalizedText);
    } catch {}
    await sleep(300);
    if (editorHasText(editor, normalizedText)) {
      return { ok: true, method: "execCommand_lines" };
    }

    // Method 2: synthetic paste event with plain text
    focusAndClearEditor(editor);
    try {
      const dt = new DataTransfer();
      dt.setData("text/plain", normalizedText);
      const pasteEvent = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: dt
      });
      editor.dispatchEvent(pasteEvent);
      fireEditorEvents(editor, normalizedText);
    } catch {}
    await sleep(300);
    if (editorHasText(editor, normalizedText)) {
      return { ok: true, method: "paste_event" };
    }

    // Method 3: DOM <p> paragraphs fallback + input/change events
    editor.focus();
    editor.innerHTML = "";
    for (const line of lines) {
      const p = document.createElement("p");
      if (line.length > 0) {
        p.textContent = line;
      } else {
        p.appendChild(document.createElement("br"));
      }
      editor.appendChild(p);
    }
    fireEditorEvents(editor, normalizedText, true);
    await sleep(350);
    return { ok: editorHasText(editor, normalizedText), method: "dom_paragraphs" };
  }

  function isImageOnlyInput(input) {
    const accept = cleanText(input.getAttribute("accept") || "").toLowerCase();
    if (!accept) return false;
    return /image\//i.test(accept) && !/(pdf|msword|officedocument|application\/|\*\/\*|\.doc)/i.test(accept);
  }

  function isDocumentPreferredInput(input) {
    const accept = cleanText(input.getAttribute("accept") || "").toLowerCase();
    if (!accept) return false;
    return /(pdf|msword|officedocument|application\/|\.doc)/i.test(accept);
  }

  function findDocumentFileInput(bubble) {
    const roots = [];
    const pushRoot = (el) => {
      if (el && !roots.includes(el)) roots.push(el);
    };
    pushRoot(bubble);
    pushRoot(bubble && bubble.querySelector && bubble.querySelector(".msg-form"));
    pushRoot(bubble && bubble.closest && bubble.closest('[role="dialog"][aria-label="Messaging"]'));
    pushRoot(bubble && bubble.closest && bubble.closest('[role="dialog"][aria-label*="Message" i]'));
    pushRoot(bubble && bubble.closest && bubble.closest(".msg-overlay-conversation-bubble"));
    pushRoot(bubble && bubble.closest && bubble.closest(".msg-convo-wrapper"));
    pushRoot(bubble && bubble.closest && bubble.closest(".msg-thread"));
    pushRoot(bubble && bubble.closest && bubble.closest(".scaffold-layout__detail"));
    // Never leak outside an explicit messaging dialog/bubble onto the profile page's own file inputs
    if (!bubble || bubble === document) {
      pushRoot(document.querySelector(".scaffold-layout__detail"));
      pushRoot(document.querySelector("main"));
      pushRoot(document);
    }

    for (const root of roots) {
      // 1. Input directly paired with the "Attach a file" (paperclip) button
      const attachFileBtn = root.querySelector(
        'button[aria-label*="Attach a file" i], button[title*="Attach a file" i], button[aria-label*="Attach document" i]'
      );
      if (attachFileBtn) {
        const wraps = [
          attachFileBtn.closest(".msg-form__footer-action"),
          attachFileBtn.parentElement,
          attachFileBtn.parentElement && attachFileBtn.parentElement.parentElement
        ];
        for (const wrap of wraps) {
          if (!wrap) continue;
          const scoped = Array.from(wrap.querySelectorAll('input[type="file"]')).filter((inp) => !isImageOnlyInput(inp));
          if (scoped.length) return scoped[0];
        }
      }

      // 2. Inputs explicitly accepting documents/PDF
      const allInputs = Array.from(root.querySelectorAll('input[type="file"]'));
      const docInputs = allInputs.filter(isDocumentPreferredInput);
      if (docInputs.length) return docInputs[0];

      // 3. Non-image inputs (if multiple, last one matches the paperclip slot to the right of image icon)
      const nonImage = allInputs.filter((inp) => !isImageOnlyInput(inp));
      if (nonImage.length) {
        return nonImage[nonImage.length - 1];
      }
    }
    return null;
  }

  const ATTACHMENT_PREVIEW_SELECTOR =
    '.msg-form__attachment, .msg-form__attachment-preview, .msg-form__attachment-list > *, [data-test-msg-attachment], [class*="attachment-preview" i], [class*="file-attachment" i], button[aria-label*="Remove attachment" i], button[aria-label*="Delete attachment" i], button[aria-label*="Remove file" i]';

  function isInMessageHistoryOrEditor(el) {
    if (!el || !el.closest) return false;
    return Boolean(
      el.closest('.msg-form__contenteditable, [contenteditable="true"], .msg-s-message-list, .msg-s-event-listitem, .msg-s-message-group')
    );
  }

  function getAttachmentScope(bubble) {
    return (
      (bubble && bubble.closest && bubble.closest('[role="dialog"][aria-label="Messaging"], [role="dialog"][aria-label*="Message" i], .msg-overlay-conversation-bubble, .msg-convo-wrapper, .msg-thread, .scaffold-layout__detail')) ||
      bubble ||
      document
    );
  }

  function getVisibleAttachmentPreviews(scope) {
    return Array.from(scope.querySelectorAll(ATTACHMENT_PREVIEW_SELECTOR)).filter(
      (el) => isVisible(el) && !isInMessageHistoryOrEditor(el)
    );
  }

  function getVisibleFilenameMatches(scope, resumeFilename) {
    const fullNameLower = cleanText(resumeFilename || "").toLowerCase();
    if (!fullNameLower) return [];
    return Array.from(scope.querySelectorAll("span, div, p, a, li")).filter((el) => {
      if (!isVisible(el) || isInMessageHistoryOrEditor(el)) return false;
      const txt = cleanText(el.innerText || el.textContent || "").toLowerCase();
      return txt.includes(fullNameLower) && txt.length <= fullNameLower.length + 40;
    });
  }

  function hasAttachmentPreview(bubble, resumeFilename, prevCount, prevNameCount = 0) {
    const scope = getAttachmentScope(bubble);
    const previewEls = getVisibleAttachmentPreviews(scope);
    if (previewEls.length > prevCount) return true;

    const fullNameLower = cleanText(resumeFilename || "").toLowerCase();
    if (fullNameLower) {
      if (previewEls.some((el) => cleanText(el.innerText || el.textContent || "").toLowerCase().includes(fullNameLower))) {
        return true;
      }
      // Require NEW filename elements outside the editor AND outside past sent messages
      const matches = getVisibleFilenameMatches(scope, resumeFilename);
      if (matches.length > prevNameCount) return true;
    }
    return false;
  }

  async function attachResumeToBubble(bubble, resumeBase64, resumeFilename) {
    if (!resumeBase64) return { attached: false, reason: "no_resume" };

    const safeName = resumeFilename || "Resume.pdf";
    const file = base64ToFile(resumeBase64, safeName, "application/pdf");
    let fileInput = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      fileInput = findDocumentFileInput(bubble);
      if (fileInput) break;
      await sleep(300);
    }
    if (!fileInput) {
      return { attached: false, reason: "file_input_not_found" };
    }

    const scope = getAttachmentScope(bubble);
    const prevPreviewCount = getVisibleAttachmentPreviews(scope).length;
    const prevNameCount = getVisibleFilenameMatches(scope, safeName).length;

    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event("input", { bubbles: true }));
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    } catch (err) {
      return { attached: false, reason: err.message || "assign_failed" };
    }

    // Poll for LinkedIn to render a new attachment preview chip
    let previewFound = false;
    for (let i = 0; i < 10; i++) {
      await sleep(400);
      if (hasAttachmentPreview(bubble, safeName, prevPreviewCount, prevNameCount)) {
        previewFound = true;
        break;
      }
    }

    const inputRetained = Boolean(fileInput.files && fileInput.files.length > 0);
    if (!previewFound) {
      return {
        attached: false,
        verifiedPreview: false,
        fileInputAssigned: inputRetained,
        reason: inputRetained ? "preview_not_detected" : "input_rejected_file"
      };
    }
    return {
      attached: true,
      verifiedPreview: true,
      fileInputAssigned: inputRetained,
      reason: "preview_verified"
    };
  }

  const watchedSendScopes = new WeakSet();
  let activeSendWatch = null;

  function findSendButtonInScope(scope) {
    return (
      scope.querySelector("button.msg-form__send-button") ||
      Array.from(scope.querySelectorAll('button[type="submit"], button')).find(
        (b) => isVisible(b) && /^send$/i.test(cleanText(b.innerText || b.textContent))
      ) ||
      null
    );
  }

  function isSendButtonEnabled(bubble) {
    const scope = getAttachmentScope(bubble);
    const btn = findSendButtonInScope(scope);
    if (!btn) return null;
    return !btn.disabled && btn.getAttribute("aria-disabled") !== "true";
  }

  function armAutoMarkSent(composer, payload) {
    const profileUrl = payload && payload.profileUrl ? String(payload.profileUrl) : "";
    if (!profileUrl) return;
    const scope = getAttachmentScope(composer.bubble);
    const messageSample = cleanText(payload.message || "").slice(0, 36).toLowerCase();
    const listEl = scope.querySelector(".msg-s-message-list");
    const initialHistoryLen = listEl ? (listEl.innerText || "").length : 0;

    activeSendWatch = {
      profileUrl,
      appsScriptUrl: payload.appsScriptUrl || "",
      draftMessage: payload.message || "",
      profilePdf: payload.profilePdf || "",
      targetName: payload.targetName || "",
      bubble: composer.bubble,
      editor: composer.editor,
      messageSample,
      initialHistoryLen,
      triggered: false
    };

    if (watchedSendScopes.has(scope)) return;
    watchedSendScopes.add(scope);

    const verifyAndMarkSent = async () => {
      const watch = activeSendWatch;
      if (!watch || watch.triggered) return;
      watch.triggered = true;

      let sentConfirmed = false;
      for (let i = 0; i < 8; i++) {
        await sleep(350);
        const curText = cleanText(watch.editor ? (watch.editor.innerText || watch.editor.textContent || "") : "");
        const curList = getAttachmentScope(watch.bubble).querySelector(".msg-s-message-list");
        const curHistoryText = curList ? (curList.innerText || "").toLowerCase() : "";
        const editorCleared = curText.length === 0;
        const historyGrew =
          curHistoryText.length > watch.initialHistoryLen + 10 ||
          (watch.messageSample.length >= 10 && curHistoryText.includes(watch.messageSample) && editorCleared);
        if (editorCleared || historyGrew) {
          sentConfirmed = true;
          break;
        }
      }

      if (!sentConfirmed) {
        watch.triggered = false;
        return;
      }

      activeSendWatch = null;
      try {
        chrome.runtime.sendMessage({
          type: "AUTO_MARK_SENT",
          profileUrl: watch.profileUrl,
          appsScriptUrl: watch.appsScriptUrl,
          draftMessage: watch.draftMessage,
          profilePdf: watch.profilePdf,
          dmSentAt: new Date().toISOString(),
          name: watch.targetName
        });
      } catch {}
      showBanner(`Sent to ${watch.targetName || "contact"}! Marked Sent in Google Sheet ✓`, "ok");
    };

    scope.addEventListener(
      "click",
      (ev) => {
        if (!activeSendWatch || activeSendWatch.triggered) return;
        const target = ev.target && ev.target.closest ? ev.target.closest("button") : null;
        if (!target) return;
        const isSendBtn =
          target.classList.contains("msg-form__send-button") ||
          /^send$/i.test(cleanText(target.innerText || target.textContent));
        if (isSendBtn && !target.disabled && target.getAttribute("aria-disabled") !== "true") {
          verifyAndMarkSent();
        }
      },
      true
    );

    scope.addEventListener(
      "keydown",
      (ev) => {
        if (!activeSendWatch || activeSendWatch.triggered) return;
        if (ev.key === "Enter" && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey) {
          const curText = cleanText(activeSendWatch.editor ? (activeSendWatch.editor.innerText || activeSendWatch.editor.textContent || "") : "");
          if (curText.length > 0 && findSendButtonInScope(scope)) {
            verifyAndMarkSent();
          }
        }
      },
      true
    );
  }

  async function fillOpenComposer(payload) {
    const blocker = detectBlocker();
    if (blocker) return { ok: false, blocked: true, error: blocker };

    const { message, resumeBase64, resumeFilename, targetName } = payload || {};

    let composer = null;
    for (let i = 0; i < 24; i++) {
      composer = findMessageComposer(targetName || "");
      if (composer) break;
      await sleep(500);
    }

    if (!composer) {
      return { ok: false, error: "Message compose box did not load on this page." };
    }

    // On /messaging/compose/, give the recipient pill a brief moment to hydrate
    if (targetName && !composer.matchedTarget && /\/messaging\//i.test(location.pathname || "")) {
      for (let i = 0; i < 6; i++) {
        await sleep(450);
        const refreshed = findMessageComposer(targetName);
        if (refreshed) composer = refreshed;
        if (composer && composer.matchedTarget) break;
      }
    }

    // Wait briefly so Ember/React finishes attaching input listeners
    await sleep(450);

    let insertRes = { ok: true, method: "skipped" };
    if (message) {
      insertRes = await insertTextIntoEditor(composer.editor, message);
      await sleep(300);
      if (!insertRes.ok) {
        return {
          ok: false,
          error: "Opened LinkedIn message box, but the draft text could not be inserted (editor stayed empty).",
          insertMethod: insertRes.method
        };
      }
    }

    let resumeResult = { attached: false, reason: "skipped" };
    if (resumeBase64) {
      resumeResult = await attachResumeToBubble(composer.bubble, resumeBase64, resumeFilename);
    }

    const sendButtonEnabled = isSendButtonEnabled(composer.bubble);
    armAutoMarkSent(composer, payload);
    const bannerMsg = resumeResult.attached
      ? "Draft + Resume attached! Click Send — it will auto-mark Sent in your Sheet ✓"
      : resumeBase64
        ? resumeResult.reason === "preview_not_detected"
          ? "Draft pre-filled! Verify attachment or click paperclip, then Send (auto-marks Sent ✓)."
          : "Draft pre-filled! Attach resume via paperclip, then Send (auto-marks Sent ✓)."
        : "Draft pre-filled! Click Send — it will auto-mark Sent in your Sheet ✓";

    showBanner(bannerMsg, resumeResult.attached || !resumeBase64 ? "ok" : "info");
    return {
      ok: true,
      textInserted: insertRes.ok,
      insertMethod: insertRes.method,
      sendButtonEnabled,
      resumeAttached: resumeResult.attached,
      resumePreviewVerified: Boolean(resumeResult.verifiedPreview),
      resumeReason: resumeResult.reason
    };
  }

  async function prefillMessageAndResume(payload) {
    const blocker = detectBlocker();
    if (blocker) return { ok: false, blocked: true, error: blocker };

    // If already on /messaging/*, fill the open composer directly
    if (/\/messaging\//i.test(location.pathname || "")) {
      return fillOpenComposer(payload);
    }

    // If an overlay composer for this person is already visible, fill it directly
    const existing = findMessageComposer((payload && payload.targetName) || "");
    if (existing && payload && payload.targetName) {
      const bubbleTxt = cleanText(existing.bubble.innerText || "").toLowerCase();
      if (bubbleTxt.includes(cleanText(payload.targetName).toLowerCase())) {
        return fillOpenComposer(payload);
      }
    }

    let msgBtn = null;
    for (let i = 0; i < 8; i++) {
      msgBtn = findTopCardMessageLink() || findTopCardButton(/^message$/i, /^message\b/i);
      if (msgBtn) break;
      await sleep(700);
    }

    if (!msgBtn) {
      return { ok: false, error: "Could not find the 'Message' button on this profile. Are you connected?" };
    }

    let composeHref = "";
    try {
      const rawHref = msgBtn.getAttribute("href") || msgBtn.href || "";
      if (rawHref) {
        const resolved = new URL(rawHref, location.origin).href;
        if (/^https:\/\/www\.linkedin\.com\/messaging\//i.test(resolved)) {
          composeHref = resolved;
        }
      }
    } catch {}

    const existingBubbles = listVisibleComposerBubbles();
    msgBtn.scrollIntoView({ behavior: "instant", block: "center" });
    await sleep(250);
    msgBtn.click();

    let composer = null;
    for (let i = 0; i < 10; i++) {
      await sleep(500);
      // Clicking <a href="/messaging/..."> may SPA-navigate within the same tab
      if (/\/messaging\//i.test(location.pathname || "")) {
        return fillOpenComposer(payload);
      }
      composer = findMessageComposer((payload && payload.targetName) || "", {
        excludeBubbles: existingBubbles,
        requireTargetOrNew: Boolean(payload && payload.targetName)
      });
      if (composer) break;
    }

    if (!composer) {
      if (composeHref) {
        return {
          ok: false,
          shouldNavigateTo: composeHref,
          error: "Message compose overlay did not open on profile page; navigating to LinkedIn Messaging."
        };
      }
      return { ok: false, error: "Message compose box did not open. Please click 'Message' manually." };
    }

    return fillOpenComposer(payload);
  }

  function cleanExpCompany(raw) {
    return cleanText(raw)
      .replace(/\s*[•·]\s*(full-time|part-time|internship|contract|self-employed|freelance|seasonal|trainee|apprenticeship|permanent).*$/i, "")
      .trim();
  }

  function readExperienceEntries(autoScroll = false) {
    const anchor = document.querySelector("#experience");
    if (!anchor) {
      if (autoScroll) {
        try {
          const maxScroll = Math.max(0, document.body.scrollHeight - window.innerHeight);
          const nextY = Math.min(maxScroll, Math.max(window.scrollY + 550, Math.round(document.body.scrollHeight * 0.45)));
          if (nextY > window.scrollY) window.scrollTo(0, nextY);
        } catch {}
      }
      return { loading: true, entries: [] };
    }
    const section = anchor.closest("section") || anchor.parentElement;
    if (!section) return { loading: true, entries: [] };

    const allItems = Array.from(
      section.querySelectorAll("ul > li.artdeco-list__item, ul > li[class*='pvs-list__paged-list-item']")
    );
    const topItems = allItems.filter(
      (el) => !allItems.some((other) => other !== el && other.contains(el))
    );
    if (topItems.length === 0) {
      if (autoScroll) {
        try { anchor.scrollIntoView({ block: "center" }); } catch {}
      }
      return { loading: true, entries: [] };
    }

    const entries = [];
    for (const li of topItems) {
      const subList = li.querySelector("div.pvs-entity__sub-components ul, ul");
      const subItems = subList
        ? Array.from(subList.querySelectorAll(":scope > li")).filter((s) =>
            s.querySelector('span[aria-hidden="true"]')
          )
        : [];
      if (subItems.length > 0 && subItems.some((s) => /\b(19|20)\d{2}\b|\bpresent\b/i.test(s.textContent || ""))) {
        const compHeader = li.querySelector('.t-bold span[aria-hidden="true"]');
        const companyName = cleanExpCompany(compHeader ? compHeader.textContent : "");
        for (const sub of subItems) {
          const roleEl = sub.querySelector('.t-bold span[aria-hidden="true"]');
          const role = cleanText(roleEl ? roleEl.textContent : "");
          if (!role) continue;
          const dateText = Array.from(sub.querySelectorAll('.pvs-entity__caption-wrapper, .t-black--light span[aria-hidden="true"]'))
            .map((e) => cleanText(e.textContent))
            .join(" ");
          entries.push({ role, company: companyName, isCurrent: /\bpresent\b/i.test(dateText) });
        }
        continue;
      }
      const roleEl = li.querySelector('.t-bold span[aria-hidden="true"]');
      const compEl = li.querySelector('.t-14.t-normal:not(.t-black--light) span[aria-hidden="true"]');
      const dateText = Array.from(li.querySelectorAll('.pvs-entity__caption-wrapper, .t-black--light span[aria-hidden="true"]'))
        .map((e) => cleanText(e.textContent))
        .join(" ");
      const role = cleanText(roleEl ? roleEl.textContent : "");
      const companyName = cleanExpCompany(compEl ? compEl.textContent : "");
      if (role || companyName) {
        entries.push({ role, company: companyName, isCurrent: /\bpresent\b/i.test(dateText) });
      }
    }
    return { loading: entries.length === 0, entries };
  }

  async function extractProfileSnapshot(options = {}) {
    const autoScroll = Boolean(options.autoScroll);
    const includeExperience = options.includeExperience !== false;
    const card = getTopCard();
    const nameEl = card.querySelector("h1") || document.querySelector("main h1");
    const headlineEl = card.querySelector(".text-body-medium");
    const locEl =
      card.querySelector(".text-body-small.inline.t-black--light.break-words") ||
      Array.from(card.querySelectorAll("span.text-body-small.inline")).find((el) =>
        /,|\bindia\b|\barea\b|\bremote\b/i.test(cleanText(el.textContent))
      );

    let experienceEntries = [];
    if (includeExperience) {
      const maxAttempts = autoScroll ? 4 : 1;
      for (let i = 0; i < maxAttempts; i++) {
        const exp = readExperienceEntries(autoScroll);
        if (!exp.loading && exp.entries.length > 0) {
          experienceEntries = exp.entries;
          break;
        }
        if (i < maxAttempts - 1) await sleep(650);
      }
    }

    return {
      ok: true,
      name: cleanText(nameEl ? nameEl.textContent : ""),
      headline: cleanText(headlineEl ? headlineEl.textContent : ""),
      location: cleanText(locEl ? locEl.textContent : ""),
      experienceEntries
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;

    if (msg.type === "DM_PING") {
      sendResponse({ ok: true, url: location.href });
      return;
    }

    if (msg.type === "GET_PROFILE_SNAPSHOT") {
      extractProfileSnapshot(msg)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (msg.type === "SAVE_PROFILE_PDF") {
      saveProfilePdf()
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (msg.type === "PREFILL_MESSAGE_AND_RESUME") {
      prefillMessageAndResume(msg)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (msg.type === "PREFILL_OPEN_COMPOSER") {
      fillOpenComposer(msg)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }
  });
})();
