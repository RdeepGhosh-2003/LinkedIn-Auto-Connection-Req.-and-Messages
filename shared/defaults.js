(() => {
  const DEFAULT_CATEGORIES = {
    hr: {
      label: "HR / Talent Acquisition / Recruiters",
      enabled: true,
      keywords: [
        "hr",
        "human resource",
        "human resources",
        "talent acquisition",
        "recruiter",
        "recruiting",
        "recruitment",
        "technical recruiter",
        "talent partner",
        "hrbp",
        "people partner",
        "people ops",
        "people operations",
        "hiring",
        "sourcing",
        "headhunter",
        "university recruiting",
        "campus hiring"
      ]
    },
    manager: {
      label: "Managers (Eng / Product / Program / Ops / Analytics)",
      enabled: true,
      keywords: [
        "manager",
        "engineering manager",
        "product manager",
        "program manager",
        "project manager",
        "analytics manager",
        "data science manager",
        "operations manager",
        "account manager",
        "business manager",
        "category manager",
        "general manager",
        "senior manager",
        "associate manager",
        "delivery manager",
        "qa manager"
      ]
    },
    lead: {
      label: "Team Leads / Tech Leads / Leads",
      enabled: true,
      keywords: [
        "team lead",
        "tech lead",
        "technical lead",
        "lead",
        "lead engineer",
        "lead developer",
        "lead analyst",
        "lead designer",
        "engineering lead",
        "module lead",
        "chapter lead",
        "group lead",
        "squad lead",
        "scrum master"
      ]
    },
    director: {
      label: "Directors / Heads / VPs / AVPs / Executives",
      enabled: true,
      keywords: [
        "director",
        "associate director",
        "senior director",
        "assistant vice president",
        "vice president",
        "avp",
        "vp",
        "svp",
        "evp",
        "head of",
        "head -",
        "business head",
        "site head",
        "cto",
        "cio",
        "cpo",
        "coo",
        "ceo",
        "chief",
        "founder",
        "co-founder",
        "partner"
      ]
    },
    senior: {
      label: "Senior+ / Staff / Principal / Architect / SDE 2+",
      enabled: true,
      keywords: [
        "senior",
        "sr.",
        "sr ",
        "staff",
        "principal",
        "architect",
        "distinguished",
        "fellow",
        "sde 2",
        "sde-2",
        "sde ii",
        "sde-ii",
        "sde 3",
        "sde-3",
        "sde iii",
        "sde-iii",
        "sde 4",
        "sde iv",
        "sse",
        "mts",
        "software engineer ii",
        "software engineer iii",
        "senior software",
        "senior data",
        "senior analyst",
        "senior product",
        "specialist"
      ]
    },
    referralIc: {
      label: "Other experienced full-time referral roles (SDE/Data/PM)",
      enabled: false,
      keywords: [
        "software engineer",
        "software developer",
        "software development engineer",
        "sde",
        "sde 1",
        "sde-1",
        "sde i",
        "backend engineer",
        "frontend engineer",
        "full stack",
        "fullstack",
        "data scientist",
        "data engineer",
        "data analyst",
        "business analyst",
        "machine learning",
        "ml engineer",
        "ai engineer",
        "devops",
        "site reliability",
        "sre",
        "qa engineer",
        "automation engineer",
        "apm",
        "associate product manager",
        "product analyst"
      ]
    }
  };

  const DEFAULT_EXCLUDE_KEYWORDS = [
    "intern",
    "internship",
    "summer intern",
    "winter intern",
    "research intern",
    "sde intern",
    "software intern",
    "trainee",
    "apprentice",
    "student",
    "fresher",
    "undergraduate",
    "postgraduate",
    "b.tech",
    "btech",
    "m.tech",
    "co-op",
    "campus ambassador",
    "incoming",
    "aspiring",
    "seeking internship",
    "looking for internship"
  ];

  const DEFAULT_SETTINGS = {
    targetCompany: "Flipkart",
    requireTargetCompanyMatch: true,
    skipInterns: true,
    logProfiles: true,
    dryRun: false,
    sendWithoutNote: true,
    connectViaProfileMore: true,
    fetchExRoles: true,
    noteTemplate: "Hi {firstName}, I'm interested in opportunities at Flipkart and would love to connect.",
    maxRequests: 15,
    minDelaySec: 5,
    maxDelaySec: 8,
    autoNextPage: true,
    maxPages: 5,
    showOverlay: true,
    skipDuplicates: true,
    sheetUrl: "",
    appsScriptUrl: "",
    autoSyncToSheet: true,
    categories: Object.fromEntries(
      Object.entries(DEFAULT_CATEGORIES).map(([k, v]) => [k, v.enabled])
    ),
    customIncludeKeywords: "",
    excludeKeywords: DEFAULT_EXCLUDE_KEYWORDS.join(", ")
  };

  function normalizeText(str) {
    return (str || "").toLowerCase().replace(/\s+/g, " ").trim();
  }

  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  /**
   * Matches a phrase cleanly against text using word boundaries on alphanumeric edges
   * so "intern" never falsely matches "Internet" or "Internal", and "hr" never matches "three".
   */
  function containsKeyword(text, rawKeyword) {
    const keyword = normalizeText(rawKeyword);
    if (!keyword) return false;
    const norm = normalizeText(text);
    if (!norm) return false;

    const startsAlpha = /^[a-z0-9]/.test(keyword);
    const endsAlpha = /[a-z0-9]$/.test(keyword);
    const prefix = startsAlpha ? "(?:^|[^a-z0-9])" : "";
    const suffix = endsAlpha ? "(?:$|[^a-z0-9])" : "";
    const re = new RegExp(`${prefix}${escapeRegex(keyword)}${suffix}`, "i");
    return re.test(norm);
  }

  function parseKeywordList(csv) {
    if (!csv) return [];
    return csv
      .split(/[,\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function evaluateProfile(profile, settings, options = {}) {
    const headline = profile.headline || "";
    const currentRole = profile.currentRole || "";
    const roleText = `${headline} | ${currentRole}`.trim();
    const normRole = normalizeText(roleText);
    const normCompany = normalizeText(extractCompanyName(settings.targetCompany));
    const onCompanyPeoplePage = Boolean(options.onCompanyPeoplePage);

    // 1. Exclude interns / trainees / students / custom excludes
    if (settings.skipInterns) {
      const excludes = parseKeywordList(settings.excludeKeywords);
      for (const kw of excludes) {
        if (containsKeyword(roleText, kw)) {
          return {
            match: false,
            reason: `Excluded keyword: "${kw}"`,
            category: "excluded",
            isIntern: /intern|trainee|apprentice|student|fresher|co-op/i.test(kw)
          };
        }
      }
    }

    // 2. Optional target company check on general search pages (skipped on the company's own /people/ tab
    //    because LinkedIn already scopes that page to current employees of that company).
    if (!onCompanyPeoplePage && settings.requireTargetCompanyMatch && normCompany) {
      const mentionsCompany = containsKeyword(normRole, normCompany);
      const currentMentions = containsKeyword(currentRole, normCompany);
      const onlyExHeadline =
        !currentMentions &&
        (new RegExp(`ex[-\\s]+${escapeRegex(normCompany)}`, "i").test(normRole) ||
          new RegExp(`former\\s+(?:.*\\s+)?${escapeRegex(normCompany)}`, "i").test(normRole));

      if (!mentionsCompany || onlyExHeadline) {
        return {
          match: false,
          reason: onlyExHeadline
            ? `Former employee (Ex-${extractCompanyName(settings.targetCompany)})`
            : `Current role doesn't mention ${extractCompanyName(settings.targetCompany)}`,
          category: "company_mismatch",
          isIntern: false
        };
      }
    }

    // 3. Check custom include keywords first
    const customIncludes = parseKeywordList(settings.customIncludeKeywords);
    for (const kw of customIncludes) {
      if (containsKeyword(roleText, kw)) {
        return {
          match: true,
          reason: `Matched custom keyword: "${kw}"`,
          category: "custom",
          matchedKeyword: kw,
          isIntern: false
        };
      }
    }

    // 4. Check enabled role categories in priority order
    const categoryOrder = ["hr", "director", "manager", "lead", "senior", "referralIc"];
    for (const catKey of categoryOrder) {
      if (!settings.categories || !settings.categories[catKey]) continue;
      const cat = DEFAULT_CATEGORIES[catKey];
      if (!cat) continue;
      for (const kw of cat.keywords) {
        if (containsKeyword(roleText, kw)) {
          return {
            match: true,
            reason: `${cat.label.split("(")[0].trim()} ("${kw}")`,
            category: catKey,
            matchedKeyword: kw,
            isIntern: false
          };
        }
      }
    }

    return {
      match: false,
      reason: "Role did not match selected target categories",
      category: "role_mismatch",
      isIntern: false
    };
  }

  function cleanPersonName(raw) {
    return (raw || "")
      .replace(/\s+/g, " ")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .trim()
      .replace(/^View\s+/i, "")
      .replace(/['’]s profile$/i, "")
      // Strip degree tags ("• 2nd", "· 2nd") and any headline stuck after •, ·, or |
      .replace(/\s*[•·|].*$/i, "")
      .replace(/\s+Status is\s+(online|reachable|offline).*$/i, "")
      .replace(/\s+Verified.*$/i, "")
      .trim();
  }

  function normalizeRoleForCompare(str) {
    return normalizeText(str)
      .replace(/\bhuman resources\b/g, "hr")
      .replace(/\bhuman resource\b/g, "hr")
      .replace(/\binternet\s+pvt\.?\s*ltd\.?\b/g, "")
      .replace(/\bpvt\.?\s*ltd\.?\b/g, "")
      .replace(/\bprivate\s+limited\b/g, "")
      .replace(/\blimited\b/g, "")
      .replace(/\bltd\.?\b/g, "")
      .replace(/\s*@\s*/g, " at ")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  }

  function cleanLocation(raw) {
    let loc = (raw || "")
      .replace(/\s+/g, " ")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .trim();
    if (!loc) return "";
    const parts = loc
      .split(/\s*,\s*/)
      .map((p) => p.trim())
      .filter((p) => p && !/^india$/i.test(p));
    loc = parts.join(", ").replace(/\s*,\s*$/, "").trim();
    if (/^india$/i.test(loc)) return "";
    return loc;
  }

  function cleanCurrentRole(rawCurrent, company = "") {
    const text = (rawCurrent || "")
      .replace(/\s+/g, " ")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .trim();
    if (!text) return "";

    const cleanComp = extractCompanyName(company).trim();
    const compEsc = cleanComp ? escapeRegex(cleanComp) : "";
    const suffix =
      "(?:\\s+(?:india|fashion|internet(?:\\s+pvt\\.?\\s*ltd\\.?)?|pvt\\.?\\s*ltd\\.?|private\\s+limited|limited|ltd\\.?|technologies|tech|group|labs|global))?";

    const segments = text
      .split(/\s*\|\s*/)
      .map((seg) => {
        let s = seg.trim();
        if (!s) return "";
        if (/\bmutual\s+connections?\b/i.test(s)) return "";
        if (!cleanComp) return s;
        if (new RegExp(`^${compEsc}${suffix}$`, "i").test(s)) return "";
        s = s.replace(
          new RegExp(`\\s*(?:\\bat\\b|@)\\s*${compEsc}${suffix}(?=\\s*$|\\s*[,;)])`, "gi"),
          ""
        );
        s = s.replace(new RegExp(`\\s*[-–—]\\s*${compEsc}${suffix}\\s*$`, "gi"), "");
        s = s.replace(new RegExp(`\\s*,\\s*${compEsc}${suffix}\\s*$`, "gi"), "");
        s = s.replace(/\s+/g, " ").replace(/[\s,–—-]+$/, "").trim();
        return s;
      })
      .filter(Boolean);

    return segments.join(" | ");
  }

  function formatExEntry(rawSeg) {
    const s = (rawSeg || "").replace(/\s+/g, " ").trim();
    if (!s) return "";
    const m = s.match(/^(.+?)\s*(?:\bat\b|@)\s*(.+)$/i);
    if (m) {
      return `${m[1].trim()} - ${m[2].trim()}`;
    }
    return s;
  }

  function formatExperienceList(entries, currentCompany = "") {
    if (!Array.isArray(entries) || entries.length === 0) return "";
    const normComp = normalizeText(extractCompanyName(currentCompany));
    const seen = new Set();
    const out = [];
    for (const item of entries) {
      const role = (item && item.role ? String(item.role) : "").replace(/\s+/g, " ").trim();
      const comp = (item && item.company ? String(item.company) : "").replace(/\s+/g, " ").trim();
      if (!role && !comp) continue;
      if (item && item.isCurrent && normComp && containsKeyword(comp, normComp)) continue;
      const formatted = role && comp ? `${role} - ${comp}` : role || comp;
      const key = formatted.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(formatted);
    }
    return out.join(", ");
  }

  function splitDesignation(rawDesignation, pastRole = "", company = "") {
    let text = (rawDesignation || "")
      .replace(/\s+/g, " ")
      .replace(/[\u200B-\u200D\uFEFF]/g, "")
      .trim();

    if (/^not listed$/i.test(text)) text = "";
    text = text.replace(/^([•·|]\s*)?(1st|2nd|3rd\+?)\s*([•·|]\s*)?/i, "").trim();
    text = text.replace(/^Current:\s*/i, "").trim();

    // Extract optional "(Current: ...)" suffix from earlier logged rows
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
        const cleanedEx = formatExEntry(seg.replace(exPrefixRe, "").trim());
        if (cleanedEx) exParts.push(cleanedEx);
      } else {
        currentParts.push(seg);
      }
    }

    if (extraCurrent) {
      const baseCompare = normalizeRoleForCompare(currentParts.join(" "));
      const extraCompare = normalizeRoleForCompare(extraCurrent);
      if (extraCompare && extraCompare !== baseCompare && !baseCompare.includes(extraCompare)) {
        currentParts.push(extraCurrent);
      }
    }

    if (pastRole) {
      const pastParts = String(pastRole)
        .replace(/\s+/g, " ")
        .trim()
        .split(
          /\s*\|\s*|\s*,(?!\s*(?:(?:inc|llc|llp|ltd|limited|corp|corporation|plc|pvt|private|gmbh|s\.a|b\.v)\b\.?|co\.?(?=\s*(?:,|\||$))))\s*/i
        )
        .map((s) => formatExEntry(s.replace(exPrefixRe, "").trim()))
        .filter(Boolean);
      const existingLower = new Set(exParts.map((p) => p.toLowerCase()));
      for (const p of pastParts) {
        if (!existingLower.has(p.toLowerCase())) {
          exParts.push(p);
          existingLower.add(p.toLowerCase());
        }
      }
    }

    return {
      current: cleanCurrentRole(currentParts.join(" | "), company),
      ex: exParts.join(", ")
    };
  }

  function cleanLinkedInProfileUrl(href) {
    if (!href) return "";
    try {
      const url = new URL(href, "https://www.linkedin.com");
      if (!url.hostname.includes("linkedin.com")) return "";
      if (!url.pathname.startsWith("/in/")) return "";
      // Strip query parameters like ?miniProfileUrn=...
      return `https://www.linkedin.com${url.pathname.replace(/\/+$/, "/")}`;
    } catch {
      return "";
    }
  }

  function isValidGoogleSheetUrl(url) {
    if (!url) return false;
    try {
      const u = new URL(url.trim());
      return u.protocol === "https:" && u.hostname === "docs.google.com" && u.pathname.includes("/spreadsheets/");
    } catch {
      return false;
    }
  }

  function isValidAppsScriptUrl(url) {
    if (!url) return false;
    try {
      const u = new URL(url.trim());
      return u.protocol === "https:" && u.hostname === "script.google.com" && u.pathname.includes("/macros/s/");
    } catch {
      return false;
    }
  }

  const KNOWN_COMPANY_SLUGS = {
    flipkart: "flipkart"
  };

  function parseLinkedInCompanySlug(input) {
    const raw = (input || "").trim();
    if (!raw) return "";
    const match = raw.match(/linkedin\.com\/company\/([^/?#]+)/i);
    if (match && match[1]) {
      return decodeURIComponent(match[1]).replace(/\/+$/, "").toLowerCase();
    }
    return "";
  }

  function extractCompanyName(input) {
    const raw = (input || "").trim();
    if (!raw) return "";
    const slug = parseLinkedInCompanySlug(raw);
    if (slug) {
      return slug.replace(/[-_]+/g, " ");
    }
    return raw;
  }

  function buildCompanyPeopleUrl(slug) {
    const clean = (slug || "").trim().replace(/^\/+|\/+$/g, "");
    if (!clean) return "https://www.linkedin.com/search/results/companies/";
    return `https://www.linkedin.com/company/${encodeURIComponent(clean)}/people/`;
  }

  function buildLinkedInCompanySearchUrl(targetCompany) {
    const name = extractCompanyName(targetCompany);
    if (!name) return "https://www.linkedin.com/search/results/companies/";
    const params = new URLSearchParams({ keywords: name });
    return `https://www.linkedin.com/search/results/companies/?${params.toString()}`;
  }

  function buildLinkedInPeopleSearchUrl(targetCompany, companySlugCache = {}) {
    const slug =
      parseLinkedInCompanySlug(targetCompany) ||
      companySlugCache[normalizeText(targetCompany)] ||
      KNOWN_COMPANY_SLUGS[normalizeText(targetCompany)] ||
      "";
    if (slug) {
      return buildCompanyPeopleUrl(slug);
    }
    return buildLinkedInCompanySearchUrl(targetCompany);
  }

  function mergeSettings(saved) {
    const out = { ...DEFAULT_SETTINGS, ...(saved || {}) };
    out.categories = {
      ...DEFAULT_SETTINGS.categories,
      ...((saved && saved.categories) || {})
    };
    return out;
  }

  globalThis.LRC = {
    DEFAULT_CATEGORIES,
    DEFAULT_EXCLUDE_KEYWORDS,
    DEFAULT_SETTINGS,
    KNOWN_COMPANY_SLUGS,
    normalizeText,
    containsKeyword,
    parseKeywordList,
    evaluateProfile,
    cleanPersonName,
    cleanLocation,
    cleanCurrentRole,
    formatExEntry,
    formatExperienceList,
    splitDesignation,
    cleanLinkedInProfileUrl,
    isValidGoogleSheetUrl,
    isValidAppsScriptUrl,
    parseLinkedInCompanySlug,
    extractCompanyName,
    buildCompanyPeopleUrl,
    buildLinkedInCompanySearchUrl,
    buildLinkedInPeopleSearchUrl,
    mergeSettings
  };
})();
