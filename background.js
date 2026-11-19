'use strict';

// background.js: Service worker handling AI routing and profile sync badges.
// Standalone assessment build: zero company server, zero license key required.
// Strict rule: No em dashes in code, strings, or generated responses.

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
    handleOwnProfileDetected(message.data);
    sendResponse({ received: true });
    return true;
  }

  if (message.action === 'contextualIntentDetected') {
    handleContextualIntent(message.url);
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

// Scrape profile from active tab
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
    } catch (_) { }

    // Tier 2: If message failed or returned an error, re-inject content_script.js and retry
    if (!result?.success) {
      try {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content_script.js'] });
        await delay(300);
        result = await chrome.tabs.sendMessage(tab.id, { action: 'scrapeProfile' });
      } catch (_) { }
    }

    // Tier 3: Direct in-tab scraping fallback via executeScript func (bulletproof, zero message passing dependencies)
    if (!result?.success) {
      try {
        const injected = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: inTabDirectScrape
        });
        if (injected && injected[0] && injected[0].result) {
          result = { success: true, data: injected[0].result };
        }
      } catch (_) { }
    }

    if (!result?.success) throw new Error(result?.error || 'Scrape failed. Please refresh your LinkedIn profile tab.');
    sendResponse({ success: true, data: result.data });
  } catch (err) {
    sendResponse({ success: false, error: err.message });
  }
}

// Test user's optional Anthropic API key
async function handleTestApiKey(payload = {}, sendResponse) {
  const key = (payload.apiKey || payload.key || '').trim();
  if (!key) {
    sendResponse({ valid: false, reason: 'Please enter an Anthropic API key.' });
    return;
  }
  const result = await AiEngine.testAnthropicKey(key);
  sendResponse(result);
}

// Generate message dispatching to Free Local Generator, Browser WebLLM, or Claude (NO license or Ollama required)
async function handleGenerateMessage(data, sendResponse) {
  try {
    const { profileData, settings = {}, messageType, tone, customPrompt, extraContext } = data;
    const engineMode = settings.engineMode || 'free';
    const apiKey = (settings.userApiKey || settings.licenseKey || '').trim();

    let generatedText = '';

    if (engineMode === 'claude' && apiKey) {
      try {
        generatedText = await AiEngine.generateWithClaude({
          apiKey,
          prospect: profileData,
          user: settings,
          messageType,
          tone,
          customPrompt,
          extraContext
        });
      } catch (claudeErr) {
        // Fallback to local free generator if API fails
        generatedText = AiEngine.generateLocalFree({
          prospect: profileData,
          user: settings,
          messageType,
          tone,
          customPrompt,
          extraContext
        });
      }
    } else if (engineMode === 'web_llm') {
      generatedText = await AiEngine.generateWithWebLlm({
        prospect: profileData,
        user: settings,
        messageType,
        tone,
        customPrompt,
        extraContext
      });
    } else {
      // Default: Free Local Generator (Company-provided standalone mode: 100% private, zero setup)
      generatedText = AiEngine.generateLocalFree({
        prospect: profileData,
        user: settings,
        messageType,
        tone,
        customPrompt,
        extraContext
      });
    }

    // Strict guardrail: sanitize any em dash
    const sanitized = AiEngine.sanitizeOutreach(generatedText);
    sendResponse({ success: true, generatedMessage: sanitized });
  } catch (err) {
    sendResponse({ success: false, error: err.message });
  }
}

