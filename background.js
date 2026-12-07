'use strict';

/**
 * OutreachPilot - Background Service Worker
 * Coordinates message routing, AI generation dispatching, and profile synchronization.
 */

importScripts('utils/cache.js', 'utils/profileSync.js', 'utils/aiEngine.js');

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

  if (message.action === 'scrapeProfile') {
    handleScrapeProfile(sendResponse);
    return true;
  }

  if (message.action === 'generateMessage') {
    handleGenerateMessage(message.data, sendResponse);
    return true;
  }

  if (message.action === 'ownProfileDetected') {
    handleOwnProfileDetected(message.data).then(() => {
      sendResponse({ received: true });
    }).catch(err => {
      sendResponse({ received: false, error: err.message });
    });
    return true;
  }

  if (message.type === 'TEST_API_KEY' || message.type === 'VALIDATE_KEY') {
    handleTestApiKey(message.payload, sendResponse);
    return true;
  }

  if (message.type === 'APPROVE_CHANGE') {
    handleApproveChange(message.payload, sendResponse);
    return true;
  }

  if (message.type === 'REJECT_CHANGE') {
    handleRejectChange(message.payload, sendResponse);
    return true;
  }

  if (message.type === 'APPROVE_ALL_CHANGES') {
    handleApproveAllChanges(message.payload, sendResponse);
    return true;
  }

  if (message.type === 'RESET_PROFILE') {
    handleResetProfile(sendResponse);
    return true;
  }

  if (message.type === 'SAVE_PROFILE') {
    handleSaveProfileBackground(message.payload, sendResponse);
    return true;
  }

  if (message.type === 'SAVE_RESUME') {
    handleSaveResumeBackground(message.payload, sendResponse);
    return true;
  }

  if (message.type === 'SAVE_RECENT') {
    Cache.addContact(message.payload).then(() => {
      sendResponse({ status: 'saved' });
    }).catch(() => {
      sendResponse({ status: 'error' });
    });
    return true;
  }

  if (message.type === 'GET_RECENT') {
    Cache.getContacts().then((contacts) => {
      sendResponse({ contacts: contacts || [] });
    }).catch(() => {
      sendResponse({ contacts: [] });
    });
    return true;
  }
});

// ─── Scrape Active Profile ───────────────────────────────────────────────────

async function handleScrapeProfile(sendResponse) {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (!tab) throw new Error('No active tab found.');
    if (!tab.url || !tab.url.includes('linkedin.com')) {
      throw new Error('Please navigate to a LinkedIn profile page first.');
    }

    let result = null;

    // Tier 1: Try sending message to existing content script
    try {
      result = await chrome.tabs.sendMessage(tab.id, { action: 'scrapeProfile' });
    } catch (_) {}

    // Tier 2: If message failed or returned an error, inject content_script.js and retry
    if (!result?.success) {
      try {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content_script.js'] });
        await new Promise(r => setTimeout(r, 250));
        result = await chrome.tabs.sendMessage(tab.id, { action: 'scrapeProfile' });
      } catch (_) {}
    }

    if (!result?.success) {
      throw new Error(result?.error || 'Scrape failed. Please refresh your LinkedIn profile tab.');
    }

    const response = result;
    const profile = response?.data || response;
    sendResponse({ success: true, data: profile });
  } catch (err) {
    sendResponse({ success: false, error: err.message });
  }
}

// ─── Provider Health Checks ──────────────────────────────────────────────────

async function handleTestApiKey(payload = {}, sendResponse) {
  const key = (payload.apiKey || payload.key || '').trim();
  if (!key) {
    sendResponse({ valid: false, reason: 'Please enter an Anthropic API key.' });
    return;
  }
  const result = await AiEngine.testAnthropicKey(key);
  sendResponse(result);
}

// ─── Quick Generation Dispatcher ─────────────────────────────────────────────

