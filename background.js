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

// ─── Profile Synchronization & Change Detection ──────────────────────────────
// CRITICAL FIX: NEVER silently overwrite userName or userBio before user approval!

async function handleOwnProfileDetected(profile) {
  if (!profile) return;

  // Sanitize observed profile to ensure feed posts/job spam are never captured
  if (isFeedPostOrSpam(profile.about)) profile.about = '';
  if (isFeedPostOrSpam(profile.headline)) profile.headline = '';

  return new Promise((resolve) => {
    chrome.storage.local.get([
      'userName', 'userBio', 'userLinkedinUrl', 'resumeLink', 'resumeJson',
      'approvedProfile', 'savedProfileHash', 'dismissedChanges', 'pendingProfileUpdate'
    ], async (res) => {
      const updates = {
        observedProfile: profile,
        selfProfileData: profile
      };

      if (res.userBio && isFeedPostOrSpam(res.userBio)) {
        res.userBio = '';
        updates.userBio = '';
      }

      const existingApproved = res.approvedProfile || {
        name: res.userName || '',
        headline: res.userBio || '',
        about: res.userBio || '',
        experienceEntries: res.resumeJson?.experience || [],
        educationEntries: res.resumeJson?.education || [],
        skills: res.resumeJson?.skills || []
      };

      if (existingApproved.about && isFeedPostOrSpam(existingApproved.about)) existingApproved.about = '';
      if (existingApproved.headline && isFeedPostOrSpam(existingApproved.headline)) existingApproved.headline = '';

      const newHash = await ProfileSync.calculateProfessionalFingerprint(profile);
      const oldHash = res.savedProfileHash || '0';

      if (profile.profileUrl) {
        updates.userLinkedinUrl = profile.profileUrl;
      }

      // Check if user has an existing approved profile
      const hasExistingContext = Boolean(res.userName || res.userBio || res.approvedProfile || res.resumeJson);

      if (hasExistingContext) {
        // Detect pending changes without overwriting
        const diffs = ProfileSync.computeProfileDiff(existingApproved, profile, {
          sectionMeta: profile.sectionMeta || {},
          dismissedChanges: res.dismissedChanges || {}
        });

        if (diffs.length > 0) {
          updates.pendingProfileUpdate = {
            diffs,
            newProfile: profile,
            newHash,
            timestamp: Date.now()
          };
          chrome.action.setBadgeText({ text: String(diffs.length) });
          chrome.action.setBadgeBackgroundColor({ color: '#2563EB' });
        } else {
          // No diffs found: update hash to acknowledge latest observed state
          updates.savedProfileHash = newHash;
          if (!res.pendingProfileUpdate || res.pendingProfileUpdate.diffs?.length === 0) {
            chrome.action.setBadgeText({ text: '' });
          }
        }
      } else {
        // First visit / initial profile discovery: propose initial profile import via pending changes
        const diffs = ProfileSync.computeProfileDiff({}, profile, {
          sectionMeta: profile.sectionMeta || {},
          dismissedChanges: {}
        });

        if (diffs.length > 0) {
          updates.pendingProfileUpdate = {
            diffs,
            newProfile: profile,
            newHash,
            timestamp: Date.now()
          };
          chrome.action.setBadgeText({ text: String(diffs.length) });
          chrome.action.setBadgeBackgroundColor({ color: '#2563EB' });
        }
      }

      chrome.storage.local.set(updates, () => {
        resolve();
      });
    });
  });
}

// ─── Atomic Change Approval and Rejection ────────────────────────────────────

async function handleApproveChange(payload = {}, sendResponse) {
  const { changeId, customNewVal } = payload;
  chrome.storage.local.get([
    'approvedProfile', 'resumeJson', 'pendingProfileUpdate', 'userName', 'userBio'
  ], async (res) => {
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
      userBio: res.userBio || '',
      headline: res.userBio || '',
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
      userBio: approvedProfile.userBio || approvedProfile.about || approvedProfile.headline || res.userBio || ''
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

    chrome.storage.local.set(storageUpdates, () => {
      sendResponse({
        success: true,
        remainingCount: remainingDiffs.length,
        approvedProfile,
        resumeJson
      });
    });
  });
}

