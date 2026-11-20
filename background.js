'use strict';

/**
 * Hubloop Outreach AI - Background Service Worker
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

  if (message.action === 'contextualIntentDetected') {
    handleContextualIntent(message.url, sender?.tab?.id);
    sendResponse({ received: true });
    return true;
  }

  if (message.type === 'TEST_API_KEY' || message.type === 'VALIDATE_KEY') {
    handleTestApiKey(message.payload, sendResponse);
    return true;
  }

  if (message.type === 'RUN_ENRICH') {
    handleEnrich(message.payload, sendResponse);
    return true;
  }

  if (message.type === 'RUN_GENERATE') {
    handleDeepGenerate(message.payload, sendResponse);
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

    sendResponse({ success: true, data: result.data });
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
    console.error('[Hubloop Background Queue Error]:', err);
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

      const { approvedProfile, resumeJson } = ProfileSync.applyApprovedChange(
        currentApproved,
        res.resumeJson,
        change,
        customNewVal
      );

      // Remove approved change from diffs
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

      const { approvedProfile, resumeJson } = ProfileSync.applyAllApprovedChanges(
        currentApproved,
        res.resumeJson,
        eligibleDiffs,
        edits
      );

      const storageUpdates = {
        approvedProfile,
        resumeJson,
        userName: approvedProfile.userName || approvedProfile.name || res.userName || '',
        userBio: approvedProfile.userBio || approvedProfile.about || res.userBio || '',
        savedProfileHash: update.newHash,
        pendingProfileUpdate: null
      };

      chrome.action.setBadgeText({ text: '' });

      await new Promise(r => chrome.storage.local.set(storageUpdates, r));
      sendResponse({
        success: true,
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
        'observedProfile', 'selfProfileData', 'resumeBase64', 'resumeFileName', 'resumeLink',
        'preGeneratedDrafts', 'activePreDraft'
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
        'approvedProfile', 'userName', 'userBio', 'resumeJson'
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
        'approvedProfile', 'userName', 'userBio'
      ], r));
      const approvedProfile = stored.approvedProfile || {};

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

// ─── Always-On Background Context & Auto-Drafting ───────────────────────────

let lastDraftedUrl = '';
let lastDraftedTime = 0;
const DRAFT_COOLDOWN_MS = 60 * 1000; // 60s cooldown per URL
const DRAFT_TTL_MS = 15 * 60 * 1000; // 15m TTL

async function handleContextualIntent(url, tabId) {
  if (!url || typeof url !== 'string') return;
  chrome.storage.local.set({
    lastContextualUrl: url,
    lastContextualTime: Date.now()
  });

  const settings = await new Promise(r => chrome.storage.local.get([
    'activationMode', 'userLinkedinUrl', 'approvedProfile', 'userName', 'userBio',
    'resumeLink', 'resumeJson', 'engineMode', 'userApiKey', 'webllmModel',
    'preGeneratedDrafts'
  ], r));

  const mode = settings.activationMode || 'click';
  if (mode === 'manual') return;

  const isProfile = url.includes('/in/') && !url.includes('/in/recent-activity');
  const isMessaging = url.includes('/messaging');
  if (!isProfile && !isMessaging) return;

  // Don't auto-draft for user's own profile
  const cleanUrl = url.split('?')[0].replace(/\/+$/, '').toLowerCase();
  if (settings.userLinkedinUrl) {
    const savedClean = settings.userLinkedinUrl.split('?')[0].replace(/\/+$/, '').toLowerCase();
    if (savedClean && savedClean === cleanUrl) return;
  }

  // 60-second cooldown per URL to prevent duplicate triggering during SPA navigation
  const now = Date.now();
  if (lastDraftedUrl === cleanUrl && (now - lastDraftedTime) < DRAFT_COOLDOWN_MS) {
    return;
  }

  // Prune expired drafts (> 15 minutes TTL)
  const preGenerated = settings.preGeneratedDrafts || {};
  let pruned = false;
  for (const k of Object.keys(preGenerated)) {
    if (now - (preGenerated[k].timestamp || 0) > DRAFT_TTL_MS) {
      delete preGenerated[k];
      pruned = true;
    }
  }
  if (pruned) {
    chrome.storage.local.set({ preGeneratedDrafts: preGenerated });
  }

  // Check if active draft exists and is valid
  if (preGenerated[cleanUrl] && (now - preGenerated[cleanUrl].timestamp < DRAFT_TTL_MS)) {
    chrome.action.setBadgeText({ tabId, text: 'AI' });
    chrome.action.setBadgeBackgroundColor({ tabId, color: '#38BDF8' });
    return;
  }

  // If tabId is available, request scrape and pre-generate draft
  if (typeof tabId === 'number') {
    lastDraftedUrl = cleanUrl;
    lastDraftedTime = now;

    setTimeout(() => {
      chrome.tabs.sendMessage(tabId, { action: 'scrapeProfile' }, async (response) => {
        // Correctly read response.data or response to respect content script contract
        const profile = response?.data || response;
        if (chrome.runtime.lastError || !profile || !profile.name) return;

        try {
          // Force free heuristic for automatic background drafting to protect against unexpected API costs
          const preResult = await AiEngine.generateMessage({
            engineMode: 'free',
            apiKey: '',
            webllmModel: settings.webllmModel || AiEngine.DEFAULT_WEBLLM_MODEL,
            prospect: profile,
            user: settings,
            messageType: 'Networking',
            tone: 'Neutral',
            allowFallback: true
          });

          if (preResult && preResult.text) {
            preGenerated[cleanUrl] = {
              profile,
              draft: preResult.text,
              engineUsed: preResult.engineUsed || 'free',
              timestamp: Date.now()
            };

            await chrome.storage.local.set({
              preGeneratedDrafts: preGenerated,
              activePreDraft: preGenerated[cleanUrl]
            });

            chrome.action.setBadgeText({ tabId, text: 'AI' });
            chrome.action.setBadgeBackgroundColor({ tabId, color: '#38BDF8' });
          }
        } catch (_) {}
      });
    }, 1000);
  }
}

// Browser tab update listener for full SPA navigation coverage
if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if ((changeInfo.status === 'complete' || changeInfo.url) && tab.url && tab.url.includes('linkedin.com')) {
      handleContextualIntent(tab.url, tabId);
    }
  });
}

// ─── Deep Mode Pipeline (Stages L1, L2, L3) ──────────────────────────────────
// Honest implementation: L1 Profile Normalization, L2 Context Hook Extraction, L3 Synthesis

async function handleEnrich({ rawProfileData }, sendResponse) {
  try {
    const profileJSON = AiEngine.normalizeProfile(rawProfileData);
    const topHooks = AiEngine.buildHooks(profileJSON);
    const enrichmentJSON = { topHooks };

    sendResponse({ status: 'enrich_complete', profileJSON, enrichmentJSON });
  } catch (err) {
    sendResponse({ status: 'error', error: err.message });
  }
}

async function handleDeepGenerate({ profileJSON, enrichmentJSON, messageType, tone, customPrompt, extraContext }, sendResponse) {
  try {
    const settings = await new Promise(resolve => {
      chrome.storage.local.get([
        'userName', 'userBio', 'resumeLink', 'resumeJson', 'userApiKey',
        'engineMode', 'webllmModel'
      ], resolve);
    });

    const engineMode = settings.engineMode || 'free';
    const apiKey = (settings.userApiKey || '').trim();
    const topHooks = enrichmentJSON?.topHooks || [];
    const combinedContext = [extraContext, topHooks[0]].filter(Boolean).join('\n');

    let message = '';
    let engineUsed = engineMode;

    if (engineMode === 'claude' && apiKey) {
      try {
        const res = await AiEngine.generateWithClaude({
          apiKey,
          prospect: profileJSON,
          user: settings,
          messageType,
          tone,
          customPrompt: customPrompt || '',
          extraContext: combinedContext
        });
        if (typeof res === 'object' && res.wasFallback) {
          message = res.text;
          engineUsed = 'free';
        } else {
          message = typeof res === 'object' ? (res.text || '') : res;
        }
      } catch (claudeErr) {
        throw claudeErr;
      }
    } else {
      // Free Deep synthesis
      engineUsed = 'free';
      message = AiEngine.generateDeepSynthesis({
        prospect: profileJSON,
        user: settings,
        messageType,
        tone,
        topHooks,
        customPrompt: customPrompt || '',
        extraContext: combinedContext
      });
    }

    const textToSanitize = typeof message === 'object' ? (message.text || '') : String(message || '');
    const sanitized = AiEngine.sanitizeOutreach(textToSanitize);
    sendResponse({
      status: 'generate_complete',
      generatedMessage: sanitized,
      engineUsed
    });
  } catch (err) {
    sendResponse({ status: 'error', error: err.message });
  }
}