async function handleGenerateMessage(data, sendResponse) {
  try {
    const { profileData, settings = {}, messageType, tone, customPrompt, extraContext } = data;
    const engineMode = settings.engineMode || 'free';
    const apiKey = (settings.userApiKey || '').trim();
    let webllmModel = (settings.webllmModel || AiEngine.DEFAULT_WEBLLM_MODEL).trim();
    if (webllmModel.includes('Llama-3.2')) {
      webllmModel = 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC';
    }

    const result = await AiEngine.generateMessage({
      engineMode,
      apiKey,
      webllmModel,
      prospect: profileData,
      user: settings,
      messageType,
      tone,
      customPrompt,
      extraContext,
      allowFallback: true
    });

    sendResponse({
      success: true,
      generatedMessage: result.text,
      engineUsed: result.engineUsed,
      wasFallback: result.wasFallback || false,
      fallbackReason: result.fallbackReason
    });
  } catch (err) {
    sendResponse({ success: false, error: err.message });
  }
}

// ─── Profile Synchronization & Change Detection ──────────────────────────────
// Centralized queue to serialize background sync and popup approvals, eliminating race conditions.
let profileSyncQueue = Promise.resolve();
function runSequentially(fn) {
  const op = profileSyncQueue.then(() => fn());
  profileSyncQueue = op.catch(err => {
    console.error('[OutreachPilot Background Queue Error]:', err);
  });
  return op;
}

const isFeedPostOrSpam = ProfileSync.isFeedPostOrSpam;

async function handleOwnProfileDetected(profile) {
  if (!profile) return;

  return runSequentially(async () => {
    // Sanitize observed profile so feed posts/job spam are never captured
    if (isFeedPostOrSpam(profile.about)) profile.about = '';
    if (isFeedPostOrSpam(profile.headline)) profile.headline = '';

    const res = await new Promise(r => chrome.storage.local.get([
      'userName', 'userBio', 'userLinkedinUrl', 'resumeLink', 'resumeJson',
      'approvedProfile', 'savedProfileHash', 'dismissedChanges', 'pendingProfileUpdate'
    ], r));

    // Guard: strictly ignore profiles that do not match user's own profile
    if (!ProfileSync.isOwnProfileMatch(profile, res.userLinkedinUrl)) {
      console.warn('[OutreachPilot Background] Rejected ownProfileDetected for non-matching profile:', profile.profileUrl);
      return;
    }

    const updates = {
      observedProfile: profile,
      selfProfileData: profile
    };

    // Non-destructive: Existing approved user information is never cleared by spam filters
    const existingApproved = res.approvedProfile || {
      name: res.userName || '',
      headline: res.approvedProfile?.headline || '',
      about: res.approvedProfile?.about || res.userBio || '',
      experienceEntries: res.resumeJson?.experience || [],
      educationEntries: res.resumeJson?.education || [],
      skills: res.resumeJson?.skills || []
    };

    const newHash = await ProfileSync.calculateProfessionalFingerprint(profile);

    if (profile.profileUrl) {
      updates.userLinkedinUrl = profile.profileUrl;
    }

    // Check if user has an existing approved profile
    const hasExistingContext = Boolean(res.userName || res.userBio || res.approvedProfile || res.resumeJson);
    const rawDiffs = ProfileSync.computeProfileDiff(hasExistingContext ? existingApproved : {}, profile, {
      sectionMeta: profile.sectionMeta || {},
      dismissedChanges: res.dismissedChanges || {}
    });

    const eligibleDiffs = ProfileSync.filterEligibleDiffs(rawDiffs);

    if (eligibleDiffs.length > 0) {
      updates.pendingProfileUpdate = {
        diffs: eligibleDiffs,
        newProfile: profile,
        newHash,
        timestamp: Date.now()
      };
      chrome.action.setBadgeText({ text: String(eligibleDiffs.length) });
      chrome.action.setBadgeBackgroundColor({ color: '#2563EB' });
    } else {
      // Reconcile: If zero eligible diffs, clear any stale pending updates and badge
      updates.pendingProfileUpdate = null;
      updates.savedProfileHash = newHash;
      chrome.action.setBadgeText({ text: '' });
    }

    await new Promise(r => chrome.storage.local.set(updates, r));
  });
}

// ─── Atomic Change Approval and Rejection ────────────────────────────────────