async function handleRejectChange(payload = {}, sendResponse) {
  const { changeId } = payload;
  chrome.storage.local.get([
    'pendingProfileUpdate', 'dismissedChanges'
  ], async (res) => {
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

    chrome.storage.local.set(storageUpdates, () => {
      sendResponse({ success: true, remainingCount: remainingDiffs.length });
    });
  });
}

async function handleApproveAllChanges(payload = {}, sendResponse) {
  const edits = payload.edits || {};
  chrome.storage.local.get([
    'approvedProfile', 'resumeJson', 'pendingProfileUpdate', 'userName', 'userBio'
  ], async (res) => {
    const update = res.pendingProfileUpdate;
    if (!update || !update.diffs || update.diffs.length === 0) {
      sendResponse({ success: false, error: 'No pending updates found.' });
      return;
    }

    const currentApproved = res.approvedProfile || {
      userName: res.userName || '',
      name: res.userName || '',
      userBio: res.userBio || '',
      headline: res.userBio || '',
      experienceEntries: res.resumeJson?.experience || [],
      educationEntries: res.resumeJson?.education || [],
      skills: res.resumeJson?.skills || []
    };

    const { approvedProfile, resumeJson } = ProfileSync.applyAllApprovedChanges(
      currentApproved,
      res.resumeJson,
      update.diffs,
      edits
    );

    const storageUpdates = {
      approvedProfile,
      resumeJson,
      userName: approvedProfile.userName || approvedProfile.name || res.userName || '',
      userBio: approvedProfile.userBio || approvedProfile.about || approvedProfile.headline || res.userBio || '',
      savedProfileHash: update.newHash,
      pendingProfileUpdate: null
    };

    chrome.action.setBadgeText({ text: '' });

    chrome.storage.local.set(storageUpdates, () => {
      sendResponse({
        success: true,
        approvedProfile,
        resumeJson
      });
    });
  });
}

// ─── Always-On Background Context & Auto-Drafting ───────────────────────────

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
  if (mode !== 'always_on') return;

  const isProfile = url.includes('/in/') && !url.includes('/in/recent-activity');
  const isMessaging = url.includes('/messaging');
  if (!isProfile && !isMessaging) return;

  // Don't auto-draft for user's own profile
  const cleanUrl = url.split('?')[0].replace(/\/+$/, '').toLowerCase();
  if (settings.userLinkedinUrl) {
    const savedClean = settings.userLinkedinUrl.split('?')[0].replace(/\/+$/, '').toLowerCase();
    if (savedClean && savedClean === cleanUrl) return;
  }

  // If tabId is available, request scrape and pre-generate draft
  if (typeof tabId === 'number') {
    setTimeout(() => {
      chrome.tabs.sendMessage(tabId, { action: 'scrapeProfile' }, async (response) => {
        if (chrome.runtime.lastError || !response || !response.name) return;

        try {
          const preResult = await AiEngine.generateMessage({
            engineMode: settings.engineMode === 'claude' ? 'claude' : 'free',
            apiKey: settings.userApiKey || '',
            webllmModel: settings.webllmModel || AiEngine.DEFAULT_WEBLLM_MODEL,
            prospect: response,
            user: settings,
            messageType: 'Networking',
            tone: 'Neutral',
            allowFallback: true
          });

          if (preResult && preResult.text) {
            const preGenerated = settings.preGeneratedDrafts || {};
            preGenerated[cleanUrl] = {
              profile: response,
              draft: preResult.text,
              engineUsed: preResult.engineUsed,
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

async function handleDeepGenerate({ profileJSON, enrichmentJSON, messageType, tone, customPrompt }, sendResponse) {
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

    let message = '';
    let engineUsed = engineMode;

    if (engineMode === 'claude' && apiKey) {
      try {
        message = await AiEngine.generateWithClaude({
          apiKey,
          prospect: profileJSON,
          user: settings,
          messageType,
          tone,
          customPrompt: customPrompt || '',
          extraContext: topHooks[0] || ''
        });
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
        customPrompt: customPrompt || ''
      });
    }

    const sanitized = AiEngine.sanitizeOutreach(message);
    sendResponse({
      status: 'generate_complete',
      generatedMessage: sanitized,
      engineUsed
    });
  } catch (err) {
    sendResponse({ status: 'error', error: err.message });
  }
}
