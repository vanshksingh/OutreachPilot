'use strict';

// Profile Sync and Resume Diff Engine
// Computes selective hash on core career fields (ignoring posts/activity),
// and detects diffs between live profile and saved resume.

const ProfileSync = (() => {

  /**
   * Fast selective 32-bit FNV-1a hash of substantive career data
   * Explicitly ignores activity feeds, recent posts, connection counts, and ephemeral UI text
   */
  function calculateSelectiveHash(profileOrResume) {
    if (!profileOrResume) return '0';

    const clean = (val) => String(val || '').toLowerCase().replace(/\s+/g, ' ').trim();

    // Collect ONLY core career components
    const pieces = [
      clean(profileOrResume.name),
      clean(profileOrResume.headline),
      clean(profileOrResume.about || profileOrResume.summary),
      clean(profileOrResume.location)
    ];

    // Experience entries
    const expList = profileOrResume.experienceEntries || profileOrResume.experience || [];
    expList.forEach(exp => {
      pieces.push(clean(exp.title));
      pieces.push(clean(exp.company));
      const bullets = exp.bullets || [];
      bullets.forEach(b => pieces.push(clean(b)));
    });

    // Education
    const eduList = profileOrResume.educationEntries || profileOrResume.education || [];
    eduList.forEach(edu => {
      if (typeof edu === 'string') {
        pieces.push(clean(edu));
      } else {
        pieces.push(clean(edu.degree));
        pieces.push(clean(edu.institution));
      }
    });

    // Skills
    const skills = profileOrResume.skills || [];
    skills.map(clean).sort().forEach(s => pieces.push(s));

    const payload = pieces.join('|').replace(/[\u2014\u2013]/g, '-');

    // FNV-1a 32-bit hash algorithm
    let hash = 0x811c9dc5;
    for (let i = 0; i < payload.length; i++) {
      hash ^= payload.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16);
  }

  /**
   * Detect substantive changes between existing stored profile and live scraped profile
   */
  function computeProfileDiff(oldData = {}, newData = {}) {
    const diffs = [];

    // Headline check
    const oldHeadline = (oldData.headline || '').trim();
    const newHeadline = (newData.headline || '').trim();
    if (newHeadline && oldHeadline && oldHeadline !== newHeadline) {
      diffs.push({
        type: 'headline',
        label: 'Headline Changed',
        oldVal: oldHeadline,
        newVal: newHeadline
      });
    }

    // Current Title / Company check
    const oldTitle = oldData.currentTitle || (oldData.experience?.[0]?.title) || '';
    const newTitle = newData.currentTitle || (newData.experienceEntries?.[0]?.title) || '';
    if (newTitle && oldTitle && oldTitle !== newTitle) {
      diffs.push({
        type: 'role',
        label: 'Current Role Updated',
        oldVal: oldTitle,
        newVal: newTitle
      });
    }

    // Company check
    const oldComp = oldData.currentCompany || (oldData.experience?.[0]?.company) || '';
    const newComp = newData.currentCompany || (newData.experienceEntries?.[0]?.company) || '';
    if (newComp && oldComp && oldComp !== newComp) {
      diffs.push({
        type: 'company',
        label: 'Company Updated',
        oldVal: oldComp,
        newVal: newComp
      });
    }

    // Summary / About check
    const oldBio = (oldData.userBio || oldData.summary || oldData.about || '').trim();
    const newBio = (newData.about || newData.summary || '').trim();
    if (newBio && oldBio && oldBio !== newBio && Math.abs(newBio.length - oldBio.length) > 10) {
      diffs.push({
        type: 'bio',
        label: 'Professional Bio Refreshed',
        oldVal: oldBio.slice(0, 80) + '...',
        newVal: newBio.slice(0, 80) + '...'
      });
    }

    // New experience entry detected
    const oldExps = oldData.experienceEntries || oldData.experience || [];
    const newExps = newData.experienceEntries || newData.experience || [];
    if (newExps.length > 0 && oldExps.length > 0) {
      const firstNew = newExps[0];
      const hasMatchInOld = oldExps.some(e =>
        (e.title || '').toLowerCase() === (firstNew.title || '').toLowerCase() &&
        (e.company || '').toLowerCase() === (firstNew.company || '').toLowerCase()
      );
      if (!hasMatchInOld && firstNew.title) {
        diffs.push({
          type: 'new_experience',
          label: 'New Career Position Detected',
          oldVal: 'None',
          newVal: `${firstNew.title} at ${firstNew.company || 'New Organization'}`
        });
      }
    }

    // Skills check
    const oldSkills = new Set((oldData.skills || []).map(s => String(s).toLowerCase().trim()));
    const newSkills = (newData.skills || []).map(s => String(s).trim()).filter(Boolean);
    const addedSkills = newSkills.filter(s => !oldSkills.has(s.toLowerCase()));
    if (addedSkills.length > 0) {
      diffs.push({
        type: 'skills',
        label: `Added ${addedSkills.length} New Skill${addedSkills.length > 1 ? 's' : ''}`,
        oldVal: '',
        newVal: addedSkills.slice(0, 5).join(', ')
      });
    }

    return diffs;
  }

  return {
    calculateSelectiveHash,
    computeProfileDiff
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = ProfileSync;
}
