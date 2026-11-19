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

  function isFeedPostOrSpam(text) {
    if (!text || typeof text !== 'string') return false;
    const s = text.toLowerCase();
    // Check for hashtags commonly in social/job posts (or multiple hashtags)
    if (/#\w+/.test(text) && (s.includes('#hiring') || s.includes('#freshers') || s.includes('#job') || s.includes('#ai') || s.includes('#career') || s.includes('#opportunity') || s.includes('#manpower') || s.includes('#recruitment') || s.includes('#vacancy'))) return true;
    if ((text.match(/#\w+/g) || []).length >= 2) return true;

    // Check for job advertisement markers
    if (/stipend\s*:/i.test(s) || /eligible\s+batches/i.test(s) || /who\s+can\s+apply\??/i.test(s)) return true;
    if (/we['’]re\s+hiring|we\s+are\s+hiring|freshers\s+hiring|hiring\s+alert|job\s+alert/i.test(s)) return true;
    if (/kick-start\s+your\s+career|kickstart\s+your\s+career/i.test(s)) return true;
    if (/interested\s+candidates\s+can\s+(share|email|send|apply)/i.test(s)) return true;
    if (/share\s+(your\s+)?(updated\s+)?(resume|resumes|cv)|send\s+(your\s+)?(updated\s+)?(resume|cv)/i.test(s)) return true;
    if (/tag\s+(them|someone)|share\s+this\s+opportunity/i.test(s)) return true;
    if (/know\s+someone\s+who\s+fits/i.test(s)) return true;

    // Real estate & rental spam
    if (/\b(flat|flats|apartment|apartments|house|houses|rent|renting|rental|broker|brokerage|without broker|bhk|pg|roommate|roommates)\b/i.test(s) && /\b(rent|sale|deposit|bhk|broker)\b/i.test(s)) return true;

    // Post formatting with bullet emojis + recruitment keywords
    if (/[📍🎓💰📅⏳🌟📩🚀👉🔥]/.test(text) && (s.includes('hiring') || s.includes('internship') || s.includes('batch') || s.includes('stipend') || s.includes('career') || s.includes('apply') || s.includes('opportunity') || s.includes('freshers'))) return true;

    // Post engagement calls
    if (/like\s+and\s+comment|repost\s+this|view\s+full\s+post|comment\s+below/i.test(s)) return true;

    return false;
  }

  function cleanLower(val) {
    return clean(val).toLowerCase();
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
      const inst = slug(typeof item === 'string' ? item : (item.institution || item.school || 'school'));
      const deg = slug(typeof item === 'string' ? '' : (item.degree || ''));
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

    // Helper to check if change was already dismissed with the same proposed content
    function wasDismissed(changeId, newVal) {
      if (!dismissedChanges[changeId]) return false;
      const dismissedHash = dismissedChanges[changeId];
      const newHash = clean(typeof newVal === 'object' ? JSON.stringify(newVal) : newVal);
      return dismissedHash === newHash;
    }

    // 1. Headline Check
    // Compare approved headline against observed headline (never compare bio against headline!)
    const oldHeadline = clean(approved.headline || approved.currentTitle || '');
    const newHeadline = clean(observed.headline || '');
    if (newHeadline && oldHeadline && newHeadline !== oldHeadline) {
      const changeId = 'field_headline';
      if (!wasDismissed(changeId, newHeadline)) {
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
    }

    // 2. Full Name Check
    const oldName = clean(approved.name || approved.userName || '');
    const newName = clean(observed.name || '');
    if (newName && oldName && cleanLower(newName) !== cleanLower(oldName)) {
      const changeId = 'field_name';
      if (!wasDismissed(changeId, newName)) {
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
    }

    // 3. About / Professional Summary Check
    const oldAbout = clean(approved.about || approved.summary || approved.userBio || '');
    const newAbout = clean(observed.about || observed.summary || '');
    if (newAbout && !isFeedPostOrSpam(newAbout) && oldAbout && newAbout !== oldAbout && Math.abs(newAbout.length - oldAbout.length) > 15) {
      const changeId = 'field_about';
      if (!wasDismissed(changeId, newAbout)) {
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
    }

    // 4. Experience Entries Check (Historical + Current)
    const expMeta = sectionMeta.experience || { status: 'extracted', confidence: 0.9 };
    const oldExps = approved.experienceEntries || approved.experience || [];
    const newExps = observed.experienceEntries || observed.experience || [];

    if (expMeta.status === 'extracted') {
      // Find ADD and UPDATE
      for (const newExp of newExps) {
        if (!newExp.title && !newExp.company) continue;

        // Try matching against approved entries by company and title similarity
        const match = oldExps.find(oldExp => {
          const sameComp = cleanLower(oldExp.company) === cleanLower(newExp.company);
          const sameTitle = cleanLower(oldExp.title) === cleanLower(newExp.title);
          return sameComp && sameTitle;
        });

        const entryId = generateEntryId('exp', newExp);

        if (!match) {
          // ADD: New experience entry detected
          if (!wasDismissed(entryId, newExp)) {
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
        } else {
          // UPDATE: Check if duration or title or bullets changed
          const durChanged = clean(newExp.duration) && clean(match.duration) && clean(newExp.duration) !== clean(match.duration);
          if (durChanged) {
            const updId = `upd_${entryId}`;
            if (!wasDismissed(updId, newExp)) {
              diffs.push({
                id: updId,
                type: 'UPDATE',
                section: 'experience',
                label: `Updated Position Duration: ${newExp.company}`,
                oldVal: match.duration || 'Unspecified',
                newVal: newExp.duration,
                entry: newExp,
                status: 'pending'
              });
            }
          }
        }
      }

      // Check for DELETE (Confirmed removals only when extraction has high confidence >= 0.8)
      if (expMeta.confidence >= 0.8 && oldExps.length > 0 && newExps.length > 0) {
        for (const oldExp of oldExps) {
          const stillExists = newExps.some(newExp => {
            const sameComp = cleanLower(oldExp.company) === cleanLower(newExp.company);
            const sameTitle = cleanLower(oldExp.title) === cleanLower(newExp.title);
            return sameComp || (sameTitle && cleanLower(oldExp.title).length > 6);
          });

          if (!stillExists && oldExp.company) {
            const delId = `del_${generateEntryId('exp', oldExp)}`;
            if (!wasDismissed(delId, 'removed')) {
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

    // 5. Education Entries Check
    const eduMeta = sectionMeta.education || { status: 'extracted', confidence: 0.9 };
    const oldEdus = approved.educationEntries || approved.education || [];
    const newEdus = observed.educationEntries || observed.education || [];

    if (eduMeta.status === 'extracted') {
      for (const newEdu of newEdus) {
        const newInst = cleanLower(typeof newEdu === 'string' ? newEdu : (newEdu.institution || newEdu.school || ''));
        const newDeg = cleanLower(typeof newEdu === 'string' ? '' : (newEdu.degree || ''));
        if (!newInst) continue;

        const exists = oldEdus.some(oldEdu => {
          const oldInst = cleanLower(typeof oldEdu === 'string' ? oldEdu : (oldEdu.institution || oldEdu.school || ''));
          const oldDeg = cleanLower(typeof oldEdu === 'string' ? '' : (oldEdu.degree || ''));
          return (oldInst && newInst.includes(oldInst)) || (newDeg && oldDeg && newDeg === oldDeg);
        });

        if (!exists) {
          const eduId = generateEntryId('edu', newEdu);
          if (!wasDismissed(eduId, newEdu)) {
            const displayVal = typeof newEdu === 'string' ? newEdu : `${newEdu.degree ? newEdu.degree + ' at ' : ''}${newEdu.institution || 'School'}`;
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
        if (!wasDismissed(skillsId, addedSkills)) {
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
          const newEntry = typeof change.entry === 'object' ? change.entry : { title: String(valueToApply), company: '' };
          // Prepend to approved experience and resume experience
          updatedResume.experience.unshift(newEntry);
          updatedApproved.experienceEntries.unshift(newEntry);
        } else if (change.type === 'UPDATE' && change.entry) {
          const matchIndex = updatedResume.experience.findIndex(e =>
            cleanLower(e.company) === cleanLower(change.entry.company) &&
            cleanLower(e.title) === cleanLower(change.entry.title)
          );
          if (matchIndex >= 0) {
            updatedResume.experience[matchIndex] = { ...updatedResume.experience[matchIndex], ...change.entry };
          }
        } else if (change.type === 'DELETE' && change.entry) {
          updatedResume.experience = updatedResume.experience.filter(e =>
            !(cleanLower(e.company) === cleanLower(change.entry.company) && cleanLower(e.title) === cleanLower(change.entry.title))
          );
          updatedApproved.experienceEntries = updatedApproved.experienceEntries.filter(e =>
            !(cleanLower(e.company) === cleanLower(change.entry.company) && cleanLower(e.title) === cleanLower(change.entry.title))
          );
        }
        break;
      }
      case 'education': {
        if (!updatedResume.education) updatedResume.education = [];
        if (!updatedApproved.educationEntries) updatedApproved.educationEntries = [];

        if (change.type === 'ADD' && change.entry) {
          const newEdu = typeof change.entry === 'object' ? change.entry : { degree: String(valueToApply), institution: '' };
          updatedResume.education.push(newEdu);
          updatedApproved.educationEntries.push(newEdu);
        }
        break;
      }
      case 'skills': {
        if (!updatedResume.skills) updatedResume.skills = [];
        if (!updatedApproved.skills) updatedApproved.skills = [];

        const skillsToAdd = Array.isArray(change.skills)
          ? change.skills
          : (typeof valueToApply === 'string' ? valueToApply.split(/[,•|]+/).map(clean).filter(Boolean) : []);

        for (const s of skillsToAdd) {
          if (!updatedResume.skills.includes(s)) updatedResume.skills.push(s);
          if (!updatedApproved.skills.includes(s)) updatedApproved.skills.push(s);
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
   * Record a dismissed change so the user is not nagged again
   * @param {Object} dismissedChangesMap
   * @param {Object} change
   * @returns {Object} Updated map
   */
  function recordDismissedChange(dismissedChangesMap = {}, change) {
    const updated = { ...dismissedChangesMap };
    if (change && change.id) {
      const val = clean(typeof change.newVal === 'object' ? JSON.stringify(change.newVal) : change.newVal);
      updated[change.id] = val;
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
    generateGenerationCacheKey,
    PROMPT_TEMPLATE_VERSION
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = ProfileSync;
}