async function handleApproveChange(payload = {}, sendResponse) {
  const { changeId, customNewVal } = payload;
  runSequentially(async () => {
    try {
      const res = await new Promise(r => chrome.storage.local.get([
        'approvedProfile', 'resumeJson', 'pendingProfileUpdate', 'userName', 'userBio'
      ], r));

      const update = res.pendingProfileUpdate;
      if (!update || !update.diffs) {
        sendResponse({ success: false, error: 'No pending updates found.' });
        return;
      }

      const change = update.diffs.find(d => d.id === changeId);
      if (!change) {
        sendResponse({ success: false, error: 'Change item not found.' });
        return;
      }

      const currentApproved = res.approvedProfile || {
        userName: res.userName || '',
        name: res.userName || '',
        headline: res.approvedProfile?.headline || '',
        userBio: res.userBio || '',
        about: res.approvedProfile?.about || res.userBio || '',
        experienceEntries: res.resumeJson?.experience || [],
        educationEntries: res.resumeJson?.education || [],
        skills: res.resumeJson?.skills || []
      };

      const applyRes = ProfileSync.applyApprovedChange(
        currentApproved,
        res.resumeJson,
        change,
        customNewVal
      );

      if (!applyRes || !applyRes.success || !applyRes.applied) {
        sendResponse({
          success: false,
          error: applyRes?.error || 'Failed to apply change: target not resolved or ambiguous',
          errorCode: applyRes?.errorCode || 'APPLY_FAILED'
        });
        return;
      }

      const approvedProfile = applyRes.approvedProfile;
      const resumeJson = applyRes.resumeJson;

      // Remove approved change from diffs only upon confirmed success
      const remainingDiffs = update.diffs.filter(d => d.id !== changeId);
      const storageUpdates = {
        approvedProfile,
        resumeJson,
        userName: approvedProfile.userName || approvedProfile.name || res.userName || '',
        userBio: approvedProfile.userBio || approvedProfile.about || res.userBio || ''
      };

      if (remainingDiffs.length > 0) {
        storageUpdates.pendingProfileUpdate = {
          ...update,
          diffs: remainingDiffs
        };
        chrome.action.setBadgeText({ text: String(remainingDiffs.length) });
      } else {
        storageUpdates.pendingProfileUpdate = null;
        storageUpdates.savedProfileHash = update.newHash;
        chrome.action.setBadgeText({ text: '' });
      }

      await new Promise(r => chrome.storage.local.set(storageUpdates, r));
      sendResponse({
        success: true,
        remainingCount: remainingDiffs.length,
        approvedProfile,
        resumeJson
      });
    } catch (err) {
      sendResponse({ success: false, error: err.message || 'Approval failed' });
    }
  }).catch(err => {
    try {
      sendResponse({ success: false, error: err.message || 'Operation failed' });
    } catch (_) {}
  });
}

async function handleRejectChange(payload = {}, sendResponse) {
  const { changeId } = payload;
  runSequentially(async () => {
    try {
      const res = await new Promise(r => chrome.storage.local.get([
        'pendingProfileUpdate', 'dismissedChanges'
      ], r));

      const update = res.pendingProfileUpdate;
      if (!update || !update.diffs) {
        sendResponse({ success: false, error: 'No pending updates found.' });
        return;
      }

      const change = update.diffs.find(d => d.id === changeId);
      const dismissedChanges = ProfileSync.recordDismissedChange(res.dismissedChanges || {}, change);
      const remainingDiffs = update.diffs.filter(d => d.id !== changeId);

      const storageUpdates = {
        dismissedChanges
      };

      if (remainingDiffs.length > 0) {
        storageUpdates.pendingProfileUpdate = {
          ...update,
          diffs: remainingDiffs
        };
        chrome.action.setBadgeText({ text: String(remainingDiffs.length) });
      } else {
        storageUpdates.pendingProfileUpdate = null;
        chrome.action.setBadgeText({ text: '' });
      }

      await new Promise(r => chrome.storage.local.set(storageUpdates, r));
      sendResponse({ success: true, remainingCount: remainingDiffs.length });
    } catch (err) {
      sendResponse({ success: false, error: err.message || 'Rejection failed' });
    }
  }).catch(err => {
    try {
      sendResponse({ success: false, error: err.message || 'Operation failed' });
    } catch (_) {}
  });
}

