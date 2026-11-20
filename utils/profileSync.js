'use strict';

/**
 * Hubloop Profile Synchronization & Fingerprint Diff Engine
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

  /**
   * Conservative job title normalization
   */
  function normalizeTitle(title) {
    if (!title) return '';
    let s = cleanLower(title);
    s = s.replace(/\b(sr|snr)\b\.?/gi, 'senior')
         .replace(/\b(jr)\b\.?/gi, 'junior')
         .replace(/[^\w\s]/g, ' ')
         .replace(/\s+/g, ' ')
         .trim();
    return s;
  }

  function areTitlesMatching(t1, t2) {
    const n1 = normalizeTitle(t1);
    const n2 = normalizeTitle(t2);
    if (!n1 || !n2) return false;
    if (n1 === n2) return true;

    const tokens1 = n1.split(' ').filter(t => t.length > 2);
    const tokens2 = n2.split(' ').filter(t => t.length > 2);
    if (tokens1.length === 0 || tokens2.length === 0) return false;

    const set2 = new Set(tokens2);
    const intersection = tokens1.filter(t => set2.has(t));
    return intersection.length >= Math.min(tokens1.length, tokens2.length) && intersection.length >= 2;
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

    // 5. Post engagement calls
    if (/like\s+and\s+comment|repost\s+this|view\s+full\s+post|comment\s+below/i.test(s)) return true;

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
      'timestamp', 'time', 'avatarUrl', 'profileUrl',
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
          newExpMatches.set(newExp, { type: 'EXACT', match: oldExps[oldIdx] });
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
            newExpMatches.set(newExp, { type: 'TITLE_UPDATE', match: chosen.exp });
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
          const durChanged = clean(newExp.duration) && clean(match.duration) && clean(newExp.duration) !== clean(match.duration);
          if (durChanged) {
            const updId = `upd_${entryId}`;
            if (!wasDismissed(updId, 'experience', 'UPDATE', newExp)) {
              diffs.push({
                id: updId,
                type: 'UPDATE',
                section: 'experience',
                label: `Updated Position Duration: ${newExp.company}`,
                oldVal: match.duration || 'Unspecified',
                newVal: newExp.duration,
                entry: newExp,
                oldEntry: match,
                status: 'pending'
              });
            }
          }
        } else if (matchInfo.type === 'TITLE_UPDATE') {
          // UPDATE: Title changed (and possibly duration as well) at same company
          const match = matchInfo.match;
          const hasTitleChange = cleanLower(match.title) !== cleanLower(newExp.title);
          const hasDurChange = clean(newExp.duration) && clean(match.duration) && clean(newExp.duration) !== clean(match.duration);
          if (hasTitleChange || hasDurChange) {
            const updId = `upd_${entryId}`;
            if (!wasDismissed(updId, 'experience', 'UPDATE', newExp)) {
              const label = hasTitleChange && hasDurChange
                ? `Updated Role & Duration: ${newExp.company}`
                : hasTitleChange
                  ? `Updated Role Title: ${newExp.company}`
                  : `Updated Position Duration: ${newExp.company}`;
              diffs.push({
                id: updId,
                type: 'UPDATE',
                section: 'experience',
                label,
                oldVal: `${match.title || 'Role'}${match.duration ? ' (' + match.duration + ')' : ''}`,
                newVal: `${newExp.title || 'Role'}${newExp.duration ? ' (' + newExp.duration + ')' : ''}`,
                entry: newExp,
                oldEntry: match,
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
            skills: addedSkills,
            status: 'pending'
          });
        }
      }

      // Check for removed skills ONLY when extraction completeness is explicitly established and high confidence >= 0.85
      const isSkillsComplete = skillsMeta.isComplete === true && skillsMeta.status === 'extracted';
      if (isSkillsComplete && skillsMeta.confidence >= 0.85 && (approved.skills || []).length > 0) {
        const newSkillSet = new Set(newSkills.map(cleanLower));
        const removedSkills = (approved.skills || []).filter(s => s && !newSkillSet.has(cleanLower(s)));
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
   *
   * @param {Object} approvedProfile
   * @param {Object} resumeJson
   * @param {Object} change - The diff item
   * @param {any} customNewVal - Optional user-edited value
   * @returns {{ approvedProfile: Object, resumeJson: Object }}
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
      return { approvedProfile: updatedApproved, resumeJson: updatedResume };
    }

    const valueToApply = customNewVal !== null ? customNewVal : (change.fullNewVal || change.newVal);

    switch (change.section) {
      case 'headline': {
        const hVal = clean(valueToApply);
        updatedApproved.headline = hVal;
        updatedApproved.currentTitle = hVal;
        updatedResume.headline = hVal;
        break;
      }
      case 'name': {
        const nVal = clean(valueToApply);
        updatedApproved.name = nVal;
        updatedApproved.userName = nVal;
        updatedResume.name = nVal;
        break;
      }
      case 'about': {
        const aVal = clean(valueToApply);
        updatedApproved.about = aVal;
        updatedApproved.userBio = aVal;
        updatedResume.summary = aVal;
        break;
      }
      case 'experience': {
        if (!updatedResume.experience) updatedResume.experience = [];
        if (!updatedApproved.experienceEntries) updatedApproved.experienceEntries = [];

        if (change.type === 'ADD' && change.entry) {
          let newEntry = typeof change.entry === 'object' ? { ...change.entry } : { title: String(valueToApply), company: '' };
          if (customNewVal) {
            newEntry = parseEditedExperience(customNewVal, newEntry);
          }
          updatedResume.experience.unshift(newEntry);
          updatedApproved.experienceEntries.unshift(newEntry);
        } else if (change.type === 'UPDATE' && change.entry) {
          let updatedEntry = { ...change.entry };
          if (customNewVal) {
            if (change.section === 'experience' && (change.id.startsWith('upd_') || change.label?.includes('Duration'))) {
              if (String(customNewVal).includes(' at ')) {
                updatedEntry = parseEditedExperience(customNewVal, updatedEntry);
              } else {
                updatedEntry.duration = clean(customNewVal);
              }
            } else {
              updatedEntry = parseEditedExperience(customNewVal, updatedEntry);
            }
          }

          // Update in resumeJson.experience
          const rIndex = updatedResume.experience.findIndex(e =>
            (change.oldEntry && (isExperienceMatch(e, change.oldEntry) || (cleanLower(e.company) === cleanLower(change.oldEntry.company) && cleanLower(e.title) === cleanLower(change.oldEntry.title)))) ||
            isExperienceMatch(e, change.entry) ||
            (cleanLower(e.company) === cleanLower(change.entry.company) && cleanLower(e.title) === cleanLower(change.entry.title))
          );
          if (rIndex >= 0) {
            updatedResume.experience[rIndex] = { ...updatedResume.experience[rIndex], ...updatedEntry };
          } else {
            updatedResume.experience.unshift(updatedEntry);
          }

          // Dual-representation consistency fix: Update in approvedProfile.experienceEntries
          const aIndex = updatedApproved.experienceEntries.findIndex(e =>
            (change.oldEntry && (isExperienceMatch(e, change.oldEntry) || (cleanLower(e.company) === cleanLower(change.oldEntry.company) && cleanLower(e.title) === cleanLower(change.oldEntry.title)))) ||
            isExperienceMatch(e, change.entry) ||
            (cleanLower(e.company) === cleanLower(change.entry.company) && cleanLower(e.title) === cleanLower(change.entry.title))
          );
          if (aIndex >= 0) {
            updatedApproved.experienceEntries[aIndex] = { ...updatedApproved.experienceEntries[aIndex], ...updatedEntry };
          } else {
            updatedApproved.experienceEntries.unshift(updatedEntry);
          }
        } else if (change.type === 'DELETE' && change.entry) {
          const matchTarget = change.entry;
          updatedResume.experience = updatedResume.experience.filter(e =>
            !(isExperienceMatch(e, matchTarget) || (cleanLower(e.company) === cleanLower(matchTarget.company) && cleanLower(e.title) === cleanLower(matchTarget.title)))
          );
          updatedApproved.experienceEntries = updatedApproved.experienceEntries.filter(e =>
            !(isExperienceMatch(e, matchTarget) || (cleanLower(e.company) === cleanLower(matchTarget.company) && cleanLower(e.title) === cleanLower(matchTarget.title)))
          );
        }
        break;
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

        const matchTarget = change.oldEntry || change.entry;

        if (change.type === 'ADD' && change.entry) {
          updatedResume.education.push(newEduObj);
          const approvedVal = typeof change.entry === 'string' && !customNewVal
            ? change.entry
            : newEduObj;
          updatedApproved.educationEntries.push(approvedVal);
        } else if (change.type === 'UPDATE' && change.entry) {
          // 1. Update in resumeJson.education (structured object)
          const rIdx = updatedResume.education.findIndex(e => isEducationMatch(e, matchTarget));
          if (rIdx >= 0) {
            const existing = updatedResume.education[rIdx];
            updatedResume.education[rIdx] = typeof existing === 'object' && existing !== null
              ? { ...existing, ...newEduObj }
              : newEduObj;
          } else {
            updatedResume.education.push(newEduObj);
          }

          // 2. Update in approvedProfile.educationEntries
          const aIdx = updatedApproved.educationEntries.findIndex(e => isEducationMatch(e, matchTarget));
          if (aIdx >= 0) {
            const existing = updatedApproved.educationEntries[aIdx];
            if (typeof existing === 'string') {
              updatedApproved.educationEntries[aIdx] = customNewVal || (newEduObj.degree ? `${newEduObj.institution} - ${newEduObj.degree}` : newEduObj.institution);
            } else {
              updatedApproved.educationEntries[aIdx] = { ...existing, ...newEduObj };
            }
          } else {
            updatedApproved.educationEntries.push(typeof change.entry === 'string' && !customNewVal ? change.entry : newEduObj);
          }
        } else if (change.type === 'DELETE' && change.entry) {
          updatedResume.education = updatedResume.education.filter(e => !isEducationMatch(e, matchTarget));
          updatedApproved.educationEntries = updatedApproved.educationEntries.filter(e => !isEducationMatch(e, matchTarget));
        }
        break;
      }
      case 'skills': {
        if (!updatedResume.skills) updatedResume.skills = [];
        if (!updatedApproved.skills) updatedApproved.skills = [];

        if (change.type === 'DELETE') {
          const toRemove = new Set((change.skills || (typeof valueToApply === 'string' ? valueToApply.split(/[,•|]+/) : [])).map(cleanLower));
          updatedResume.skills = updatedResume.skills.filter(s => !toRemove.has(cleanLower(s)));
          updatedApproved.skills = updatedApproved.skills.filter(s => !toRemove.has(cleanLower(s)));
        } else {
          const skillsToAdd = Array.isArray(change.skills) && !customNewVal
            ? change.skills
            : (typeof valueToApply === 'string' ? valueToApply.split(/[,•|]+/).map(clean).filter(Boolean) : []);

          for (const s of skillsToAdd) {
            if (!updatedResume.skills.some(existing => cleanLower(existing) === cleanLower(s))) {
              updatedResume.skills.push(s);
            }
            if (!updatedApproved.skills.some(existing => cleanLower(existing) === cleanLower(s))) {
              updatedApproved.skills.push(s);
            }
          }
        }
        break;
      }
    }

    return { approvedProfile: updatedApproved, resumeJson: updatedResume };
  }

  /**
   * Apply all pending changes
   */
  function applyAllApprovedChanges(approvedProfile, resumeJson, changes, edits = {}) {
    let currentApproved = approvedProfile;
    let currentResume = resumeJson;

    for (const change of (changes || [])) {
      const customVal = edits[change.id] || null;
      const res = applyApprovedChange(currentApproved, currentResume, change, customVal);
      currentApproved = res.approvedProfile;
      currentResume = res.resumeJson;
    }

    return { approvedProfile: currentApproved, resumeJson: currentResume };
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
    isExperienceMatch,
    areDurationsCompatible,
    hasMeaningfulDurationEvidence,
    normalizeEducation,
    isEducationMatch,
    isFeedPostOrSpam,
    filterEligibleDiffs,
    generateGenerationCacheKey,
    PROMPT_TEMPLATE_VERSION
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = ProfileSync;
}