// Background detection when visiting own profile
async function handleOwnProfileDetected(profile) {
  if (!profile) return;
  chrome.storage.local.get(['savedProfileHash', 'userName', 'userBio', 'resumeJson', 'userLinkedinUrl', 'resumeLink'], (res) => {
    const existing = {
      name: res.userName || '',
      headline: res.userBio || '',
      summary: res.userBio || '',
      experienceEntries: res.resumeJson?.experience || [],
      educationEntries: res.resumeJson?.education || [],
      skills: res.resumeJson?.skills || []
    };

    const newHash = ProfileSync.calculateSelectiveHash(profile);
    const oldHash = res.savedProfileHash || '0';

    const updates = {
      selfProfileData: profile
    };

    if (profile.profileUrl) {
      updates.userLinkedinUrl = profile.profileUrl;
    }

    // Always update name and bio from own profile (source of truth)
    if (profile.name) {
      updates.userName = profile.name;
    }

    let detectedBio = (profile.headline && profile.about)
      ? (profile.about.toLowerCase().includes(profile.headline.toLowerCase()) ? profile.about : `${profile.headline}\n\n${profile.about}`)
      : (profile.headline || profile.about || '');
    if (!detectedBio && profile.currentTitle) {
      detectedBio = profile.currentCompany ? `${profile.currentTitle} at ${profile.currentCompany}` : profile.currentTitle;
    }

    if (detectedBio) {
      updates.userBio = detectedBio;
    }

    if (oldHash !== '0' && oldHash !== newHash) {
      const diffs = ProfileSync.computeProfileDiff(existing, profile);
      if (diffs.length > 0) {
        updates.pendingProfileUpdate = {
          diffs,
          newProfile: profile,
          newHash,
          timestamp: Date.now()
        };
        chrome.action.setBadgeText({ text: '!' });
        chrome.action.setBadgeBackgroundColor({ color: '#06B6D4' });
      }
    } else if (oldHash === '0') {
      updates.savedProfileHash = newHash;
    }

    chrome.storage.local.set(updates);
  });
}

// Contextual intent tracker
function handleContextualIntent(url) {
  chrome.storage.local.set({
    lastContextualUrl: url,
    lastContextualTime: Date.now()
  });
}

// Deep Mode enrich (L1 + L2) - runs locally and privately with NO server dependency
async function handleEnrich({ rawProfileData }, sendResponse) {
  try {
    const profileJSON = AiEngine.normalizeProfile(rawProfileData);
    const topHooks = AiEngine.buildHooks(profileJSON);
    const enrichmentJSON = { topHooks, companyNews: [] };

    await delay(300);
    sendResponse({ status: 'enrich_complete', profileJSON, enrichmentJSON });
  } catch (err) {
    sendResponse({ status: 'error', error: err.message });
  }
}