async function handleApproveAllChanges(payload = {}, sendResponse) {
  const edits = payload.edits || {};
  runSequentially(async () => {
    try {
      const res = await new Promise(r => chrome.storage.local.get([
        'approvedProfile', 'resumeJson', 'pendingProfileUpdate', 'userName', 'userBio'
      ], r));

      const update = res.pendingProfileUpdate;
      if (!update || !update.diffs || update.diffs.length === 0) {
        sendResponse({ success: false, error: 'No pending updates found.' });
        return;
      }

      // Strictly approve only eligible diffs (prevents hidden diffs from being approved)
      const eligibleDiffs = ProfileSync.filterEligibleDiffs(update.diffs);
      if (eligibleDiffs.length === 0) {
        await new Promise(r => chrome.storage.local.set({ pendingProfileUpdate: null }, r));
        chrome.action.setBadgeText({ text: '' });
        sendResponse({ success: true, remainingCount: 0 });
        return;
      }

      const currentApproved = res.approvedProfile || {
        userName: res.userName || '',
        name: res.userName || '',
        headline: res.approvedProfile?.headline || '',
        userBio: res.userBio || '',
        about: res.approvedProfile?.about || res.userBio || '',
        experienceEntries: res.resumeJson?.experience || [],
        educationEntries: res.resumeJson?.education || [],
        skills: res.resumeJson?.skills || []
      };

      const applyAllRes = ProfileSync.applyAllApprovedChanges(
        currentApproved,
        res.resumeJson,
        eligibleDiffs,
        edits
      );

      const approvedProfile = applyAllRes.approvedProfile;
      const resumeJson = applyAllRes.resumeJson;
      const appliedSet = new Set(applyAllRes.appliedChangeIds || []);

      // Keep failed proposals pending; only remove successfully applied proposals
      const remainingDiffs = update.diffs.filter(d => !appliedSet.has(d.id));

      const storageUpdates = {
        approvedProfile,
        resumeJson,
        userName: approvedProfile.userName || approvedProfile.name || res.userName || '',
        userBio: approvedProfile.userBio || approvedProfile.about || res.userBio || ''
      };

      if (remainingDiffs.length > 0) {
        storageUpdates.pendingProfileUpdate = {
          ...update,
          diffs: remainingDiffs
        };
        chrome.action.setBadgeText({ text: String(remainingDiffs.length) });
      } else {
        storageUpdates.pendingProfileUpdate = null;
        storageUpdates.savedProfileHash = update.newHash;
        chrome.action.setBadgeText({ text: '' });
      }

      await new Promise(r => chrome.storage.local.set(storageUpdates, r));
      sendResponse({
        success: true,
        appliedCount: applyAllRes.appliedCount || 0,
        failedCount: (applyAllRes.failedChanges || []).length,
        failedChanges: applyAllRes.failedChanges || [],
        remainingCount: remainingDiffs.length,
        approvedProfile,
        resumeJson
      });
    } catch (err) {
      sendResponse({ success: false, error: err.message || 'Approve all failed' });
    }
  }).catch(err => {
    try {
      sendResponse({ success: false, error: err.message || 'Operation failed' });
    } catch (_) {}
  });
}

async function handleResetProfile(sendResponse) {
  runSequentially(async () => {
    try {
      const keysToRemove = [
        'userName', 'userBio', 'userLinkedinUrl', 'resumeJson', 'approvedProfile',
        'savedProfileHash', 'pendingProfileUpdate', 'dismissedChanges',
        'observedProfile', 'selfProfileData', 'resumeBase64', 'resumeFileName', 'resumeLink'
      ];
      await new Promise(r => chrome.storage.local.remove(keysToRemove, r));
      chrome.action.setBadgeText({ text: '' });
      sendResponse({ success: true });
    } catch (err) {
      sendResponse({ success: false, error: err.message || 'Profile reset failed' });
    }
  }).catch(err => {
    try {
      sendResponse({ success: false, error: err.message || 'Operation failed' });
    } catch (_) {}
  });
}

