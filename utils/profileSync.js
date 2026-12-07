'use strict';

/**
 * OutreachPilot Profile Synchronization & Fingerprint Diff Engine
 * 
 * Manages three distinct representations:
 * 1. Observed Profile: Latest raw information extracted from LinkedIn
 * 2. Approved Profile & Resume Context: Explicitly accepted by the user
 * 3. Pending Changes: Structured proposed modifications (ADD, UPDATE, DELETE)
 *
 * Uses SHA-256 Web Crypto API fingerprints over canonicalized structures.
 * Distinguishes extraction failure from confirmed deletion.
 * Supports selective approval, rejection, and editing of pending changes.
 */

const ProfileSync = (() => {

  const PROMPT_TEMPLATE_VERSION = 'v3.1.0';

  /**
   * Universal SHA-256 implementation (browser Web Crypto API or Node.js crypto)
   * @param {string} text
   * @returns {Promise<string>} 64-char lowercase hex string
   */
  async function sha256(text) {
    const input = String(text || '');

    // 1. Browser Web Crypto API
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
      try {
        const encoder = new TextEncoder();
        const data = encoder.encode(input);
        const hashBuffer = await crypto.subtle.digest('SHA-256', data);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
      } catch (_) {}
    }

    // 2. Node.js crypto
    if (typeof require !== 'undefined') {
      try {
        const nodeCrypto = require('crypto');
        return nodeCrypto.createHash('sha256').update(input, 'utf8').digest('hex');
      } catch (_) {}
    }

    // 3. Fallback 32-bit FNV-1a if no crypto available
    let hash = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
      hash ^= input.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  /**
   * Normalize and canonicalize text (trims, collapses whitespace)
   */
  function clean(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/\s+/g, ' ')
      .trim();
  }

  function cleanLower(val) {
    return clean(val).toLowerCase();
  }

  /**
   * Conservative company name normalization for matching
   * Strips corporate legal suffixes (Inc, LLC, Ltd, etc.) and punctuation
   */
  function normalizeCompanyName(co) {
    if (!co) return '';
    let s = cleanLower(co);
    // Remove legal/corporate suffixes as whole words
    s = s.replace(/\b(inc|incorporated|corp|corporation|llc|ltd|limited|technologies|technology|tech|labs|solutions|software|group|holdings|services|co|pvt|private)\b\.?/gi, '');
    // Remove punctuation and multiple spaces
    s = s.replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
    return s;
  }

  /**
   * Conservative company matching with token overlap
   */
  function areCompaniesMatching(co1, co2) {
    const n1 = normalizeCompanyName(co1);
    const n2 = normalizeCompanyName(co2);
    if (!n1 || !n2) return false;
    if (n1 === n2) return true;
    
    // Token overlap: if one is completely contained within the other as whole tokens
    const tokens1 = n1.split(' ').filter(t => t.length > 2);
    const tokens2 = n2.split(' ').filter(t => t.length > 2);
    if (tokens1.length === 0 || tokens2.length === 0) return false;

    const set1 = new Set(tokens1);
    const set2 = new Set(tokens2);
    const intersection = tokens1.filter(t => set2.has(t));
    if (intersection.length > 0) {
      if (intersection.length === tokens1.length || intersection.length === tokens2.length) {
        return true;
      }
    }
    return false;
  }

  const TITLE_SYNONYMS = {
    'sr': 'senior',
    'snr': 'senior',
    'jr': 'junior',
    'dev': 'engineer',
    'developer': 'engineer',
    'eng': 'engineer',
    'mgr': 'manager',
    'mngr': 'manager',
    'ai': 'ai',
    'ml': 'ml',
    'vp': 'vp',
    'artificial intelligence': 'ai',
    'machine learning': 'ml',
    'vice president': 'vp'
  };

  const TITLE_STOP_WORDS = new Set(['of', 'and', '&', 'at', 'in', 'the', 'for']);

  function normalizeTitleTokens(title) {
    if (!title) return [];
    let s = cleanLower(title);
    s = s.replace(/\bartificial\s+intelligence\b/g, 'ai')
         .replace(/\bmachine\s+learning\b/g, 'ml')
         .replace(/\bvice\s+president\b/g, 'vp')
         .replace(/\bfront\s+end\b/g, 'frontend')
         .replace(/\bback\s+end\b/g, 'backend')
         .replace(/\bfull\s+stack\b/g, 'fullstack')
         .replace(/[^\w\s]/g, ' ');
    const rawTokens = s.split(/\s+/).filter(Boolean);
    const tokens = [];
    for (const t of rawTokens) {
      if (TITLE_STOP_WORDS.has(t)) continue;
      const canonical = TITLE_SYNONYMS[t] || t;
      tokens.push(canonical);
    }
    return tokens;
  }

  function normalizeTitle(title) {
    if (!title) return '';
    return normalizeTitleTokens(title).join(' ');
  }

  function areTitlesMatching(t1, t2) {
    if (!t1 || !t2) return false;
    if (cleanLower(t1) === cleanLower(t2)) return true;
    const tokens1 = normalizeTitleTokens(t1);
    const tokens2 = normalizeTitleTokens(t2);
    if (tokens1.length === 0 || tokens2.length === 0) return false;
    if (tokens1.length !== tokens2.length) return false;
    return tokens1.every((t, i) => t === tokens2[i]);
  }

  const MONTH_MAP = {
    'jan': 1, 'january': 1, '01': 1, '1': 1,
    'feb': 2, 'february': 2, '02': 2, '2': 2,
    'mar': 3, 'march': 3, '03': 3, '3': 3,
    'apr': 4, 'april': 4, '04': 4, '4': 4,
    'may': 5, '05': 5, '5': 5,
    'jun': 6, 'june': 6, '06': 6, '6': 6,
    'jul': 7, 'july': 7, '07': 7, '7': 7,
    'aug': 8, 'august': 8, '08': 8, '8': 8,
    'sep': 9, 'september': 9, 'sept': 9, '09': 9, '9': 9,
    'oct': 10, 'october': 10, '10': 10,
    'nov': 11, 'november': 11, '11': 11,
    'dec': 12, 'december': 12, '12': 12
  };

  function parseDatePoint(str) {
    if (!str) return null;
    const s = cleanLower(str);
    if (/present|current|now/i.test(s)) {
      return { isCurrent: true, year: null, month: null };
    }
    const yearMatch = s.match(/\b(19\d\d|20\d\d)\b/);
    const year = yearMatch ? parseInt(yearMatch[1], 10) : null;
    let month = null;
    for (const [mName, mNum] of Object.entries(MONTH_MAP)) {
      const re = new RegExp(`\\b${mName}\\b`, 'i');
      if (re.test(s)) {
        month = mNum;
        break;
      }
    }
    if (!year && !month) return null;
    return { isCurrent: false, year, month };
  }

  function stripTenureSuffix(durStr) {
    if (!durStr) return '';
    let s = clean(durStr);
    s = s.replace(/\s*[·•|]\s*\d+\s*(?:yrs?|years?|mos?|months?).*$/i, '');
    s = s.replace(/\s*\(\s*\d+\s*(?:yrs?|years?|mos?|months?)[^)]*\)/i, '');
    return s.trim();
  }

  function parseDateRange(durStr) {
    if (!durStr) return null;
    const stripped = stripTenureSuffix(durStr);
    const parts = stripped.split(/\s*(?:-|–|—|\bto\b)\s*/i);
    if (parts.length === 1) {
      const p = parseDatePoint(parts[0]);
      return { start: p, end: null, raw: stripped };
    }
    const start = parseDatePoint(parts[0]);
    const end = parseDatePoint(parts[1]);
    return { start, end, raw: stripped };
  }

  function areDurationsEqual(dur1, dur2) {
    const c1 = clean(dur1);
    const c2 = clean(dur2);
    if (!c1 && !c2) return true;
    if (!c1 || !c2) return false;
    if (c1 === c2) return true;

    const r1 = parseDateRange(c1);
    const r2 = parseDateRange(c2);
    if (!r1 || !r2) {
      return stripTenureSuffix(c1).toLowerCase() === stripTenureSuffix(c2).toLowerCase();
    }

    if (r1.start && r2.start) {
      if (r1.start.year !== r2.start.year) return false;
      if (r1.start.month && r2.start.month && r1.start.month !== r2.start.month) return false;
    } else if (r1.start || r2.start) {
      return false;
    }

    if (r1.end && r2.end) {
      if (r1.end.isCurrent !== r2.end.isCurrent) return false;
      if (!r1.end.isCurrent) {
        if (r1.end.year !== r2.end.year) return false;
        if (r1.end.month && r2.end.month && r1.end.month !== r2.end.month) return false;
      }
    } else if (r1.end || r2.end) {
      return false;
    }

    return true;
  }

  function hasMeaningfulDurationEvidence(d1, d2) {
    if (!d1 || !d2) return false;
    const s1 = cleanLower(d1);
    const s2 = cleanLower(d2);
    if (!s1 || !s2) return false;

    // Exact string match (e.g. "2021 - Present" === "2021 - Present")
    if (s1 === s2) return true;

    // 4-digit year analysis
    const years1 = s1.match(/\b(19\d\d|20\d\d)\b/g);
    const years2 = s2.match(/\b(19\d\d|20\d\d)\b/g);

    if (years1 && years2) {
      const set2 = new Set(years2);
      // Sharing at least one year (e.g. start year 2020) provides positive evidence of role continuity
      if (years1.some(y => set2.has(y))) {
        return true;
      }
      return false; // explicit disjoint years
    }

    const isCurrent1 = s1.includes('present') || s1.includes('current');
    const isCurrent2 = s2.includes('present') || s2.includes('current');
    if (isCurrent1 && isCurrent2) {
      return true;
    }

    return false;
  }

  const areDurationsCompatible = hasMeaningfulDurationEvidence;

  function isExperienceMatch(exp1, exp2) {
    if (!exp1 || !exp2) return false;
    const coMatch = areCompaniesMatching(exp1.company, exp2.company);
    const titleMatch = areTitlesMatching(exp1.title, exp2.title) || cleanLower(exp1.title) === cleanLower(exp2.title);
    return coMatch && titleMatch;
  }

  function isEligibleForLinkedInDeletion(entry) {
    return typeof entry === 'object' && entry !== null && entry.source === 'linkedin';
  }

  function resolveExperienceTarget(list, target, targetIndex = -1) {
    if (!Array.isArray(list) || !target) return { index: -1, ambiguous: false };

    // 0. ID / entryId match if present
    if (target.id || target.entryId) {
      const matchId = target.id || target.entryId;
      const idMatches = [];
      list.forEach((e, idx) => {
        if (e && (e.id === matchId || e.entryId === matchId)) {
          idMatches.push(idx);
        }
      });
      if (idMatches.length === 1) return { index: idMatches[0], ambiguous: false };
      if (idMatches.length > 1) return { index: -1, ambiguous: true };
    }

    const tComp = cleanLower(target.company);
    const tTitle = cleanLower(target.title);

    // 1. Exact match: title + company + duration
    const exactMatches = [];
    list.forEach((e, idx) => {
      if (cleanLower(e.company) === tComp &&
          cleanLower(e.title) === tTitle &&
          areDurationsEqual(e.duration, target.duration)) {
        exactMatches.push(idx);
      }
    });
    if (exactMatches.length === 1) return { index: exactMatches[0], ambiguous: false };
    if (exactMatches.length > 1) return { index: -1, ambiguous: true };

    // 2. Roles matching title + company (including normalized title match)
    const titleAndCoMatches = [];
    list.forEach((e, idx) => {
      if (cleanLower(e.company) === tComp &&
          (cleanLower(e.title) === tTitle || areTitlesMatching(e.title, target.title))) {
        titleAndCoMatches.push(idx);
      }
    });

    if (titleAndCoMatches.length > 1) {
      // Multiple roles with same title at same company -> disambiguate strictly by duration
      if (target.duration) {
        const durMatches = titleAndCoMatches.filter(idx => areDurationsEqual(list[idx].duration, target.duration));
        if (durMatches.length === 1) return { index: durMatches[0], ambiguous: false };
        if (durMatches.length > 1) return { index: -1, ambiguous: true };

        const compMatches = titleAndCoMatches.filter(idx => hasMeaningfulDurationEvidence(list[idx].duration, target.duration));
        if (compMatches.length === 1) return { index: compMatches[0], ambiguous: false };
        if (compMatches.length > 1) return { index: -1, ambiguous: true };
      }
      return { index: -1, ambiguous: true }; // Ambiguous: multiple matching roles cannot be distinguished
    }

    if (titleAndCoMatches.length === 1) {
      const cand = list[titleAndCoMatches[0]];
      // If both have durations and they explicitly conflict (disjoint years), do not match
      if (target.duration && cand.duration && !areDurationsEqual(cand.duration, target.duration) && !hasMeaningfulDurationEvidence(cand.duration, target.duration)) {
        return { index: -1, ambiguous: false };
      }
      return { index: titleAndCoMatches[0], ambiguous: false };
    }

    // 3. Fallback to targetIndex only if unambiguously verified
    if (targetIndex >= 0 && targetIndex < list.length) {
      const candidate = list[targetIndex];
      if (candidate && areCompaniesMatching(candidate.company, target.company) &&
          (areTitlesMatching(candidate.title, target.title) || cleanLower(candidate.title) === tTitle)) {
        if (!target.duration || !candidate.duration || areDurationsEqual(candidate.duration, target.duration) || hasMeaningfulDurationEvidence(candidate.duration, target.duration)) {
          return { index: targetIndex, ambiguous: false };
        }
      }
    }

    // 4. Normalized title match at same company
    const normMatches = [];
    list.forEach((e, idx) => {
      if (areCompaniesMatching(e.company, target.company) && (areTitlesMatching(e.title, target.title) || cleanLower(e.title) === tTitle)) {
        normMatches.push(idx);
      }
    });
    if (normMatches.length === 1) {
      const cand = list[normMatches[0]];
      if (target.duration && cand.duration && !areDurationsEqual(cand.duration, target.duration) && !hasMeaningfulDurationEvidence(cand.duration, target.duration)) {
        return { index: -1, ambiguous: false };
      }
      return { index: normMatches[0], ambiguous: false };
    }
    if (normMatches.length > 1) {
      if (target.duration) {
        const durMatches = normMatches.filter(idx => areDurationsEqual(list[idx].duration, target.duration));
        if (durMatches.length === 1) return { index: durMatches[0], ambiguous: false };
        if (durMatches.length > 1) return { index: -1, ambiguous: true };

        const compMatches = normMatches.filter(idx => hasMeaningfulDurationEvidence(list[idx].duration, target.duration));
        if (compMatches.length === 1) return { index: compMatches[0], ambiguous: false };
        if (compMatches.length > 1) return { index: -1, ambiguous: true };
      }
      return { index: -1, ambiguous: true };
    }

    return { index: -1, ambiguous: false };
  }

  function findBestExperienceIndex(list, target, targetIndex = -1) {
    const res = resolveExperienceTarget(list, target, targetIndex);
    return res.index;
  }

  function buildNonEmptyPatch(existingOrPatch, incoming) {
    if (incoming && typeof incoming === 'object') {
      const existing = typeof existingOrPatch === 'object' && existingOrPatch !== null ? existingOrPatch : {};
      const patch = {};
      Object.assign(patch, existing);
      for (const [k, v] of Object.entries(incoming)) {
        if (v !== undefined && v !== null && v !== '') {
          patch[k] = v;
        }
      }
      return patch;
    }
    if (!existingOrPatch || typeof existingOrPatch !== 'object') return {};
    return Object.fromEntries(
      Object.entries(existingOrPatch).filter(([, v]) => v !== undefined && v !== null && v !== '')
    );
  }

  /**
   * Dual representation normalizer for education entries (scraper strings & resume objects)
   */
  function normalizeEducation(entry) {
    if (!entry) return { institution: '', degree: '', year: '', raw: '' };
    if (typeof entry === 'object' && entry !== null) {
      const inst = clean(entry.institution || entry.school || '');
      const deg = clean(entry.degree || '');
      const yr = clean(entry.year || '');
      const raw = [inst, deg].filter(Boolean).join(' - ') || inst;
      return { institution: inst, degree: deg, year: yr, raw };
    }
    const raw = clean(entry);
    let institution = '';
    let degree = '';

    if (raw.includes(' - ')) {
      const parts = raw.split(/\s+-\s+/);
      institution = clean(parts[0]);
      degree = clean(parts.slice(1).join(' - '));
    } else if (/\bat\b/i.test(raw)) {
      const parts = raw.split(/\s+at\s+/i);
      degree = clean(parts[0]);
      institution = clean(parts.slice(1).join(' at '));
    } else if (raw.includes(', ')) {
      const parts = raw.split(/,\s+/);
      if (/university|college|school|institute|academy|polytechnic/i.test(parts[0])) {
        institution = clean(parts[0]);
        degree = clean(parts.slice(1).join(', '));
      } else if (/university|college|school|institute|academy|polytechnic/i.test(parts[1])) {
        degree = clean(parts[0]);
        institution = clean(parts.slice(1).join(', '));
      } else {
        institution = clean(parts[0]);
        degree = clean(parts.slice(1).join(', '));
      }
    } else {
      institution = raw;
      degree = '';
    }

    return { institution, degree, year: '', raw };
  }

  function isEducationMatch(edu1, edu2) {
    if (!edu1 || !edu2) return false;
    const n1 = normalizeEducation(edu1);
    const n2 = normalizeEducation(edu2);

    const inst1 = cleanLower(n1.institution);
    const inst2 = cleanLower(n2.institution);
    if (!inst1 || !inst2) return false;

    if (inst1 === inst2) return true;

    // Substring matching when institution name is sufficiently specific
    if (inst1.length >= 4 && inst2.length >= 4) {
      if (inst1.includes(inst2) || inst2.includes(inst1)) {
        return true;
      }
    }

    // Token-based matching without common stop words
    const stopWords = /^(of|the|at|and|for|in|university|college|school|institute|academy)$/i;
    const tokens1 = inst1.split(/[\s,.-]+/).filter(t => t.length > 2 && !stopWords.test(t));
    const tokens2 = inst2.split(/[\s,.-]+/).filter(t => t.length > 2 && !stopWords.test(t));
    if (tokens1.length > 0 && tokens2.length > 0) {
      const set2 = new Set(tokens2);
      const shared = tokens1.filter(t => set2.has(t));
      if (shared.length > 0 && shared.length === Math.min(tokens1.length, tokens2.length)) {
        return true;
      }
    }

    return false;
  }

  function resolveEducationTarget(list, target, targetIndex = -1) {
    if (!Array.isArray(list) || !target) return { index: -1, ambiguous: false };

    const nTarget = normalizeEducation(target);

    // 0. ID / entryId match if present
    if (target.id || target.entryId) {
      const matchId = target.id || target.entryId;
      const idMatches = [];
      list.forEach((e, idx) => {
        if (e && (e.id === matchId || e.entryId === matchId)) {
          idMatches.push(idx);
        }
      });
      if (idMatches.length === 1) return { index: idMatches[0], ambiguous: false };
      if (idMatches.length > 1) return { index: -1, ambiguous: true };
    }

    // 1. If targetIndex provided, check match
    if (targetIndex >= 0 && targetIndex < list.length) {
      const candidate = list[targetIndex];
      if (candidate && isEducationMatch(candidate, target)) {
        const nCand = normalizeEducation(candidate);
        if (!nTarget.year || !nCand.year || nTarget.year === nCand.year) {
          return { index: targetIndex, ambiguous: false };
        }
      }
    }

    // 2. Check all matching candidates
    const matches = [];
    list.forEach((e, idx) => {
      if (isEducationMatch(e, target)) {
        matches.push(idx);
      }
    });

    if (matches.length === 1) {
      return { index: matches[0], ambiguous: false };
    }

    if (matches.length > 1) {
      // Disambiguate by graduation year or degree
      if (nTarget.year) {
        const yearMatches = matches.filter(idx => normalizeEducation(list[idx]).year === nTarget.year);
        if (yearMatches.length === 1) return { index: yearMatches[0], ambiguous: false };
        if (yearMatches.length > 1) return { index: -1, ambiguous: true };
      }
      if (nTarget.degree) {
        const degMatches = matches.filter(idx => cleanLower(normalizeEducation(list[idx]).degree) === cleanLower(nTarget.degree));
        if (degMatches.length === 1) return { index: degMatches[0], ambiguous: false };
        if (degMatches.length > 1) return { index: -1, ambiguous: true };
      }
      return { index: -1, ambiguous: true };
    }

    return { index: -1, ambiguous: false };
  }

  function findBestEducationIndex(list, target, targetIndex = -1) {
    const res = resolveEducationTarget(list, target, targetIndex);
    return res.index;
  }

  /**
   * Non-destructive spam/feed-post detector.
   * Targets social recruitment blasts and housing spam while preserving legitimate bios.
   */
  function isFeedPostOrSpam(text) {
    if (!text || typeof text !== 'string') return false;
    const s = text.toLowerCase();

    // 1. Social hiring posts / recruitment blasts with hashtags
    if (/#\w+/.test(text) && (s.includes('#hiring') || s.includes('#freshers') || s.includes('#manpower') || s.includes('#recruitment') || s.includes('#vacancy'))) return true;
    // 3 or more hashtags strongly indicates a social media feed post rather than an About bio
    if ((text.match(/#\w+/g) || []).length >= 3) return true;

    // 2. Clear job advertisement / hiring markers
    if (/stipend\s*:/i.test(s) || /eligible\s+batches/i.test(s) || /who\s+can\s+apply\??/i.test(s)) return true;
    if (/we['’]re\s+hiring|we\s+are\s+hiring|freshers\s+hiring|hiring\s+alert|job\s+alert/i.test(s)) return true;
    if (/interested\s+candidates\s+can\s+(share|email|send|apply)/i.test(s)) return true;
    if (/share\s+(your\s+)?(updated\s+)?(resume|resumes|cv)|send\s+(your\s+)?(updated\s+)?(resume|cv)/i.test(s)) return true;
    if (/tag\s+(them|someone)|share\s+this\s+opportunity/i.test(s)) return true;
    if (/know\s+someone\s+who\s+fits/i.test(s)) return true;

    // 3. Real estate & rental spam
    if (/\b(flat|flats|apartment|apartments|house|houses|rent|renting|rental|broker|brokerage|without broker|bhk|pg|roommate|roommates)\b/i.test(s) && /\b(rent|sale|deposit|bhk|broker)\b/i.test(s)) return true;

    // 4. Bullet emojis + explicit recruitment terms (e.g. stipend, apply, batches)
    if (/[📍🎓💰📅⏳🌟📩👉]/.test(text) && (s.includes('hiring') || s.includes('internship') || s.includes('eligible batch') || s.includes('stipend') || s.includes('freshers hiring'))) return true;

    // 5. Post engagement calls and sponsored / promoted markers
    if (/like\s+and\s+comment|repost\s+this|view\s+full\s+post|comment\s+below/i.test(s)) return true;
    if (/\b(promoted\s+post|sponsored\s+post)\b/i.test(s) || /promoted\s*·/i.test(s) || /sponsored\s*·/i.test(s)) return true;
    if (/\bagree\??\b/i.test(s) && (s.includes('comment') || s.includes('share') || s.includes('thoughts') || s.includes('below'))) return true;

    return false;
  }

  /**
   * Create URL-safe normalized slug for stable entry identifiers
   */
  function slug(str) {
    return cleanLower(str)
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'unknown';
  }

  /**
   * Generate stable identifier for an experience or education item
   */
  function generateEntryId(type, item) {
    if (type === 'exp') {
      const co = slug(item.company || 'co');
      const title = slug(item.title || 'role');
      const dur = slug(item.duration || '');
      return `exp_${co}_${title}${dur ? '_' + dur : ''}`;
    }
    if (type === 'edu') {
      const n = normalizeEducation(item);
      const inst = slug(n.institution || 'school');
      const deg = slug(n.degree || '');
      return `edu_${inst}${deg ? '_' + deg : ''}`;
    }
    if (type === 'skill') {
      return `skill_${slug(item)}`;
    }
    return `${type}_${slug(String(item))}`;
  }

  /**
   * Canonicalize object/array by recursively sorting keys and normalizing whitespace
   * Explicitly strips ephemeral DOM metadata, timestamps, and UI flags.
   */
  function canonicalize(obj) {
    if (obj === null || obj === undefined) return '';
    if (typeof obj !== 'object') {
      return clean(obj);
    }

    if (Array.isArray(obj)) {
      return obj.map(canonicalize);
    }

    // Excluded ephemeral/transient keys
    const excludedKeys = new Set([
      'timestamp', 'time', 'avatarUrl', 'bannerUrl', 'profileUrl',
      'isOwnProfile', 'connectionStatus', 'connectionDegree', 'connectionReason',
      'hasConnectButton', 'hasFollowButton', 'hasPendingButton',
      'rawTitle', 'status', 'confidence', 'sectionMeta', 'savedProfileHash',
      'pendingProfileUpdate', 'selfProfileData', 'domMetadata', 'rawExtractedLength',
      'rawExtractedText', 'validation'
    ]);

    const sortedKeys = Object.keys(obj).filter(k => !excludedKeys.has(k)).sort();
    const sortedObj = {};
    for (const key of sortedKeys) {
      sortedObj[key] = canonicalize(obj[key]);
    }
    return sortedObj;
  }

  /**
   * Compute SHA-256 fingerprint of core professional career information
   * Excludes posts, timestamps, connection counts, and UI states.
   * @param {Object} data - Profile or Resume JSON
   * @returns {Promise<string>}
   */
  async function calculateProfessionalFingerprint(data) {
    if (!data) return '0000000000000000000000000000000000000000000000000000000000000000';

    const normalized = {
      name: cleanLower(data.name || data.userName),
      headline: clean(data.headline),
      about: clean(data.about || data.summary || data.userBio),
      location: clean(data.location),
      experience: (data.experienceEntries || data.experience || []).map(e => ({
        title: clean(e.title),
        company: clean(e.company),
        duration: clean(e.duration),
        bullets: (e.bullets || []).map(clean).filter(Boolean)
      })),
      education: (data.educationEntries || data.education || []).map(e => {
        if (typeof e === 'string') return clean(e);
        return {
          degree: clean(e.degree),
          institution: clean(e.institution || e.school),
          year: clean(e.year)
        };
      }),
      skills: (data.skills || []).map(clean).filter(Boolean).sort()
    };

    const canonicalJson = JSON.stringify(canonicalize(normalized));
    return await sha256(canonicalJson);
  }

  /**
   * Compute SHA-256 fingerprint of recent activity and posts
   * @param {Object} data
   * @returns {Promise<string>}
   */
  async function calculateActivityFingerprint(data) {
    if (!data || !data.recentPosts || data.recentPosts.length === 0) {
      return '0000000000000000000000000000000000000000000000000000000000000000';
    }

    const posts = data.recentPosts.map(clean).filter(Boolean);
    return await sha256(JSON.stringify(posts));
  }

  /**
   * Compute comprehensive fingerprint for prospect profile state
   */
  async function calculateProspectFingerprint(prospect) {
    if (!prospect) return '0000000000000000000000000000000000000000000000000000000000000000';
    const payload = {
      name: cleanLower(prospect.name),
      headline: clean(prospect.headline),
      currentTitle: clean(prospect.currentTitle),
      currentCompany: clean(prospect.currentCompany),
      about: clean(prospect.about),
      skills: (prospect.skills || []).map(clean).sort(),
      recentPosts: (prospect.recentPosts || []).map(clean)
    };
    return await sha256(JSON.stringify(canonicalize(payload)));
  }

  /**
   * Stable canonical fingerprint for proposed change items.
   * Guarantees consistent matching between wasDismissed() and recordDismissedChange().
   */
  function getChangeSignature(changeOrSection, type, val) {
    let section, opType, value;
    if (typeof changeOrSection === 'object' && changeOrSection !== null && !type) {
      section = changeOrSection.section;
      opType = changeOrSection.type;
      value = changeOrSection.entry || changeOrSection.skills || changeOrSection.fullNewVal || changeOrSection.newVal;
    } else {
      section = changeOrSection;
      opType = type;
      value = val;
    }

    switch (section) {
      case 'name':
      case 'headline':
        return `${section}::${opType}::${cleanLower(value)}`;
      case 'about':
        return `about::${opType}::${clean(value)}`;
      case 'experience': {
        if (opType === 'DELETE') {
          const co = typeof value === 'object' && value ? normalizeCompanyName(value.company) : cleanLower(value);
          const title = typeof value === 'object' && value ? cleanLower(value.title) : '';
          return `exp::DELETE::${co}::${title}`;
        }
        if (typeof value === 'object' && value !== null) {
          const co = normalizeCompanyName(value.company);
          const title = cleanLower(value.title);
          const dur = clean(value.duration);
          return `exp::${opType}::${co}::${title}::${dur}`;
        }
        return `exp::${opType}::${cleanLower(value)}`;
      }
      case 'education': {
        const n = normalizeEducation(value);
        const inst = cleanLower(n.institution);
        const deg = cleanLower(n.degree);
        return `edu::${opType}::${inst}::${deg}`;
      }
      case 'skills': {
        const list = Array.isArray(value)
          ? value.map(cleanLower).sort()
          : String(value || '').split(/[,•|]+/).map(cleanLower).filter(Boolean).sort();
        return `skills::${opType}::${list.join('|')}`;
      }
      default:
        return `${section}::${opType}::${typeof value === 'object' ? JSON.stringify(canonicalize(value)) : clean(value)}`;
    }
  }

  /**
   * Filter diffs to ensure only legitimate, non-spam proposals are exposed or approved.
   */
  function filterEligibleDiffs(diffs) {
    if (!Array.isArray(diffs)) return [];
    return diffs.filter(d => {
      if (!d || !d.id || !d.section) return false;
      if (d.section === 'about') {
        const text = d.fullNewVal || d.newVal;
        if (isFeedPostOrSpam(text)) return false;
      }
      if (d.section === 'headline') {
        const text = d.fullNewVal || d.newVal;
        if (isFeedPostOrSpam(text)) return false;
      }
      return true;
    });
  }

  /**
   * Helper to parse user edits into structured experience fields
   */
  function parseEditedExperience(customVal, originalEntry = {}) {
    if (!customVal || typeof customVal !== 'string') return originalEntry;
    const entry = { ...originalEntry };
    const durMatch = customVal.match(/\(([^)]+)\)\s*$/);
    let rest = customVal;
    if (durMatch) {
      entry.duration = clean(durMatch[1]);
      rest = clean(customVal.slice(0, durMatch.index));
    }
    if (rest.includes(' at ')) {
      const parts = rest.split(/\s+at\s+/i);
      entry.title = clean(parts[0]) || entry.title;
      entry.company = clean(parts.slice(1).join(' at ')) || entry.company;
    } else if (rest) {
      if (originalEntry.company) {
        entry.title = clean(rest);
      } else {
        entry.title = clean(rest);
      }
    }
    return entry;
  }

  /**
   * Helper to parse user edits into structured education fields
   */
  function parseEditedEducation(customVal, originalEntry = {}) {
    if (!customVal || typeof customVal !== 'string') return originalEntry;
    const entry = typeof originalEntry === 'object' && originalEntry !== null ? { ...originalEntry } : { degree: '', institution: String(originalEntry || '') };
    if (customVal.includes(' - ')) {
      const parts = customVal.split(/\s+-\s+/);
      entry.institution = clean(parts[0]);
      entry.degree = clean(parts.slice(1).join(' - '));
    } else if (customVal.includes(' at ')) {
      const parts = customVal.split(/\s+at\s+/i);
      entry.degree = clean(parts[0]);
      entry.institution = clean(parts.slice(1).join(' at '));
    } else if (customVal.includes(', ')) {
      const parts = customVal.split(/,\s+/);
      entry.degree = clean(parts[0]);
      entry.institution = clean(parts.slice(1).join(', '));
    } else {
      entry.institution = clean(customVal);
    }
    return entry;
  }

  /**
   * Compute substantive diffs between Approved Professional Context and Observed LinkedIn Profile.
   *
   * @param {Object} approved - Currently accepted profile / resume context
   * @param {Object} observed - Newly extracted profile data from LinkedIn
   * @param {Object} options
   *   - sectionMeta: extraction status and confidence per section
   *   - dismissedChanges: map of previously rejected change IDs -> hash
   * @returns {Array<Object>} List of pending change items
   */
  function computeProfileDiff(approved = {}, observed = {}, options = {}) {
    const sectionMeta = options.sectionMeta || {};
    const dismissedChanges = options.dismissedChanges || {};
    const diffs = [];

    // Canonical dismissal check: compares identical signature representation
    function wasDismissed(changeId, section, type, val) {
      if (!dismissedChanges[changeId]) return false;
      const dismissedSig = dismissedChanges[changeId];
      const currentSig = getChangeSignature(section, type, val);
      return dismissedSig === currentSig;
    }

    // 1. Headline Check
    const oldHeadline = clean(approved.headline || approved.currentTitle || '');
    const newHeadline = clean(observed.headline || '');
    if (newHeadline && !isFeedPostOrSpam(newHeadline)) {
      if (oldHeadline && newHeadline !== oldHeadline) {
        const changeId = 'field_headline';
        if (!wasDismissed(changeId, 'headline', 'UPDATE', newHeadline)) {
          diffs.push({
            id: changeId,
            type: 'UPDATE',
            section: 'headline',
            label: 'Headline Changed',
            oldVal: oldHeadline,
            newVal: newHeadline,
            status: 'pending'
          });
        }
      } else if (!oldHeadline) {
        // Initial profile import
        const changeId = 'field_headline_add';
        if (!wasDismissed(changeId, 'headline', 'ADD', newHeadline)) {
          diffs.push({
            id: changeId,
            type: 'ADD',
            section: 'headline',
            label: 'Add LinkedIn Headline',
            oldVal: 'None',
            newVal: newHeadline,
            status: 'pending'
          });
        }
      }
    }

    // 2. Full Name Check
    const oldName = clean(approved.name || approved.userName || '');
    const newName = clean(observed.name || '');
    if (newName) {
      if (oldName && cleanLower(newName) !== cleanLower(oldName)) {
        const changeId = 'field_name';
        if (!wasDismissed(changeId, 'name', 'UPDATE', newName)) {
          diffs.push({
            id: changeId,
            type: 'UPDATE',
            section: 'name',
            label: 'Name Updated',
            oldVal: oldName,
            newVal: newName,
            status: 'pending'
          });
        }
      } else if (!oldName) {
        // Initial profile import
        const changeId = 'field_name_add';
        if (!wasDismissed(changeId, 'name', 'ADD', newName)) {
          diffs.push({
            id: changeId,
            type: 'ADD',
            section: 'name',
            label: 'Add LinkedIn Name',
            oldVal: 'None',
            newVal: newName,
            status: 'pending'
          });
        }
      }
    }

    // 3. About / Professional Summary Check
    const oldAbout = clean(approved.about || approved.summary || approved.userBio || '');
    const newAbout = clean(observed.about || observed.summary || '');
    if (newAbout && !isFeedPostOrSpam(newAbout)) {
      if (oldAbout && newAbout !== oldAbout && Math.abs(newAbout.length - oldAbout.length) > 15) {
        const changeId = 'field_about';
        if (!wasDismissed(changeId, 'about', 'UPDATE', newAbout)) {
          diffs.push({
            id: changeId,
            type: 'UPDATE',
            section: 'about',
            label: 'About Summary Updated',
            oldVal: oldAbout.length > 100 ? oldAbout.slice(0, 97) + '...' : oldAbout,
            newVal: newAbout.length > 100 ? newAbout.slice(0, 97) + '...' : newAbout,
            fullNewVal: newAbout,
            status: 'pending'
          });
        }
      } else if (!oldAbout) {
        // Initial profile import
        const changeId = 'field_about_add';
        if (!wasDismissed(changeId, 'about', 'ADD', newAbout)) {
          diffs.push({
            id: changeId,
            type: 'ADD',
            section: 'about',
            label: 'Add LinkedIn About Summary',
            oldVal: 'None',
            newVal: newAbout.length > 100 ? newAbout.slice(0, 97) + '...' : newAbout,
            fullNewVal: newAbout,
            status: 'pending'
          });
        }
      }
    }

    // 4. Experience Entries Check (Historical + Current)
    const expMeta = sectionMeta.experience || { status: 'extracted', confidence: 0.9 };
    const oldExps = approved.experienceEntries || approved.experience || [];
    const newExps = observed.experienceEntries || observed.experience || [];

    if (expMeta.status === 'extracted') {
      const matchedOldIndices = new Set();
      const newExpMatches = new Map(); // newExp -> { type: 'EXACT' | 'TITLE_UPDATE', match: oldExp }

      // Pass 1: Exact / normalized title & company match
      for (let i = 0; i < newExps.length; i++) {
        const newExp = newExps[i];
        if (!newExp.title && !newExp.company) continue;

        const oldIdx = oldExps.findIndex((oldExp, idx) => !matchedOldIndices.has(idx) && isExperienceMatch(oldExp, newExp));
        if (oldIdx >= 0) {
          matchedOldIndices.add(oldIdx);
          newExpMatches.set(newExp, { type: 'EXACT', match: oldExps[oldIdx], oldIndex: oldIdx });
        }
      }

      // Pass 2: Conservative position matching for changed title at same company
      for (let i = 0; i < newExps.length; i++) {
        const newExp = newExps[i];
        if (!newExp.title && !newExp.company) continue;
        if (newExpMatches.has(newExp)) continue;

        // Find candidate at same company that has not been matched yet
        const candidates = [];
        for (let j = 0; j < oldExps.length; j++) {
          if (matchedOldIndices.has(j)) continue;
          const oldExp = oldExps[j];
          if (areCompaniesMatching(oldExp.company, newExp.company)) {
            candidates.push({ idx: j, exp: oldExp });
          }
        }

        if (candidates.length > 0) {
          // Require meaningful supporting duration evidence. Missing dates alone must not merge roles.
          const compatibleCandidates = candidates.filter(c =>
            hasMeaningfulDurationEvidence(c.exp.duration, newExp.duration)
          );

          // If multiple positions are ambiguous or none have duration evidence, leave unmatched
          if (compatibleCandidates.length === 1) {
            const chosen = compatibleCandidates[0];
            matchedOldIndices.add(chosen.idx);
            newExpMatches.set(newExp, { type: 'TITLE_UPDATE', match: chosen.exp, oldIndex: chosen.idx });
          }
        }
      }

      // Generate diffs for each newExp
      for (const newExp of newExps) {
        if (!newExp.title && !newExp.company) continue;
        const entryId = generateEntryId('exp', newExp);
        const matchInfo = newExpMatches.get(newExp);

        if (!matchInfo) {
          // ADD: New experience entry detected
          if (!wasDismissed(entryId, 'experience', 'ADD', newExp)) {
            diffs.push({
              id: entryId,
              type: 'ADD',
              section: 'experience',
              label: 'New Career Position Detected',
              oldVal: 'None',
              newVal: `${newExp.title || 'Role'} at ${newExp.company || 'Organization'}${newExp.duration ? ' (' + newExp.duration + ')' : ''}`,
              entry: newExp,
              status: 'pending'
            });
          }
        } else if (matchInfo.type === 'EXACT') {
          // UPDATE: Check if duration changed
          const match = matchInfo.match;
          const durChanged = clean(newExp.duration) && clean(match.duration) && !areDurationsEqual(newExp.duration, match.duration);
          if (durChanged) {
            const updId = `upd_${entryId}`;
            if (!wasDismissed(updId, 'experience', 'UPDATE', newExp)) {
              diffs.push({
                id: updId,
                type: 'UPDATE',
                updateKind: 'duration',
                section: 'experience',
                label: `Updated Position Duration: ${newExp.company}`,
                oldVal: match.duration || 'Unspecified',
                newVal: newExp.duration,
                entry: newExp,
                oldEntry: match,
                targetIndex: matchInfo.oldIndex,
                status: 'pending'
              });
            }
          }
        } else if (matchInfo.type === 'TITLE_UPDATE') {
          // UPDATE: Title changed (and possibly duration as well) at same company
          const match = matchInfo.match;
          const hasTitleChange = cleanLower(match.title) !== cleanLower(newExp.title);
          const hasDurChange = clean(newExp.duration) && clean(match.duration) && !areDurationsEqual(newExp.duration, match.duration);
          if (hasTitleChange || hasDurChange) {
            const updId = `upd_${entryId}`;
            if (!wasDismissed(updId, 'experience', 'UPDATE', newExp)) {
              const label = hasTitleChange && hasDurChange
                ? `Updated Role & Duration: ${newExp.company}`
                : hasTitleChange
                  ? `Updated Role Title: ${newExp.company}`
                  : `Updated Position Duration: ${newExp.company}`;
              const updateKind = hasTitleChange && hasDurChange ? 'both' : (hasTitleChange ? 'title' : 'duration');
              diffs.push({
                id: updId,
                type: 'UPDATE',
                updateKind,
                section: 'experience',
                label,
                oldVal: `${match.title || 'Role'}${match.duration ? ' (' + match.duration + ')' : ''}`,
                newVal: `${newExp.title || 'Role'}${newExp.duration ? ' (' + newExp.duration + ')' : ''}`,
                entry: newExp,
                oldEntry: match,
                targetIndex: matchInfo.oldIndex,
                status: 'pending'
              });
            }
          }
        }
      }

      // Check for DELETE (Confirmed removals only when extraction completeness is established and high confidence >= 0.8)
      const isExpComplete = expMeta.isComplete !== false && expMeta.status === 'extracted';
      if (isExpComplete && expMeta.confidence >= 0.8 && oldExps.length > 0) {
        for (let j = 0; j < oldExps.length; j++) {
          if (!matchedOldIndices.has(j)) {
            const oldExp = oldExps[j];
            if (oldExp && oldExp.company) {
              // PROVENANCE SAFETY: Only entries explicitly originating from LinkedIn are eligible for DELETE proposals
              if (!isEligibleForLinkedInDeletion(oldExp)) {
                continue;
              }
              const delId = `del_${generateEntryId('exp', oldExp)}`;
              if (!wasDismissed(delId, 'experience', 'DELETE', oldExp)) {
                diffs.push({
                  id: delId,
                  type: 'DELETE',
                  section: 'experience',
                  label: `Removed Position: ${oldExp.title} at ${oldExp.company}`,
                  oldVal: `${oldExp.title} at ${oldExp.company}`,
                  newVal: 'Removed from LinkedIn profile',
                  entry: oldExp,
                  targetIndex: j,
                  status: 'pending'
                });
              }
            }
          }
        }
      }
    }

    // 5. Education Entries Check
    const eduMeta = sectionMeta.education || { status: 'extracted', confidence: 0.9 };
    const oldEdus = approved.educationEntries || approved.education || [];
    const newEdus = observed.educationEntries || observed.education || [];

    if (eduMeta.status === 'extracted') {
      const matchedOldEduIndices = new Set();

      for (const newEdu of newEdus) {
        const nNew = normalizeEducation(newEdu);
        if (!nNew.institution) continue;

        let matchIdx = -1;
        for (let j = 0; j < oldEdus.length; j++) {
          if (!matchedOldEduIndices.has(j) && isEducationMatch(oldEdus[j], newEdu)) {
            matchIdx = j;
            break;
          }
        }

        if (matchIdx < 0) {
          const eduId = generateEntryId('edu', newEdu);
          if (!wasDismissed(eduId, 'education', 'ADD', newEdu)) {
            const displayVal = typeof newEdu === 'string'
              ? newEdu
              : `${nNew.degree ? nNew.degree + ' at ' : ''}${nNew.institution || 'School'}`;
            diffs.push({
              id: eduId,
              type: 'ADD',
              section: 'education',
              label: 'New Education Added',
              oldVal: 'None',
              newVal: displayVal,
              entry: newEdu,
              status: 'pending'
            });
          }
        } else {
          matchedOldEduIndices.add(matchIdx);
          const match = oldEdus[matchIdx];
          const nOld = normalizeEducation(match);

          // Check for Education UPDATE (degree or field change, including degree additions when old was empty)
          const oldDeg = clean(nOld.degree);
          const newDeg = clean(nNew.degree);
          if (newDeg && cleanLower(oldDeg) !== cleanLower(newDeg)) {
            const updEduId = `upd_${generateEntryId('edu', newEdu)}`;
            if (!wasDismissed(updEduId, 'education', 'UPDATE', newEdu)) {
              const displayInst = nNew.institution || nOld.institution || 'School';
              const label = oldDeg
                ? `Updated Degree: ${displayInst}`
                : `Added Degree: ${displayInst}`;
              const oldVal = oldDeg
                ? `${oldDeg} at ${displayInst}`
                : (typeof match === 'string' ? match : displayInst);
              const newVal = `${newDeg} at ${displayInst}`;
              diffs.push({
                id: updEduId,
                type: 'UPDATE',
                section: 'education',
                label,
                oldVal,
                newVal,
                entry: newEdu,
                oldEntry: match,
                status: 'pending'
              });
            }
          }
        }
      }

      // Check for Education DELETE when extraction completeness is established and high confidence >= 0.8
      const isEduComplete = eduMeta.isComplete !== false && eduMeta.status === 'extracted';
      if (isEduComplete && eduMeta.confidence >= 0.8 && oldEdus.length > 0) {
        for (let j = 0; j < oldEdus.length; j++) {
          if (!matchedOldEduIndices.has(j)) {
            const oldEdu = oldEdus[j];
            // PROVENANCE SAFETY: Only entries explicitly originating from LinkedIn are eligible for DELETE proposals
            if (typeof oldEdu !== 'object' || oldEdu === null || oldEdu.source !== 'linkedin') {
              continue;
            }
            const delEduId = `del_${generateEntryId('edu', oldEdu)}`;
            if (!wasDismissed(delEduId, 'education', 'DELETE', oldEdu)) {
              const nOld = normalizeEducation(oldEdu);
              const displayVal = typeof oldEdu === 'string'
                ? oldEdu
                : `${nOld.degree ? nOld.degree + ' at ' : ''}${nOld.institution || 'School'}`;
              diffs.push({
                id: delEduId,
                type: 'DELETE',
                section: 'education',
                label: `Removed Education: ${displayVal}`,
                oldVal: displayVal,
                newVal: 'Removed from LinkedIn profile',
                entry: oldEdu,
                targetIndex: j,
                status: 'pending'
              });
            }
          }
        }
      }
    }

    // 6. Skills Check
    const skillsMeta = sectionMeta.skills || { status: 'extracted', confidence: 0.9 };
    const oldSkills = new Set((approved.skills || []).map(cleanLower));
    const newSkills = (observed.skills || []).map(clean).filter(Boolean);

    if (skillsMeta.status === 'extracted' && newSkills.length > 0) {
      const addedSkills = newSkills.filter(s => !oldSkills.has(cleanLower(s)));
      if (addedSkills.length > 0) {
        const skillsId = `skills_add_${slug(addedSkills.slice(0, 3).join('_'))}`;
        if (!wasDismissed(skillsId, 'skills', 'ADD', addedSkills)) {
          diffs.push({
            id: skillsId,
            type: 'ADD',
            section: 'skills',
            label: `Added ${addedSkills.length} New Skill${addedSkills.length > 1 ? 's' : ''}`,
            oldVal: '',
            newVal: addedSkills.slice(0, 6).join(', ') + (addedSkills.length > 6 ? ` (+${addedSkills.length - 6} more)` : ''),
            fullNewVal: addedSkills.join(', '),
            skills: addedSkills,
            status: 'pending'
          });
        }
      }

      // Check for removed skills ONLY when extraction completeness is explicitly established and high confidence >= 0.85
      const isSkillsComplete = skillsMeta.isComplete === true && skillsMeta.status === 'extracted';
      if (isSkillsComplete && skillsMeta.confidence >= 0.85 && (approved.skills || []).length > 0) {
        const newSkillSet = new Set(newSkills.map(cleanLower));
        // PROVENANCE SAFETY: Only skills explicitly originating from LinkedIn are eligible for DELETE proposals
        const removedSkills = (approved.skills || []).filter(s => {
          if (typeof s === 'object' && s !== null && s.source === 'linkedin') {
            const sName = s.name || s.skill || '';
            return sName && !newSkillSet.has(cleanLower(sName));
          }
          return false;
        });
        if (removedSkills.length > 0) {
          const delSkillsId = `skills_del_${slug(removedSkills.slice(0, 3).join('_'))}`;
          if (!wasDismissed(delSkillsId, 'skills', 'DELETE', removedSkills)) {
            diffs.push({
              id: delSkillsId,
              type: 'DELETE',
              section: 'skills',
              label: `Removed ${removedSkills.length} Skill${removedSkills.length > 1 ? 's' : ''}`,
              oldVal: removedSkills.slice(0, 6).join(', ') + (removedSkills.length > 6 ? ` (+${removedSkills.length - 6} more)` : ''),
              newVal: 'Removed from LinkedIn skills',
              skills: removedSkills,
              status: 'pending'
            });
          }
        }
      }
    }

    return diffs;
  }

  /**
   * Apply an approved change to both approved profile context AND structured resumeJson
   * Safe against concurrent updates by returning updated clones.
   * Transactional: Either applies completely to correct records, or changes nothing and returns structured failure.
   *
   * @param {Object} approvedProfile
   * @param {Object} resumeJson
   * @param {Object} change - The diff item
   * @param {any} customNewVal - Optional user-edited value
   * @returns {{ success: boolean, applied: boolean, changeId: string|null, error?: string, errorCode?: string, approvedProfile: Object, resumeJson: Object }}
   */
  function applyApprovedChange(approvedProfile = {}, resumeJson = null, change, customNewVal = null) {
    const updatedApproved = JSON.parse(JSON.stringify(approvedProfile || {}));
    const updatedResume = resumeJson ? JSON.parse(JSON.stringify(resumeJson)) : {
      name: updatedApproved.userName || updatedApproved.name || '',
      headline: updatedApproved.headline || '',
      summary: updatedApproved.userBio || '',
      experience: [],
      education: [],
      skills: []
    };

    if (!change || !change.section) {
      return {
        success: false,
        applied: false,
        changeId: change?.id || null,
        error: 'Invalid proposal: missing section',
        errorCode: 'INVALID_PROPOSAL',
        approvedProfile: updatedApproved,
        resumeJson: updatedResume
      };
    }

    const valueToApply = customNewVal !== null ? customNewVal : (change.fullNewVal || change.newVal);

    switch (change.section) {
      case 'headline': {
        const hVal = clean(valueToApply);
        updatedApproved.headline = hVal;
        updatedApproved.currentTitle = hVal;
        updatedResume.headline = hVal;
        return {
          success: true,
          applied: true,
          changeId: change.id,
          approvedProfile: updatedApproved,
          resumeJson: updatedResume
        };
      }
      case 'name': {
        const nVal = clean(valueToApply);
        updatedApproved.name = nVal;
        updatedApproved.userName = nVal;
        updatedResume.name = nVal;
        return {
          success: true,
          applied: true,
          changeId: change.id,
          approvedProfile: updatedApproved,
          resumeJson: updatedResume
        };
      }
      case 'about': {
        const aVal = clean(valueToApply);
        updatedApproved.about = aVal;
        updatedApproved.userBio = aVal;
        updatedResume.summary = aVal;
        return {
          success: true,
          applied: true,
          changeId: change.id,
          approvedProfile: updatedApproved,
          resumeJson: updatedResume
        };
      }
      case 'experience': {
        if (!updatedResume.experience) updatedResume.experience = [];
        if (!updatedApproved.experienceEntries) updatedApproved.experienceEntries = [];

        const actionType = change.type || change.action;
        const matchTarget = change.targetEntry || change.oldEntry || change.entry;

        if (actionType === 'ADD' && change.entry) {
          let newEntry = typeof change.entry === 'object' ? { ...change.entry } : { title: String(valueToApply), company: '' };
          newEntry.source = 'linkedin'; // Track provenance
          if (customNewVal) {
            newEntry = parseEditedExperience(customNewVal, newEntry);
          }

          // Check for existing record before inserting
          const existsInResume = updatedResume.experience.some(e =>
            cleanLower(e.company) === cleanLower(newEntry.company) &&
            cleanLower(e.title) === cleanLower(newEntry.title) &&
            areDurationsEqual(e.duration, newEntry.duration)
          );
          const existsInApproved = updatedApproved.experienceEntries.some(e =>
            cleanLower(e.company) === cleanLower(newEntry.company) &&
            cleanLower(e.title) === cleanLower(newEntry.title) &&
            areDurationsEqual(e.duration, newEntry.duration)
          );

          if (existsInResume && existsInApproved) {
            return {
              success: false,
              applied: false,
              changeId: change.id,
              error: 'Entry already exists in experience records',
              errorCode: 'ALREADY_EXISTS',
              approvedProfile: updatedApproved,
              resumeJson: updatedResume
            };
          }

          if (!existsInResume) {
            updatedResume.experience.unshift(newEntry);
          }
          if (!existsInApproved) {
            updatedApproved.experienceEntries.unshift(newEntry);
          }

          return {
            success: true,
            applied: true,
            changeId: change.id,
            approvedProfile: updatedApproved,
            resumeJson: updatedResume
          };
        } else if (actionType === 'UPDATE' && change.entry) {
          const rRes = resolveExperienceTarget(updatedResume.experience, matchTarget, change.targetIndex);
          const aRes = resolveExperienceTarget(updatedApproved.experienceEntries, matchTarget, change.targetIndex);

          if (rRes.ambiguous || aRes.ambiguous) {
            return {
              success: false,
              applied: false,
              changeId: change.id,
              error: 'Target experience entry is ambiguous',
              errorCode: 'TARGET_AMBIGUOUS',
              approvedProfile: updatedApproved,
              resumeJson: updatedResume
            };
          }

          const rMissing = updatedResume.experience.length > 0 && rRes.index === -1;
          const aMissing = updatedApproved.experienceEntries.length > 0 && aRes.index === -1;
          const bothEmpty = updatedResume.experience.length === 0 && updatedApproved.experienceEntries.length === 0;

          if (rMissing || aMissing || bothEmpty) {
            return {
              success: false,
              applied: false,
              changeId: change.id,
              error: 'Target experience entry not found',
              errorCode: 'TARGET_MISSING',
              approvedProfile: updatedApproved,
              resumeJson: updatedResume
            };
          }

          let updatedEntry = { ...change.entry };
          if (customNewVal) {
            if (change.updateKind === 'duration') {
              updatedEntry.duration = clean(customNewVal);
              if (change.oldEntry?.title) updatedEntry.title = change.oldEntry.title;
              if (change.oldEntry?.company) updatedEntry.company = change.oldEntry.company;
            } else if (change.updateKind === 'title') {
              if (String(customNewVal).includes(' at ')) {
                const parsed = parseEditedExperience(customNewVal, updatedEntry);
                updatedEntry.title = parsed.title;
                if (parsed.company) updatedEntry.company = parsed.company;
              } else {
                updatedEntry.title = clean(customNewVal);
              }
              if (change.oldEntry?.duration && !change.entry.duration) {
                updatedEntry.duration = change.oldEntry.duration;
              }
            } else if (change.updateKind === 'both') {
              updatedEntry = parseEditedExperience(customNewVal, updatedEntry);
            } else {
              if (change.label?.toLowerCase().includes('duration')) {
                updatedEntry.duration = clean(customNewVal);
              } else {
                updatedEntry = parseEditedExperience(customNewVal, updatedEntry);
              }
            }
          }

          // In-place mutation only; NEVER unshift/insert when not resolved!
          if (rRes.index >= 0) {
            updatedResume.experience[rRes.index] = { ...updatedResume.experience[rRes.index], ...updatedEntry };
          }
          if (aRes.index >= 0) {
            updatedApproved.experienceEntries[aRes.index] = { ...updatedApproved.experienceEntries[aRes.index], ...updatedEntry };
          }

          return {
            success: true,
            applied: true,
            changeId: change.id,
            approvedProfile: updatedApproved,
            resumeJson: updatedResume
          };
        } else if (change.type === 'DELETE' || change.action === 'DELETE') {
          const matchTarget = change.entry || change.oldEntry || change.oldVal;

          const rRes = resolveExperienceTarget(updatedResume.experience, matchTarget, change.targetIndex);
          const aRes = resolveExperienceTarget(updatedApproved.experienceEntries, matchTarget, change.targetIndex);

          if (rRes.ambiguous || aRes.ambiguous) {
            return {
              success: false,
              applied: false,
              changeId: change.id,
              error: 'Target experience entry is ambiguous',
              errorCode: 'TARGET_AMBIGUOUS',
              approvedProfile: updatedApproved,
              resumeJson: updatedResume
            };
          }

          const rMissing = updatedResume.experience.length > 0 && rRes.index === -1;
          const aMissing = updatedApproved.experienceEntries.length > 0 && aRes.index === -1;
          const bothEmpty = updatedResume.experience.length === 0 && updatedApproved.experienceEntries.length === 0;

          if (rMissing || aMissing || bothEmpty) {
            return {
              success: false,
              applied: false,
              changeId: change.id,
              error: 'Target experience entry not found',
              errorCode: 'TARGET_MISSING',
              approvedProfile: updatedApproved,
              resumeJson: updatedResume
            };
          }

          if (rRes.index >= 0) updatedResume.experience.splice(rRes.index, 1);
          if (aRes.index >= 0) updatedApproved.experienceEntries.splice(aRes.index, 1);

          return {
            success: true,
            applied: true,
            changeId: change.id,
            approvedProfile: updatedApproved,
            resumeJson: updatedResume
          };
        }
        return {
          success: false,
          applied: false,
          changeId: change.id,
          error: 'Invalid experience change operation',
          errorCode: 'INVALID_PROPOSAL',
          approvedProfile: updatedApproved,
          resumeJson: updatedResume
        };
      }
      case 'education': {
        if (!updatedResume.education) updatedResume.education = [];
        if (!updatedApproved.educationEntries) updatedApproved.educationEntries = [];

        const nEntry = normalizeEducation(change.entry);
        let newEduObj = {
          institution: nEntry.institution || (typeof change.entry === 'string' ? change.entry : ''),
          degree: nEntry.degree || '',
          year: typeof change.entry === 'object' && change.entry ? (change.entry.year || '') : ''
        };
        if (customNewVal) {
          newEduObj = parseEditedEducation(customNewVal, newEduObj);
        }

        const actionType = change.type || change.action;
        const matchTarget = change.targetEntry || change.oldEntry || change.entry;

        if (actionType === 'ADD' && change.entry) {
          newEduObj.source = 'linkedin';
          const existsInResume = updatedResume.education.some(e => isEducationMatch(e, newEduObj));
          const existsInApproved = updatedApproved.educationEntries.some(e => isEducationMatch(e, newEduObj));

          if (existsInResume && existsInApproved) {
            return {
              success: false,
              applied: false,
              changeId: change.id,
              error: 'Entry already exists in education records',
              errorCode: 'ALREADY_EXISTS',
              approvedProfile: updatedApproved,
              resumeJson: updatedResume
            };
          }

          if (!existsInResume) {
            updatedResume.education.push(newEduObj);
          }
          if (!existsInApproved) {
            const approvedVal = typeof change.entry === 'string' && !customNewVal
              ? change.entry
              : newEduObj;
            updatedApproved.educationEntries.push(approvedVal);
          }
          return {
            success: true,
            applied: true,
            changeId: change.id,
            approvedProfile: updatedApproved,
            resumeJson: updatedResume
          };
        } else if (actionType === 'UPDATE' && change.entry) {
          const rRes = resolveEducationTarget(updatedResume.education, matchTarget, change.targetIndex);
          const aRes = resolveEducationTarget(updatedApproved.educationEntries, matchTarget, change.targetIndex);

          if (rRes.ambiguous || aRes.ambiguous) {
            return {
              success: false,
              applied: false,
              changeId: change.id,
              error: 'Target education entry is ambiguous',
              errorCode: 'TARGET_AMBIGUOUS',
              approvedProfile: updatedApproved,
              resumeJson: updatedResume
            };
          }

          const rMissing = updatedResume.education.length > 0 && rRes.index === -1;
          const aMissing = updatedApproved.educationEntries.length > 0 && aRes.index === -1;
          const bothEmpty = updatedResume.education.length === 0 && updatedApproved.educationEntries.length === 0;

          if (rMissing || aMissing || bothEmpty) {
            return {
              success: false,
              applied: false,
              changeId: change.id,
              error: 'Target education entry not found',
              errorCode: 'TARGET_MISSING',
              approvedProfile: updatedApproved,
              resumeJson: updatedResume
            };
          }

          const patch = buildNonEmptyPatch(newEduObj);

          if (rRes.index >= 0) {
            const existing = updatedResume.education[rRes.index];
            updatedResume.education[rRes.index] = typeof existing === 'object' && existing !== null
              ? { ...existing, ...patch }
              : { ...patch };
          }

          if (aRes.index >= 0) {
            const existing = updatedApproved.educationEntries[aRes.index];
            if (typeof existing === 'string') {
              const existingNorm = normalizeEducation(existing);
              const merged = { ...existingNorm, ...patch };
              const parts = [merged.institution || merged.school, merged.degree].filter(Boolean);
              let str = parts.join(' - ');
              if (merged.year) str += ` (${merged.year})`;
              updatedApproved.educationEntries[aRes.index] = customNewVal || str || existing;
            } else {
              updatedApproved.educationEntries[aRes.index] = { ...existing, ...patch };
            }
          }

          return {
            success: true,
            applied: true,
            changeId: change.id,
            approvedProfile: updatedApproved,
            resumeJson: updatedResume
          };
        } else if ((actionType === 'DELETE') && (change.entry || change.oldEntry || change.oldVal)) {
          const rRes = resolveEducationTarget(updatedResume.education, matchTarget, change.targetIndex);
          const aRes = resolveEducationTarget(updatedApproved.educationEntries, matchTarget, change.targetIndex);

          if (rRes.ambiguous || aRes.ambiguous) {
            return {
              success: false,
              applied: false,
              changeId: change.id,
              error: 'Target education entry is ambiguous',
              errorCode: 'TARGET_AMBIGUOUS',
              approvedProfile: updatedApproved,
              resumeJson: updatedResume
            };
          }

          const rMissing = updatedResume.education.length > 0 && rRes.index === -1;
          const aMissing = updatedApproved.educationEntries.length > 0 && aRes.index === -1;
          const bothEmpty = updatedResume.education.length === 0 && updatedApproved.educationEntries.length === 0;

          if (rMissing || aMissing || bothEmpty) {
            return {
              success: false,
              applied: false,
              changeId: change.id,
              error: 'Target education entry not found',
              errorCode: 'TARGET_MISSING',
              approvedProfile: updatedApproved,
              resumeJson: updatedResume
            };
          }

          if (rRes.index >= 0) updatedResume.education.splice(rRes.index, 1);
          if (aRes.index >= 0) updatedApproved.educationEntries.splice(aRes.index, 1);

          return {
            success: true,
            applied: true,
            changeId: change.id,
            approvedProfile: updatedApproved,
            resumeJson: updatedResume
          };
        }
        return {
          success: false,
          applied: false,
          changeId: change.id,
          error: 'Invalid education change operation',
          errorCode: 'INVALID_PROPOSAL',
          approvedProfile: updatedApproved,
          resumeJson: updatedResume
        };
      }
      case 'skills': {
        if (!updatedResume.skills) updatedResume.skills = [];
        if (!updatedApproved.skills) updatedApproved.skills = [];

        if (change.type === 'DELETE') {
          const rawToRemove = change.skills || (typeof valueToApply === 'string' ? valueToApply.split(/[,•|]+/) : []);
          if (!rawToRemove || rawToRemove.length === 0) {
            return {
              success: false,
              applied: false,
              changeId: change.id,
              error: 'No skills specified for deletion',
              errorCode: 'INVALID_PROPOSAL',
              approvedProfile: updatedApproved,
              resumeJson: updatedResume
            };
          }
          const toRemove = new Set(rawToRemove.map(cleanLower));
          updatedResume.skills = updatedResume.skills.filter(s => !toRemove.has(cleanLower(typeof s === 'object' && s ? (s.name || s.skill || '') : s)));
          updatedApproved.skills = updatedApproved.skills.filter(s => !toRemove.has(cleanLower(typeof s === 'object' && s ? (s.name || s.skill || '') : s)));

          return {
            success: true,
            applied: true,
            changeId: change.id,
            approvedProfile: updatedApproved,
            resumeJson: updatedResume
          };
        } else {
          const skillsToAdd = Array.isArray(change.skills) && !customNewVal
            ? change.skills
            : (typeof valueToApply === 'string' ? valueToApply.split(/[,•|]+/).map(clean).filter(s => s && !/\(\+\d+\s+more\)/i.test(s)) : []);

          for (const s of skillsToAdd) {
            if (!updatedResume.skills.some(existing => cleanLower(typeof existing === 'object' && existing ? (existing.name || existing.skill || '') : existing) === cleanLower(s))) {
              updatedResume.skills.push(s);
            }
            if (!updatedApproved.skills.some(existing => cleanLower(typeof existing === 'object' && existing ? (existing.name || existing.skill || '') : existing) === cleanLower(s))) {
              updatedApproved.skills.push(s);
            }
          }
          return {
            success: true,
            applied: true,
            changeId: change.id,
            approvedProfile: updatedApproved,
            resumeJson: updatedResume
          };
        }
      }
    }

    return {
      success: false,
      applied: false,
      changeId: change?.id || null,
      error: 'Unhandled or invalid change proposal',
      errorCode: 'INVALID_PROPOSAL',
      approvedProfile: updatedApproved,
      resumeJson: updatedResume
    };
  }

  /**
   * Apply all pending changes sequentially and report detailed applied vs failed counts.
   */
  function applyAllApprovedChanges(approvedProfile, resumeJson, changes, edits = {}) {
    let currentApproved = approvedProfile;
    let currentResume = resumeJson;
    const appliedChangeIds = [];
    const failedChanges = [];

    for (const change of (changes || [])) {
      const customVal = edits[change.id] || null;
      const res = applyApprovedChange(currentApproved, currentResume, change, customVal);
      if (res.success && res.applied) {
        currentApproved = res.approvedProfile;
        currentResume = res.resumeJson;
        appliedChangeIds.push(change.id);
      } else {
        failedChanges.push({
          change,
          diff: change,
          result: res,
          error: res.error,
          errorCode: res.errorCode
        });
      }
    }

    return {
      success: failedChanges.length === 0,
      appliedCount: appliedChangeIds.length,
      appliedChangeIds,
      failedChanges,
      approvedProfile: currentApproved,
      resumeJson: currentResume
    };
  }

  /**
   * Record a dismissed change using the canonical fingerprint
   * @param {Object} dismissedChangesMap
   * @param {Object} change
   * @returns {Object} Updated map
   */
  function recordDismissedChange(dismissedChangesMap = {}, change) {
    const updated = { ...dismissedChangesMap };
    if (change && change.id) {
      updated[change.id] = getChangeSignature(change);
    }
    return updated;
  }

  /**
   * Generate robust Prospect Generation Cache Key
   * Invalidation occurs whenever ANY of the 6 inputs change:
   * 1. Prospect profile fingerprint
   * 2. User approved professional context fingerprint
   * 3. Message intent / goal
   * 4. Message tone
   * 5. AI Engine mode
   * 6. Prompt / template version
   */
  async function generateGenerationCacheKey({
    prospectFingerprint,
    approvedFingerprint,
    intent,
    tone,
    mode,
    templateVersion = PROMPT_TEMPLATE_VERSION
  }) {
    const canonical = [
      prospectFingerprint || 'no_prospect',
      approvedFingerprint || 'no_approved',
      cleanLower(intent || 'networking'),
      cleanLower(tone || 'neutral'),
      cleanLower(mode || 'free'),
      clean(templateVersion)
    ].join('::');

    return await sha256(canonical);
  }

  function extractLinkedInHandle(url) {
    if (!url || typeof url !== 'string') return '';
    const match = url.toLowerCase().match(/linkedin\.com\/in\/([a-zA-Z0-9%_-]+)/);
    return match ? decodeURIComponent(match[1]).replace(/\/+$/, '') : '';
  }

  function isOwnProfileMatch(scrapedProfile, savedLinkedinUrl) {
    if (!scrapedProfile) return false;
    const savedHandle = extractLinkedInHandle(savedLinkedinUrl);
    const scrapedHandle = extractLinkedInHandle(scrapedProfile.profileUrl);

    // If a saved handle exists, the scraped profile handle MUST match it
    if (savedHandle && scrapedHandle && savedHandle !== scrapedHandle) {
      return false;
    }

    // If saved handle matches scraped handle, it is verified
    if (savedHandle && scrapedHandle && savedHandle === scrapedHandle) {
      return true;
    }

    // Otherwise, require positive confirmation from DOM owner controls
    return Boolean(scrapedProfile.isOwnProfile || scrapedProfile.connectionStatus === 'self');
  }

  return {
    sha256,
    clean,
    cleanLower,
    slug,
    generateEntryId,
    canonicalize,
    calculateProfessionalFingerprint,
    calculateActivityFingerprint,
    calculateProspectFingerprint,
    computeProfileDiff,
    applyApprovedChange,
    applyAllApprovedChanges,
    recordDismissedChange,
    getChangeSignature,
    normalizeCompanyName,
    areCompaniesMatching,
    normalizeTitle,
    areTitlesMatching,
    normalizeTitleTokens,
    areDurationsEqual,
    parseDateRange,
    buildNonEmptyPatch,
    isEligibleForLinkedInDeletion,
    resolveExperienceTarget,
    findBestExperienceIndex,
    isExperienceMatch,
    areDurationsCompatible,
    hasMeaningfulDurationEvidence,
    normalizeEducation,
    isEducationMatch,
    resolveEducationTarget,
    findBestEducationIndex,
    isFeedPostOrSpam,
    filterEligibleDiffs,
    generateGenerationCacheKey,
    extractLinkedInHandle,
    isOwnProfileMatch,
    PROMPT_TEMPLATE_VERSION
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = ProfileSync;
}