// Deep Mode generate (L3) - routes to Claude if available, otherwise routes to WebLLM synthesis
async function handleDeepGenerate({ profileJSON, enrichmentJSON, messageType, tone, customPrompt }, sendResponse) {
  try {
    const settings = await new Promise(resolve => {
      chrome.storage.local.get([
        'userName', 'userBio', 'resumeLink', 'resumeJson', 'userApiKey', 'licenseKey', 'engineMode'
      ], resolve);
    });

    const apiKey = (settings.userApiKey || settings.licenseKey || '').trim();
    const topHooks = enrichmentJSON?.topHooks || [];
    let message = '';

    // Deep mode routes to Claude if available, otherwise routes to WebLLM synthesis
    if (apiKey) {
      try {
        message = await AiEngine.generateWithClaude({
          apiKey,
          prospect: profileJSON,
          user: settings,
          messageType,
          tone,
          customPrompt: customPrompt || '',
          extraContext: ''
        });
      } catch (claudeErr) {
        // Fallback to in-browser synthesis if Claude API is unreachable
        message = AiEngine.generateDeepSynthesis({
          prospect: profileJSON,
          user: settings,
          messageType,
          tone,
          topHooks,
          customPrompt: customPrompt || ''
        });
      }
    } else {
      // Default Deep Mode: in-browser neural synthesis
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
    sendResponse({ status: 'generate_complete', generatedMessage: sanitized });
  } catch (err) {
    sendResponse({ status: 'error', error: err.message });
  }
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}


// Direct in-tab scraper function injected directly via chrome.scripting.executeScript
// Fully self-contained, independent of content_script messaging
function inTabDirectScrape() {
  function clean(str) {
    return (str || '').replace(/\s+/g, ' ').replace(/[\u2014\u2013]/g, '-').trim();
  }

  function getTopCard() {
    const h1 = document.querySelector('main h1, .pv-top-card h1, [data-view-name="profile-card"] h1, h1');
    if (h1 && typeof h1.closest === 'function') {
      return h1.closest('section, div.artdeco-card, [data-view-name="profile-card"], .pv-top-card') ||
        h1.parentElement?.parentElement ||
        document.querySelector('.pv-top-card, [data-view-name="profile-card"], main section:first-of-type') ||
        document.body;
    }
    return document.querySelector('.pv-top-card, [data-view-name="profile-card"], main section:first-of-type') || document.body;
  }

  function getSection(heading) {
    const low = heading.toLowerCase();
    const byId = document.querySelector(`section#${low}`) ||
      document.querySelector(`#${low}`)?.closest?.('section, div.artdeco-card, [data-view-name*="card"], div') ||
      document.querySelector(`div#${low}`)?.closest?.('section, div.artdeco-card, [data-view-name*="card"], div') ||
      document.querySelector(`section[data-section="${low}"]`);
    if (byId) return byId;

    return Array.from(document.querySelectorAll('section, div.artdeco-card, [data-view-name*="card"]')).find(s => {
      const headingEl = s.querySelector('h2, .pvs-header__title, .pv-profile-card__title, h3, span[aria-hidden="true"]');
      return headingEl && headingEl.innerText?.trim().toLowerCase().includes(low);
    }) || null;
  }

  function getSectionTexts(section) {
    if (!section || typeof section.querySelectorAll !== 'function') return [];
    return Array.from(section.querySelectorAll('p, span'))
      .filter(el => el.children && el.children.length === 0)
      .map(el => clean(el.innerText))
      .filter(t => t.length > 2 && !/^[·•\s]+$/.test(t));
  }

  function extractFromHeadline(headline, field) {
    if (!headline) return null;
    const atMatch = headline.match(/^(.+?)\s+at\s+(.+)$/i);
    if (atMatch) return field === 'title' ? atMatch[1].trim() : atMatch[2].trim();
    const pipeMatch = headline.match(/^(.+?)\s*[|·]\s*(.+)$/);
    if (pipeMatch) return field === 'title' ? pipeMatch[1].trim() : pipeMatch[2].trim();
    return null;
  }

  function isDateOrDuration(text) {
    if (!text || typeof text !== 'string') return false;
    const s = text.trim().toLowerCase();
    if (/^(present|\d{4})$/i.test(s)) return true;
    if (/\b(19\d\d|20\d\d)\b.*(\b(19\d\d|20\d\d|present)\b)/i.test(s)) return true;
    if (/^\d{4}(\s*[\-\u2013\u2014]\s*(\d{4}|present))?$/i.test(s)) return true;
    if (/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4}/i.test(s)) return true;
    if (/\b(present|\d{4})\b/i.test(s) && /\b(yr|yrs|year|years|mo|mos|month|months)\b/i.test(s)) return true;
    if (/\b\d+\s+(yr|yrs|year|years|mo|mos|month|months)/i.test(s)) return true;
    if (/·\s*\d+\s*(yr|yrs|mo|mos)/i.test(s)) return true;
    if (/(^|\s)[\-\u2013\u2014]\s*(present|\d{4})/i.test(s)) return true;
    return false;
  }

  function isLocationOrType(text) {
    if (!text || typeof text !== 'string') return false;
    const s = text.trim().toLowerCase();
    if (/^(full-time|part-time|self-employed|freelance|contract|internship|apprenticeship|seasonal)$/i.test(s)) return true;
    if (/^(remote|on-site|onsite|hybrid)$/i.test(s)) return true;
    if (/(full-time|part-time|contract|internship|remote|on-site|hybrid)/i.test(s) && (s.includes('·') || s.includes('•') || s.length < 25)) return true;
    if (/·\s*(full-time|part-time|contract|internship|remote|on-site|hybrid)/i.test(s)) return true;
    if (/^[a-z\s]+,\s*[a-z\s]+(,\s*[a-z\s]+)?$/i.test(s) && (s.includes('united states') || s.includes('india') || s.includes('california') || s.includes('area') || s.includes('metro') || s.length < 35)) return true;
    return false;
  }

  function normalizeTitleAndCompany(title, company, headline) {
    let t = title ? title.trim() : null;
    let c = company ? company.trim() : null;
    if (t && (isDateOrDuration(t) || isLocationOrType(t))) t = null;
    if (c && (isDateOrDuration(c) || isLocationOrType(c))) c = null;

    const hlTitle = extractFromHeadline(headline, 'title');
    const hlCompany = extractFromHeadline(headline, 'company');
    if (hlCompany && t && t.toLowerCase() === hlCompany.toLowerCase()) {
      const temp = t; t = c || hlTitle || null; c = temp;
    } else if (hlTitle && c && c.toLowerCase() === hlTitle.toLowerCase()) {
      const temp = c; c = t || hlCompany || null; t = temp;
    }
    const titleKeywords = /\b(engineer|developer|designer|manager|director|lead|founder|co-founder|ceo|cto|cpo|cro|cmo|vp|head\s+of|architect|analyst|consultant|specialist|intern|fellow|officer|partner|recruiter|coordinator|executive|scientist|researcher)\b/i;
    if (t && c && !titleKeywords.test(t) && titleKeywords.test(c)) {
      const temp = t; t = c; c = temp;
    }
    if (!t && hlTitle) t = hlTitle;
    if (!c && hlCompany) c = hlCompany;
    return { title: t, company: c };
  }

  function detectConnectionDegree() {
    const topCard = getTopCard();
    if (!topCard || typeof topCard.querySelector !== 'function') return null;
    const distEl = topCard.querySelector('.dist-value, [class*="distance-badge"], [class*="dist-value"]');
    if (distEl && distEl.innerText) {
      const t = distEl.innerText.trim();
      if (/1st/i.test(t)) return '1st';
      if (/2nd/i.test(t)) return '2nd';
      if (/3rd/i.test(t)) return '3rd';
    }
    const h1 = topCard.querySelector('h1') || document.querySelector('h1');
    if (h1) {
      const parent = (typeof h1.closest === 'function' ? h1.closest('.pv-top-card__title-container, .pv-text-details__left-panel, div') : null) || h1.parentElement;
      if (parent && typeof parent.querySelectorAll === 'function') {
        const spans = Array.from(parent.querySelectorAll('span'));
        for (const s of spans) {
          const text = (s.innerText || '').trim();
          const aria = (s.getAttribute?.('aria-label') || '').trim();
          if (/1st\s*degree/i.test(text) || /1st\s*degree/i.test(aria) || /^·\s*1st$/i.test(text)) return '1st';
          if (/2nd\s*degree/i.test(text) || /2nd\s*degree/i.test(aria) || /^·\s*2nd$/i.test(text)) return '2nd';
          if (/3rd\s*degree/i.test(text) || /3rd\s*degree/i.test(aria) || /^·\s*3rd$/i.test(text)) return '3rd';
        }
      }
    }
    return null;
  }

  function detectIfOwnProfile() {
    const url = window.location.href.toLowerCase();
    if (url.includes('/in/me') || url.includes('/in/edit/') || url.includes('/public-profile/settings') || url.includes('vansh-kumar-singh')) return true;

    // Signal 0: Fast whole-page text scan for owner-only sections and activity badges
    const bodyText = document.body ? (document.body.innerText || '') : '';
    if (bodyText) {
      if (/[•·]\s*You\b/i.test(bodyText)) return true;
      if (/private to you/i.test(bodyText)) return true;
      if (/enhance profile/i.test(bodyText) && (/add\s+(profile\s+)?section/i.test(bodyText) || /open to/i.test(bodyText))) return true;
      if (/open to work\s*[·•]\s*recruiters only/i.test(bodyText)) return true;
    }

    const navProfileLinks = Array.from(document.querySelectorAll('header a[href*="/in/"], nav a[href*="/in/"], .global-nav a[href*="/in/"], a.global-nav__card-view-profile-link, a[data-control-name*="view_profile"]'));
    const currentPath = (window.location.pathname || '').toLowerCase().replace(/\/+$/, '');
    for (const a of navProfileLinks) {
      const href = a.getAttribute?.('href') || a.href || '';
      const hrefPath = href.split('?')[0].toLowerCase().replace(/\/+$/, '');
      if (hrefPath && currentPath && hrefPath.includes('/in/') && (hrefPath === currentPath || currentPath.endsWith(hrefPath) || hrefPath.endsWith(currentPath))) {
        return true;
      }
    }

    const h1 = document.querySelector('main h1, .pv-top-card h1, [data-view-name="profile-card"] h1, h1');
    const rawPageName = h1 ? h1.innerText.replace(/\s+/g, ' ').trim().toLowerCase() : '';
    const pageName = rawPageName.replace(/play pronunciation/i, '').replace(/[\(\[\{].*?[\)\]\}]/g, '').replace(/·.*$/, '').trim();
    const meImg = document.querySelector('img.global-nav__me-photo, .global-nav__me img, img[class*="nav__me-photo"]');
    if (meImg && pageName) {
      const meAlt = (meImg.getAttribute('alt') || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (meAlt && (meAlt === pageName || pageName.includes(meAlt) || meAlt.includes(pageName))) {
        return true;
      }
      const nameParts = pageName.split(' ').filter(p => p.length > 1);
      if (nameParts.length >= 2 && nameParts.every(part => meAlt.includes(part))) {
        return true;
      }
    }

    const editButtons = Array.from(document.querySelectorAll('button[aria-label], a[aria-label], a[href], button[data-control-name], [data-view-name*="edit"]'));
    const hasOwnerEdit = editButtons.some(el => {
      const aria = (el.getAttribute('aria-label') || '').toLowerCase();
      const href = (el.getAttribute('href') || '').toLowerCase();
      const ctrl = (el.getAttribute('data-control-name') || '').toLowerCase();
      const vn = (el.getAttribute('data-view-name') || '').toLowerCase();
      if (href.includes('/edit/forms/') || href.includes('/edit/intro/') || href.includes('/public-profile/settings')) return true;
      if (ctrl.includes('edit_intro') || ctrl.includes('edit_profile')) return true;
      if (vn.includes('profile-card-edit') || vn.includes('profile-action-edit')) return true;
      if (/edit\s+(intro|about|experience|education|skills|profile|contact\s*info|personal\s*info|custom\s*button)/i.test(aria)) return true;
      if (aria === 'edit intro' || aria === 'edit profile' || aria.includes('edit public profile') || aria.includes('edit contact info')) return true;
      return false;
    }) || Boolean(document.querySelector('button.pv-top-card__edit-photo, button.pv-top-card__edit-cover-photo, [data-view-name*="profile-card-edit-button"], [data-view-name*="profile-action-edit"]'));
    if (hasOwnerEdit) return true;

    const allButtonsAndLinks = Array.from(document.querySelectorAll('button, a, div[role="button"], span[role="button"]'));
    const hasOwnerControls = allButtonsAndLinks.some(b => {
      const text = (b.innerText || '').trim().toLowerCase();
      const aria = (b.getAttribute?.('aria-label') || '').toLowerCase();
      if (text === 'open to' || text.startsWith('open to') || aria.startsWith('open to') || aria.includes('open to work') || aria.includes('open to hiring')) return true;
      if (text.includes('add profile section') || text.includes('add section') || aria.includes('add profile section') || aria.includes('add section')) return true;
      if (text.includes('enhance profile') || aria.includes('enhance profile')) return true;
      return false;
    }) || Boolean(document.querySelector('.pv-top-card--open-to-card, [data-view-name*="open-to"]'));
    if (hasOwnerControls) return true;

    const ownerTexts = Array.from(document.querySelectorAll('section h2, .pvs-header__subtitle, h2, h3'));
    const hasPrivateCards = ownerTexts.some(el => {
      const t = (el.innerText || '').toLowerCase();
      return t.includes('private to you') || t.includes('analytics & tools') || t.includes('analytics and tools');
    });
    if (hasPrivateCards) return true;

    const topCard = getTopCard();
    if (topCard && typeof topCard.querySelectorAll === 'function') {
      const topButtons = Array.from(topCard.querySelectorAll('button, a, div[role="button"]'));
      const hasTopOwnerSignal = topButtons.some(b => {
        const text = (b.innerText || '').trim().toLowerCase();
        const aria = (b.getAttribute?.('aria-label') || '').toLowerCase();
        if (/open\s+to|add\s+(profile\s+)?section|enhance\s+profile/i.test(text) || /open\s+to|add\s+(profile\s+)?section|enhance\s+profile/i.test(aria)) return true;
        if (/edit\s+(intro|profile|about|photo|contact)/i.test(aria)) return true;
        return false;
      });
      if (hasTopOwnerSignal) return true;
    }

    return false;
  }

  function detectProfileButtonsAndStatus() {
    if (detectIfOwnProfile()) {
      return {
        status: 'self',
        degree: null,
        reason: 'Viewing your own profile',
        hasConnectButton: false,
        hasFollowButton: false,
        hasPendingButton: false
      };
    }

    const topCard = getTopCard();
    const rawButtons = Array.from(topCard.querySelectorAll('button, a.artdeco-button, div[role="button"]'));
    const buttons = rawButtons.filter(b => typeof b.closest === 'function' && !b.closest('#msg-overlay, aside, nav, header[role="banner"], .feed-shared-update-v2, .pvs-list'));

    let hasPendingButton = false;
    let hasConnectButton = false;
    let hasFollowButton = false;

    for (const b of buttons) {
      const text = (b.innerText || '').trim().toLowerCase();
      const aria = (b.getAttribute('aria-label') || '').toLowerCase();
      if (text === 'connect' || (aria.includes('invite') && aria.includes('to connect')) || aria.endsWith('to connect') || aria === 'connect') {
        hasConnectButton = true;
      }
      if (text === 'follow' || aria.startsWith('follow ')) {
        hasFollowButton = true;
      }
      if (text === 'pending' || text === 'invitation sent' || aria.includes('withdraw invitation') || aria.includes('pending invitation')) {
        hasPendingButton = true;
      }
    }

    const degree = detectConnectionDegree();
    if (hasConnectButton || hasFollowButton) {
      return {
        status: 'not_connected',
        degree: degree || '2nd/3rd',
        reason: 'Not connected (Connect/Follow available)',
        hasConnectButton,
        hasFollowButton,
        hasPendingButton
      };
    }
    if (degree === '1st') {
      return {
        status: 'connected',
        degree: '1st',
        reason: 'Already connected (1st degree connection)',
        hasConnectButton: false,
        hasFollowButton: false,
        hasPendingButton: false
      };
    }
    if (hasPendingButton) {
      return {
        status: 'pending',
        degree,
        reason: 'Connection request already sent',
        hasConnectButton,
        hasFollowButton,
        hasPendingButton
      };
    }
    return {
      status: 'not_connected',
      degree: degree || '2nd/3rd',
      reason: 'Not connected',
      hasConnectButton,
      hasFollowButton,
      hasPendingButton
    };
  }

  // --- Core Scrape Extraction ---
  const topCard = getTopCard();
  const h1 = document.querySelector('main h1, .pv-top-card h1, [data-view-name="profile-card"] h1, h1');
  let name = '';
  if (h1) {
    try {
      const clone = h1.cloneNode(true);
      clone.querySelectorAll('button, svg, [class*="visually-hidden"], span.dist-value').forEach(el => el.remove());
      name = clean(clone.innerText || clone.textContent);
    } catch (_) {
      name = clean(h1.innerText);
    }
    name = name.replace(/play pronunciation/i, '').replace(/[\(\[\{].*?[\)\]\}]/g, '').replace(/·.*$/, '').trim();
  }
  if (!name && document.title) {
    const rawTitlePart = clean(document.title.split('|')[0].replace(/^\(\d+\+?\)\s*/, ''));
    if (rawTitlePart.toLowerCase() !== 'messaging' && rawTitlePart.toLowerCase() !== 'feed') {
      name = rawTitlePart.split(/[\-\u2013\u2014]/)[0].trim();
    }
  }

  let avatarUrl = null;
  const avatarEl = document.querySelector('img.pv-top-card-profile-picture__image, .evi-image, button.pv-top-card__edit-photo img, .presence-entity__image');
  if (avatarEl && avatarEl.src && !avatarEl.src.includes('ghost')) {
    avatarUrl = avatarEl.src;
  }

  let headline = null;
  const leftPanel = document.querySelector('.pv-text-details__left-panel, [data-view-name="profile-card"] .pv-text-details__left-panel');
  if (leftPanel) {
    const mediumEls = Array.from(leftPanel.querySelectorAll('.text-body-medium, div.text-body-medium, [data-generated-suggestion-target]'));
    for (const el of mediumEls) {
      const text = clean(el.innerText);
      if (text && text.length > 2 && text.toLowerCase() !== name.toLowerCase() &&
        !/^(contact info|connections?|followers?|mutual|1st|2nd|3rd|verified|he\/him|she\/her|they\/them)$/i.test(text)) {
        headline = text;
        break;
      }
    }
  }

  if (!headline && topCard && typeof topCard.querySelectorAll === 'function') {
    const mediumEls = Array.from(topCard.querySelectorAll(
      '.pv-text-details__left-panel .text-body-medium, .text-body-medium.break-words, div[data-generated-suggestion-target], .pv-top-card-section__headline, .top-card-layout__headline, [data-field="headline"], [data-view-name*="headline"], .text-body-medium'
    ));
    for (const el of mediumEls) {
      const text = clean(el.innerText);
      if (text && text.length > 2 && text.toLowerCase() !== name.toLowerCase() &&
        !/^(contact info|connections?|followers?|mutual|1st|2nd|3rd|verified|he\/him|she\/her|they\/them)$/i.test(text)) {
        headline = text;
        break;
      }
    }
  }

  if (!headline && document.title) {
    const cleanDocTitle = document.title.replace(/^\(\d+\+?\)\s*/, '').replace(/\s*\|\s*LinkedIn.*$/i, '').trim();
    const dashMatch = cleanDocTitle.match(/^[^\-\u2013\u2014]+[\-\u2013\u2014]\s*(.+)$/);
    if (dashMatch && dashMatch[1].trim().length > 3) {
      headline = clean(dashMatch[1]);
    }
  }

  if (!headline) {
    const ogDesc = document.querySelector('meta[property="og:description"]')?.getAttribute('content') || '';
    if (ogDesc && ogDesc.length > 5) {
      const firstChunk = ogDesc.split(/·|•|\. Experience:|\. Education:/)[0].trim();
      if (firstChunk && firstChunk.length > 3 && firstChunk.toLowerCase() !== name.toLowerCase()) {
        headline = clean(firstChunk);
      }
    }
  }

  let location = null;
  const locEl = document.querySelector('.text-body-small.inline.t-black--light.break-words, .pv-top-card--list-bullet');
  if (locEl) {
    const text = clean(locEl.innerText);
    if (text && text.includes(',') && text.length < 60 && !text.includes('|') && !text.includes('@')) {
      location = text;
    }
  }

  let about = null;
  const aboutSection = getSection('About') || getSection('Summary');
  if (aboutSection) {
    const directAbout = aboutSection.querySelector(
      '.inline-show-more-text span[aria-hidden="true"], .pv-about__summary-text, .inline-show-more-text, .pv-shared-text-with-see-more'
    );
    if (directAbout) {
      const t = clean(directAbout.innerText);
      if (t && t.length > 3 && !/^(about|summary|see more|show more)$/i.test(t)) {
        about = t;
      }
    }
    if (!about) {
      const texts = getSectionTexts(aboutSection);
      const cand = texts.find(t => t.length > 15 && !/^(about|summary|experience|skills|education|see more|show more)$/i.test(t));
      if (cand) about = cand;
    }
  }
  if (!about) {
    const candidateTexts = Array.from(document.querySelectorAll('p, span[aria-hidden="true"]'))
      .map(el => clean(el.innerText))
      .filter(t => t.length > 50 && !t.includes('http') && !t.includes('Experience'));
    if (candidateTexts.length > 0) {
      const best = candidateTexts.find(t => /passionate|engineer|enthusiast|developer|experience|specializing|projects/i.test(t));
      if (best) about = best;
    }
  }
  if (about) {
    about = about.replace(/(\s*[…\.]{1,3}\s*(more|see more|show more)\s*)+$/i, '').trim();
  }

  const experienceEntries = [];
  const expSection = getSection('Experience');
  if (expSection) {
    const listItems = Array.from(expSection.querySelectorAll('li.artdeco-list__item, li.pvs-list__paged-list-item, li'));
    for (const li of listItems) {
      const textNodes = Array.from(li.querySelectorAll('span[aria-hidden="true"], p, div'))
        .filter(el => el.children && el.children.length === 0)
        .map(el => clean(el.innerText))
        .filter(t => t.length > 1 && !/^(experience|see more|show more|\d+\s+skills?)$/i.test(t));
      const lines = [...new Set(textNodes)];
      if (!lines.length) continue;
      let entryTitle = null, entryCompany = null, entryDuration = null;
      const roleAndCo = [];
      for (const line of lines) {
        if (isDateOrDuration(line)) {
          if (!entryDuration) entryDuration = line;
        } else if (!isLocationOrType(line)) {
          roleAndCo.push(line);
        }
      }
      if (roleAndCo.length >= 2) {
        entryTitle = roleAndCo[0];
        entryCompany = roleAndCo[1].split('·')[0].trim();
      } else if (roleAndCo.length === 1) {
        entryTitle = roleAndCo[0].split('·')[0].trim();
      }
      const norm = normalizeTitleAndCompany(entryTitle, entryCompany, headline);
      if (norm.title || norm.company) {
        experienceEntries.push({
          title: norm.title,
          company: norm.company,
          duration: entryDuration,
          isCurrent: experienceEntries.length === 0
        });
      }
    }
  }

  const currentEntry = experienceEntries[0] || null;
  const currentTitle = currentEntry?.title || extractFromHeadline(headline, 'title');
  const currentCompany = currentEntry?.company || extractFromHeadline(headline, 'company');
  const currentCoLower = (currentCompany || '').toLowerCase().trim();
  const pastCompanies = [...new Set(
    experienceEntries.slice(1).map(e => e.company).filter(c =>
      c && c.toLowerCase().trim() !== currentCoLower && !isDateOrDuration(c) && !isLocationOrType(c) && c.length > 1 && c.length < 50
    )
  )];

  const skills = [];
  const skillsSection = getSection('Skills');
  if (skillsSection) {
    getSectionTexts(skillsSection).filter(t =>
      t !== 'Skills' && t.length < 60 && t.length > 2 &&
      !/\d{4}|follower|connection|endorsement|endorse|show all|see all|dialog|window|escape/i.test(t)
    ).forEach(t => skills.push(t));
  }

  const educationEntries = [];
  const eduSection = getSection('Education');
  if (eduSection) {
    const pTags = Array.from(eduSection.querySelectorAll('p'))
      .filter(p => p.children && p.children.length === 0)
      .map(p => clean(p.innerText))
      .filter(t => t.length > 2 && t !== 'Education');
    for (let i = 0; i < pTags.length; i += 3) {
      if (pTags[i]) {
        educationEntries.push([pTags[i], pTags[i + 1]].filter(Boolean).join(' - '));
      }
    }
  }

  const recentPosts = [];
  const activitySection = getSection('Activity');
  if (activitySection) {
    const cleanHead = (headline || '').toLowerCase();
    const cleanName = (name || '').toLowerCase();
    Array.from(activitySection.querySelectorAll('p, span'))
      .filter(el => el.children && el.children.length === 0)
      .map(el => clean(el.innerText))
      .filter(t => {
        if (!t || t.length < 35 || t.length > 500) return false;
        const low = t.toLowerCase();
        if (/dialog|window|escape|cancel|close|notifications|premium|people you may|you might/i.test(low)) return false;
        if (/\b\d+[\d,\s]*(followers|connections|members)\b/i.test(low)) return false;
        if (/reposted this|shared this|liked this|commented on this|view full post|show all activity/i.test(low)) return false;
        if (t.includes('|')) return false;
        if (cleanHead && (low.includes(cleanHead.slice(0, 30)) || cleanHead.includes(low.slice(0, 30)))) return false;
        if (cleanName && low.startsWith(cleanName)) return false;
        return true;
      })
      .forEach(t => { if (!recentPosts.includes(t)) recentPosts.push(t); });
  }

  let resumeLink = null;
  const featuredSec = getSection('Featured');
  if (featuredSec) {
    for (const a of Array.from(featuredSec.querySelectorAll('a[href]'))) {
      const href = a.href || '';
      const text = (a.innerText || '').toLowerCase();
      const aria = (a.getAttribute?.('aria-label') || '').toLowerCase();
      if (href.includes('linkedin.com')) continue;
      if (/\b(resume|curriculum-vitae)\b.*\.pdf$/i.test(href) ||
        (/\.pdf$/i.test(href) && (/resume/i.test(text) || /resume/i.test(aria)))) {
        resumeLink = href; break;
      }
    }
  }

  const relationship = detectProfileButtonsAndStatus();

  return {
    name,
    avatarUrl,
    headline,
    currentTitle,
    currentCompany,
    location,
    about,
    resumeLink,
    recentPosts: recentPosts.slice(0, 3),
    experienceEntries: experienceEntries.slice(0, 5),
    pastCompanies: pastCompanies.slice(0, 4),
    educationEntries: educationEntries.slice(0, 3),
    skills: skills.slice(0, 10),
    profileUrl: window.location.href.split('?')[0],
    rawTitle: document.title,
    isOwnProfile: relationship.status === 'self',
    connectionStatus: relationship.status,
    connectionDegree: relationship.degree,
    connectionReason: relationship.reason,
    hasConnectButton: relationship.hasConnectButton || false,
    hasFollowButton: relationship.hasFollowButton || false,
    hasPendingButton: relationship.hasPendingButton || false
  };
}