async function handleSaveProfileBackground(payload = {}, sendResponse) {
  runSequentially(async () => {
    try {
      const stored = await new Promise(r => chrome.storage.local.get([
        'approvedProfile', 'userName', 'userBio', 'resumeJson', 'observedProfile', 'selfProfileData', 'dismissedChanges'
      ], r));
      const approvedProfile = stored.approvedProfile || {};

      if (payload.userName !== undefined) {
        approvedProfile.name = payload.userName;
        approvedProfile.userName = payload.userName;
      }
      if (payload.userBio !== undefined) {
        approvedProfile.about = payload.userBio;
        approvedProfile.userBio = payload.userBio;
      }
      if (payload.resumeJson?.experience) {
        approvedProfile.experienceEntries = payload.resumeJson.experience;
      }
      if (payload.resumeJson?.education) {
        approvedProfile.educationEntries = payload.resumeJson.education;
      }
      if (payload.resumeJson?.skills) {
        approvedProfile.skills = payload.resumeJson.skills;
      }

      const updates = {
        ...payload,
        approvedProfile
      };

      if (typeof ProfileSync !== 'undefined' && ProfileSync.calculateProfessionalFingerprint) {
        updates.savedProfileHash = await ProfileSync.calculateProfessionalFingerprint(approvedProfile);
      }

      // Reconcile pending changes against the newly approved profile only if observed profile is fresh (< 24 hours old)
      const observed = stored.observedProfile || stored.selfProfileData || null;
      const observedTime = observed ? (observed.timestamp || observed.observedAt || 0) : 0;
      const MAX_OBSERVED_AGE_MS = 24 * 60 * 60 * 1000;
      const isFresh = observedTime > 0 && (Date.now() - observedTime < MAX_OBSERVED_AGE_MS);

      if (observed && isFresh && (observed.name || observed.headline)) {
        const rawDiffs = ProfileSync.computeProfileDiff(approvedProfile, observed, {
          sectionMeta: observed.sectionMeta || {},
          dismissedChanges: stored.dismissedChanges || {}
        });
        const eligibleDiffs = ProfileSync.filterEligibleDiffs(rawDiffs);
        if (eligibleDiffs.length > 0) {
          updates.pendingProfileUpdate = {
            diffs: eligibleDiffs,
            newProfile: observed,
            newHash: updates.savedProfileHash,
            timestamp: Date.now()
          };
          chrome.action.setBadgeText({ text: String(eligibleDiffs.length) });
          chrome.action.setBadgeBackgroundColor({ color: '#2563EB' });
        } else {
          updates.pendingProfileUpdate = null;
          chrome.action.setBadgeText({ text: '' });
        }
      } else {
        updates.pendingProfileUpdate = null;
        chrome.action.setBadgeText({ text: '' });
      }

      await new Promise((resolve, reject) => {
        chrome.storage.local.set(updates, () => {
          if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
          else resolve();
        });
      });
      sendResponse({ success: true, approvedProfile });
    } catch (err) {
      sendResponse({ success: false, error: err.message || 'Save profile failed' });
    }
  }).catch(err => {
    try {
      sendResponse({ success: false, error: err.message || 'Operation failed' });
    } catch (_) {}
  });
}

async function handleSaveResumeBackground(payload = {}, sendResponse) {
  runSequentially(async () => {
    try {
      const stored = await new Promise(r => chrome.storage.local.get([
        'approvedProfile', 'userName', 'userBio', 'observedProfile', 'selfProfileData', 'dismissedChanges'
      ], r));
      const approvedProfile = stored.approvedProfile || {};

      // Mark source: 'resume' for provenance tracking
      if (payload.resumeJson?.experience && Array.isArray(payload.resumeJson.experience)) {
        payload.resumeJson.experience.forEach(e => {
          if (typeof e === 'object' && e && !e.source) e.source = 'resume';
        });
      }
      if (payload.resumeJson?.education && Array.isArray(payload.resumeJson.education)) {
        payload.resumeJson.education.forEach(e => {
          if (typeof e === 'object' && e && !e.source) e.source = 'resume';
        });
      }

      if (payload.userName !== undefined && payload.userName) {
        approvedProfile.name = payload.userName;
        approvedProfile.userName = payload.userName;
      }
      if (payload.userBio !== undefined && payload.userBio) {
        approvedProfile.about = payload.userBio;
        approvedProfile.userBio = payload.userBio;
      }
      if (payload.resumeJson?.experience) {
        approvedProfile.experienceEntries = payload.resumeJson.experience;
      }
      if (payload.resumeJson?.education) {
        approvedProfile.educationEntries = payload.resumeJson.education;
      }
      if (payload.resumeJson?.skills) {
        approvedProfile.skills = payload.resumeJson.skills;
      }

      const updates = {
        ...payload,
        approvedProfile
      };

      if (typeof ProfileSync !== 'undefined' && ProfileSync.calculateProfessionalFingerprint) {
        updates.savedProfileHash = await ProfileSync.calculateProfessionalFingerprint(approvedProfile);
      }

      // Reconcile pending changes against the newly approved profile only if observed profile is fresh (< 24 hours old)
      const observed = stored.observedProfile || stored.selfProfileData || null;
      const observedTime = observed ? (observed.timestamp || observed.observedAt || 0) : 0;
      const MAX_OBSERVED_AGE_MS = 24 * 60 * 60 * 1000;
      const isFresh = observedTime > 0 && (Date.now() - observedTime < MAX_OBSERVED_AGE_MS);

      if (observed && isFresh && (observed.name || observed.headline)) {
        const rawDiffs = ProfileSync.computeProfileDiff(approvedProfile, observed, {
          sectionMeta: observed.sectionMeta || {},
          dismissedChanges: stored.dismissedChanges || {}
        });
        const eligibleDiffs = ProfileSync.filterEligibleDiffs(rawDiffs);
        if (eligibleDiffs.length > 0) {
          updates.pendingProfileUpdate = {
            diffs: eligibleDiffs,
            newProfile: observed,
            newHash: updates.savedProfileHash,
            timestamp: Date.now()
          };
          chrome.action.setBadgeText({ text: String(eligibleDiffs.length) });
          chrome.action.setBadgeBackgroundColor({ color: '#2563EB' });
        } else {
          updates.pendingProfileUpdate = null;
          chrome.action.setBadgeText({ text: '' });
        }
      } else {
        updates.pendingProfileUpdate = null;
        chrome.action.setBadgeText({ text: '' });
      }

      await new Promise((resolve, reject) => {
        chrome.storage.local.set(updates, () => {
          if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
          else resolve();
        });
      });
      sendResponse({ success: true, approvedProfile });
    } catch (err) {
      sendResponse({ success: false, error: err.message || 'Save resume failed' });
    }
  }).catch(err => {
    try {
      sendResponse({ success: false, error: err.message || 'Operation failed' });
    } catch (_) {}
  });
}

// ─── One-Time Migration & Startup Cleanup ──────────────────────────────────────

async function restorePendingProfileBadge() {
  try {
    const res = await new Promise(r => chrome.storage.local.get(['pendingProfileUpdate'], r));
    const update = res.pendingProfileUpdate;
    if (update && Array.isArray(update.diffs)) {
      const eligible = typeof ProfileSync !== 'undefined' && ProfileSync.filterEligibleDiffs
        ? ProfileSync.filterEligibleDiffs(update.diffs)
        : update.diffs;
      if (eligible.length > 0) {
        chrome.action.setBadgeText({ text: String(eligible.length) });
        chrome.action.setBadgeBackgroundColor({ color: '#2563EB' });
        return;
      }
    }
    chrome.action.setBadgeText({ text: '' });
  } catch (_) {}
}

async function cleanupObsoleteDataAndBadges() {
  try {
    // 1. Remove obsolete pre-generated draft storage keys
    await chrome.storage.local.remove([
      'preGeneratedDrafts',
      'activePreDraft',
      'lastContextualUrl',
      'lastContextualTime'
    ]);

    // 2. Safe cleanup for stale per-tab AI badge overrides (preserving numeric profile-update badge)
    if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.query && chrome.action && chrome.action.getBadgeText) {
      const tabs = await chrome.tabs.query({});
      for (const t of tabs) {
        if (typeof t.id === 'number') {
          try {
            const badge = await chrome.action.getBadgeText({ tabId: t.id });
            if (badge === 'AI') {
              await chrome.action.setBadgeText({ tabId: t.id, text: '' });
            }
          } catch (_) {}
        }
      }
    }

    // 3. Restore persisted profile sync badge count
    await restorePendingProfileBadge();
  } catch (_) {}
}

if (typeof chrome !== 'undefined' && chrome.runtime) {
  if (chrome.runtime.onInstalled) {
    chrome.runtime.onInstalled.addListener(() => {
      cleanupObsoleteDataAndBadges();
      restorePendingProfileBadge();
    });
  }
  if (chrome.runtime.onStartup) {
    chrome.runtime.onStartup.addListener(() => {
      cleanupObsoleteDataAndBadges();
      restorePendingProfileBadge();
    });
  }
}
// Run once on service worker initialization
cleanupObsoleteDataAndBadges();

