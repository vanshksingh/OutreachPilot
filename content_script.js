(function () {
  'use strict';

  /**
   * OutreachPilot Content Script
   * Extracts profile data from LinkedIn DOM with section status and confidence scoring.
   * Zero hardcoded names or accounts.
   */

  // ─── Lifecycle & Context Validity Management ──────────────────────────────────
  function isExtensionContextValid() {
    try {
      return Boolean(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  }

  let isTornDown = false;
  let navIntervalId = null;
  let urlMutationObserver = null;

  function cleanupLifecycle() {
    if (isTornDown) return;
    isTornDown = true;
    if (navIntervalId) {
      clearInterval(navIntervalId);
      navIntervalId = null;
    }
    if (urlMutationObserver) {
      try {
        urlMutationObserver.disconnect();
      } catch (_) {}
      urlMutationObserver = null;
    }
    try {
      window.removeEventListener('popstate', onUrlOrNavChanged);
    } catch (_) {}
  }

  async function safeSendMessage(payload) {
    if (isTornDown || !isExtensionContextValid()) {
      cleanupLifecycle();
      return null;
    }
    try {
      return await chrome.runtime.sendMessage(payload);
    } catch (err) {
      const msg = String(err?.message || '');
      if (msg.includes('Extension context invalidated') || msg.includes('context invalidated')) {
        cleanupLifecycle();
        return null;
      }
      console.warn('[OutreachPilot] Runtime messaging warning:', msg);
      return { error: msg };
    }
  }

  if (window.__OUTREACHPILOT_MESSAGE_LISTENER__) {
    try {
      if (isExtensionContextValid() && chrome.runtime?.onMessage) {
        chrome.runtime.onMessage.removeListener(window.__OUTREACHPILOT_MESSAGE_LISTENER__);
      }
    } catch (_) {}
  }

  window.__OUTREACHPILOT_MESSAGE_LISTENER__ = (msg, sender, sendResponse) => {
    if (!isExtensionContextValid()) {
      cleanupLifecycle();
      return false;
    }

    if (msg.action === 'scrapeProfile') {
      scrapeWithScroll().then(profile => {
        try {
          if (isExtensionContextValid()) sendResponse({ success: true, data: profile });
        } catch (_) {}
      }).catch(err => {
        try {
          if (isExtensionContextValid()) sendResponse({ success: false, error: err.message });
        } catch (_) {}
      });
      return true;
    }

    if (msg.action === 'checkIfOwnProfile') {
      const isOwn = detectIfOwnProfile();
      try {
        if (isExtensionContextValid()) sendResponse({ isOwn });
      } catch (_) {}
      return true;
    }
  };

  try {
    if (isExtensionContextValid() && chrome.runtime?.onMessage) {
      chrome.runtime.onMessage.addListener(window.__OUTREACHPILOT_MESSAGE_LISTENER__);
    }
  } catch (_) {}

  if (!window.__OUTREACHPILOT_CONTENT_SCRIPT_INITIALIZED__) {
    window.__OUTREACHPILOT_CONTENT_SCRIPT_INITIALIZED__ = true;

    // Check context on load
    window.addEventListener('load', () => {
      setTimeout(() => {
        if (!isTornDown && isExtensionContextValid()) {
          checkAndReportContext();
        }
      }, 1200);
    });
  }

  // ─── DOM Helper Functions ─────────────────────────────────────────────────────

  function clean(str) {
    return (str || '').replace(/\s+/g, ' ').replace(/[\u2014\u2013]/g, '-').trim();
  }

  function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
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

  function isValidHeadline(text, name) {
    if (!text || typeof text !== 'string') return false;
    const cleanText = clean(text);
    if (cleanText.length < 3 || cleanText.length > 500) return false;
    if (isFeedPostOrSpam(cleanText)) return false;

    const lower = cleanText.toLowerCase();
    if (name && lower === clean(name).toLowerCase()) return false;

    // Reject connection / follower counts
    if (/^\d[\d,]*\+?\s*(connections?|followers?|mutual\s+connections?)/i.test(cleanText)) return false;
    if (/\b(500\+|\d+\+)\s*(connections?|followers?)/i.test(cleanText)) return false;

    // Reject standalone UI badges and navigation items
    if (/^(contact info|connections?|followers?|mutual|1st|2nd|3rd|verified)$/i.test(lower)) return false;
    if (/^(open to|add profile section|more|message|connect|follow|pending|edit profile|edit intro|analytics|resources)$/i.test(lower)) return false;

    // Reject standalone pronouns
    if (/^\(?(he\/him|she\/her|they\/them|he\/they|she\/they)\)?(\s*[·•\-]\s*(1st|2nd|3rd))?$/i.test(cleanText)) return false;

    // Reject pure location strings (e.g. "Greater Noida, Uttar Pradesh, India") unless they mention job titles
    if (/^[A-Za-z\s]+,\s*[A-Za-z\s]+,\s*[A-Za-z\s]+$/.test(cleanText) && cleanText.length < 50 && !cleanText.includes('@') && !cleanText.includes('|') && !cleanText.includes('-') && !/\b(engineer|developer|manager|student|founder|director|lead|intern|head|officer|specialist|consultant|architect)\b/i.test(cleanText)) {
      return false;
    }

    return true;
  }

  function getSection(heading) {
    const low = heading.toLowerCase();
    // 1. Direct ID anchor match
    const byId = document.getElementById(low) || document.querySelector(`[data-section="${low}"]`);
    if (byId) {
      if (byId.tagName.toLowerCase() === 'section') return byId;
      const parentCard = byId.closest('section, div.artdeco-card, [data-view-name*="card"]');
      if (parentCard && parentCard !== byId) return parentCard;
      if (byId.parentElement) return byId.parentElement;
    }

    // 2. Heading search across all sections
    const candidates = Array.from(document.querySelectorAll('section, div.artdeco-card, [data-view-name*="card"]'));
    for (const s of candidates) {
      // Exclude Activity/Feed/Posts containers when looking for About/Experience/Education/Skills
      if (low !== 'activity' && (
        s.id === 'activity' ||
        s.id === 'featured' ||
        s.querySelector('#activity, #featured') ||
        s.querySelector('.feed-shared-update-v2, [data-urn*="activity"]')
      )) {
        continue;
      }

      const headingEl = s.querySelector('h2, .pvs-header__title, .pv-profile-card__title, h3');
      if (headingEl) {
        const text = (headingEl.innerText || headingEl.textContent || '').trim().toLowerCase();
        // Strict section heading match - must match section title, not a sentence containing the word
        const isMatch = text === low ||
          text.startsWith(low + ' ') ||
          text.endsWith(' ' + low) ||
          new RegExp('^' + low + '\\b', 'i').test(text);
        if (isMatch) return s;
      }
    }
    return null;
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
    return false;
  }

  function isLocationOrType(text) {
    if (!text || typeof text !== 'string') return false;
    const s = text.trim().toLowerCase();
    if (/^(full-time|part-time|self-employed|freelance|contract|internship|apprenticeship|seasonal)$/i.test(s)) return true;
    if (/^(remote|on-site|onsite|hybrid)$/i.test(s)) return true;
    if (/(full-time|part-time|contract|internship|remote|on-site|onsite|hybrid)/i.test(s) && (s.includes('·') || s.includes('•') || s.length < 25)) return true;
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

  /**
   * Reliable Own-Profile Detection
   * Uses structural navigation and owner-only editing controls.
   * Never hardcodes account handles or uses fragile body scans.
   */
  function detectIfOwnProfile() {
    const url = window.location.href.toLowerCase();
    if (url.includes('/in/me') || url.includes('/in/edit/') || url.includes('/public-profile/settings')) return true;

    // Signal 1: Global Nav Me link matches current URL pathname
    const currentPath = (window.location.pathname || '').toLowerCase().replace(/\/+$/, '');
    const navMeLinks = Array.from(document.querySelectorAll('header a[href*="/in/"], nav a[href*="/in/"], .global-nav a[href*="/in/"], a.global-nav__primary-link-me-menu-trigger, a[data-control-name*="view_profile"]'));
    for (const a of navMeLinks) {
      const href = a.getAttribute?.('href') || a.href || '';
      const hrefPath = href.split('?')[0].toLowerCase().replace(/\/+$/, '');
      if (hrefPath && currentPath && hrefPath.includes('/in/') && hrefPath === currentPath) {
        return true;
      }
    }

    // Signal 2: Owner-only edit buttons on top card (e.g. edit intro, edit cover photo, edit photo)
    const ownerEditSignals = Array.from(document.querySelectorAll('button[aria-label], a[aria-label], [data-control-name], [data-view-name*="edit"]'));
    const hasOwnerEdit = ownerEditSignals.some(el => {
      const aria = (el.getAttribute('aria-label') || '').toLowerCase();
      const ctrl = (el.getAttribute('data-control-name') || '').toLowerCase();
      const vn = (el.getAttribute('data-view-name') || '').toLowerCase();
      if (ctrl.includes('edit_intro') || ctrl.includes('edit_profile')) return true;
      if (vn.includes('profile-card-edit') || vn.includes('profile-action-edit')) return true;
      if (/edit\s+(intro|about|experience|education|skills|profile|contact\s*info)/i.test(aria)) return true;
      return false;
    }) || Boolean(document.querySelector('button.pv-top-card__edit-photo, button.pv-top-card__edit-cover-photo, [data-view-name*="profile-card-edit-button"]'));

    if (hasOwnerEdit) return true;

    // Signal 3: Top-level owner action buttons ("Open to", "Add profile section", "Enhance profile")
    const topCard = getTopCard();
    if (topCard && typeof topCard.querySelectorAll === 'function') {
      const buttons = Array.from(topCard.querySelectorAll('button, a, div[role="button"]'));
      const hasOwnerActions = buttons.some(b => {
        const text = (b.innerText || '').trim().toLowerCase();
        const aria = (b.getAttribute?.('aria-label') || '').toLowerCase();
        if (text === 'open to' || text.startsWith('open to') || aria.startsWith('open to')) return true;
        if (text.includes('add profile section') || aria.includes('add profile section')) return true;
        if (text.includes('enhance profile') || aria.includes('enhance profile')) return true;
        return false;
      });
      if (hasOwnerActions) return true;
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
    const rawButtons = topCard && typeof topCard.querySelectorAll === 'function'
      ? Array.from(topCard.querySelectorAll('button, a.artdeco-button, div[role="button"]'))
      : Array.from(document.querySelectorAll('main button, main a.artdeco-button, main div[role="button"]'));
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

  async function checkAndReportContext() {
    if (isTornDown || !isExtensionContextValid()) {
      cleanupLifecycle();
      return;
    }
    const isOwn = detectIfOwnProfile();
    if (isOwn) {
      try {
        const profile = scrapeProfile();
        await safeSendMessage({
          action: 'ownProfileDetected',
          data: profile
        });
      } catch (err) {
        console.warn('[OutreachPilot] Own profile detection error:', err?.message || err);
      }
    }
  }

  async function scrapeWithScroll() {
    window.scrollTo(0, 800); await wait(300);
    window.scrollTo(0, 1600); await wait(300);
    window.scrollTo(0, 2400); await wait(300);
    window.scrollTo(0, 0); await wait(200);
    return scrapeProfile();
  }

  function scrapeProfile() {
    const topCard = getTopCard();

    // Helper to extract valid image source from image element
    const getValidImgSrc = (el) => {
      if (!el) return null;
      const candidates = [
        el.currentSrc,
        el.getAttribute && el.getAttribute('data-delayed-url'),
        el.getAttribute && el.getAttribute('data-src'),
        el.dataset && el.dataset.delayedUrl,
        el.dataset && el.dataset.src,
        el.src
      ];
      for (const raw of candidates) {
        if (!raw || typeof raw !== 'string') continue;
        const s = raw.trim();
        if (s.startsWith('data:image/gif') || s.startsWith('data:image/svg')) continue;
        if (s.includes('ghost-person') || s.includes('ghost_person') || s.includes('ghost-profile')) continue;
        if (s.startsWith('http://') || s.startsWith('https://') || s.startsWith('//') || s.startsWith('data:image/')) {
          return s.startsWith('//') ? 'https:' + s : s;
        }
      }
      return null;
    };

    // Helper to identify background/cover banner elements to avoid confusing banner with PFP
    const isBannerElement = (el, src) => {
      if (!el && !src) return false;
      const s = (src || '').toLowerCase();
      // True profile picture URLs contain profile-displayphoto or profile-framedphoto (framed avatar)
      if (s.includes('profile-displayphoto') || s.includes('profile-framedphoto')) return false;

      if (s.includes('profile-displaybackgroundimage') || s.includes('profile-background') || s.includes('background-image')) return true;
      if (el) {
        if (el.matches && el.matches('.profile-background-image__image, [class*="profile-background-image"], [class*="cover-image"], [class*="profile-banner"]')) return true;
        if (el.closest && el.closest('.profile-background-image, [class*="profile-background-image"], [class*="cover-photo"], button[aria-label*="cover" i], button[aria-label*="background" i]')) return true;
        const alt = (el.getAttribute && el.getAttribute('alt') || '').toLowerCase();
        if (alt.includes('cover photo') || alt.includes('background photo') || alt.includes('cover image') || alt.includes('background image')) return true;
      }
      return false;
    };

    // 1. PFP (Profile Picture) extraction — strictly excludes banner elements
    let avatarUrl = null;
    const pfpSelectors = [
      'img.pv-top-card-profile-picture__image--show',
      'img.pv-top-card-profile-picture__image',
      'img[class*="pv-top-card-profile-picture"]',
      'button.pv-top-card-profile-picture img',
      '.pv-top-card-profile-picture img',
      '.pv-top-card__photo img',
      '.pv-top-card__photo-wrapper img',
      'button[aria-label*="profile picture" i] img',
      'button[aria-label*="profile photo" i] img',
      'button[aria-label*="open to work" i] img',
      'button[aria-label*="hiring" i] img',
      'button[aria-label*="avatar" i] img',
      'button.pv-top-card__edit-photo img',
      '.profile-photo-edit__preview',
      'img[class*="profile-picture" i]',
      'button[aria-label*="photo" i]:not([aria-label*="cover" i]):not([aria-label*="background" i]) img',
      '.presence-entity__image',
      '.evi-image'
    ];

    for (const sel of pfpSelectors) {
      const el = (topCard && topCard.querySelector(sel)) || document.querySelector(sel);
      const validSrc = getValidImgSrc(el);
      if (validSrc && !isBannerElement(el, validSrc)) {
        avatarUrl = validSrc;
        break;
      }
    }

    // Fallback: search within topCard for genuine profile displayphoto (never background banner)
    if (!avatarUrl && topCard) {
      const imgs = topCard.querySelectorAll('img');
      for (const el of imgs) {
        const validSrc = getValidImgSrc(el);
        if (validSrc && (validSrc.includes('profile-displayphoto') || validSrc.includes('profile-framedphoto')) && !isBannerElement(el, validSrc)) {
          avatarUrl = validSrc;
          break;
        }
      }
    }

    // 2. Banner (Cover Photo) extraction
    let bannerUrl = null;
    const bannerSelectors = [
      'img.profile-background-image__image',
      '.profile-background-image img',
      'div[class*="profile-background"] img',
      'div[class*="background-image"] img',
      'img[class*="cover-image" i]',
      'img[class*="profile-background" i]',
      'button[aria-label*="cover photo" i] img',
      'button[aria-label*="cover" i] img',
      'button[aria-label*="background" i] img'
    ];

    for (const sel of bannerSelectors) {
      const el = (topCard && topCard.querySelector(sel)) || document.querySelector(sel);
      const validSrc = getValidImgSrc(el);
      if (validSrc && !validSrc.includes('profile-displayphoto') && !validSrc.includes('profile-framedphoto')) {
        bannerUrl = validSrc;
        break;
      }
    }

    if (!bannerUrl && topCard) {
      const imgs = topCard.querySelectorAll('img');
      for (const el of imgs) {
        const validSrc = getValidImgSrc(el);
        if (validSrc && isBannerElement(el, validSrc) && !validSrc.includes('profile-displayphoto') && !validSrc.includes('profile-framedphoto')) {
          bannerUrl = validSrc;
          break;
        }
      }
    }

    if (!bannerUrl) {
      const bgEls = [
        (topCard && topCard.querySelector('.profile-background-image, [class*="profile-background-image"], [class*="cover-image"]')) || document.querySelector('.profile-background-image, [class*="profile-background-image"], [class*="cover-image"]')
      ];
      for (const el of bgEls) {
        if (!el) continue;
        const inlineStyle = el.getAttribute('style') || '';
        const match = inlineStyle.match(/url\(['"]?(https?:\/\/[^'"]+)['"]?\)/i);
        if (match && match[1] && !match[1].includes('profile-displayphoto') && !match[1].includes('profile-framedphoto')) {
          bannerUrl = match[1];
          break;
        }
      }
    }

    // 2. Name & Headline
    let headline = null;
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
    if (!name && window.location.href.includes('/messaging')) {
      const msgHeaderName = document.querySelector('.msg-entity-lockup__entity-title, .msg-conversation-header__participant-name, a.msg-thread__link-to-profile, .msg-title-bar__title');
      if (msgHeaderName) {
        name = clean(msgHeaderName.innerText).replace(/[\(\[\{].*?[\)\]\}]/g, '').trim();
      }
      const msgHeaderHeadline = document.querySelector('.msg-entity-lockup__content-subtitle, .msg-conversation-header__subtitle');
      if (msgHeaderHeadline) {
        headline = clean(msgHeaderHeadline.innerText);
      }
    }

    // 3. Headline
    const headlineSelectors = [
      '.pv-text-details__left-panel div.text-body-medium.break-words',
      '.pv-text-details__left-panel .text-body-medium',
      '[data-field="headline"]',
      'div[data-generated-suggestion-target]',
      '.text-body-medium.break-words[data-generated-suggestion-target]',
      'h1 ~ div.text-body-medium.break-words',
      'h1 ~ div.text-body-medium',
      'main section:first-of-type .text-body-medium.break-words',
      'main section:first-of-type div.text-body-medium',
      '.pv-top-card-section__headline',
      '.top-card-layout__headline',
      '[data-view-name*="headline"]'
    ];

    for (const sel of headlineSelectors) {
      const el = document.querySelector(sel);
      if (el) {
        if (el.querySelector && el.querySelector('h1')) continue;
        let text = clean(el.innerText || el.textContent);
        if (name && text.toLowerCase().startsWith(name.toLowerCase())) {
          text = clean(text.slice(name.length).replace(/^[\s·\-\|,:]+/, ''));
        }
        if (isValidHeadline(text, name)) {
          headline = text;
          break;
        }
      }
    }

    if (!headline && h1) {
      // Check siblings of h1
      let sib = h1.nextElementSibling;
      while (sib) {
        const t = clean(sib.innerText || sib.textContent);
        if (isValidHeadline(t, name)) {
          headline = t;
          break;
        }
        const innerMedium = sib.querySelector?.('.text-body-medium, [class*="headline"], p, div');
        if (innerMedium) {
          const innerT = clean(innerMedium.innerText || innerMedium.textContent);
          if (isValidHeadline(innerT, name)) {
            headline = innerT;
            break;
          }
        }
        sib = sib.nextElementSibling;
      }

      // Check siblings of h1's parent container
      if (!headline && h1.parentElement) {
        let parentSib = h1.parentElement.nextElementSibling;
        while (parentSib) {
          const t = clean(parentSib.innerText || parentSib.textContent);
          if (isValidHeadline(t, name)) {
            headline = t;
            break;
          }
          const innerMedium = parentSib.querySelector?.('.text-body-medium, [class*="headline"], p, div');
          if (innerMedium) {
            const innerT = clean(innerMedium.innerText || innerMedium.textContent);
            if (isValidHeadline(innerT, name)) {
              headline = innerT;
              break;
            }
          }
          parentSib = parentSib.nextElementSibling;
        }
      }
    }

    if (!headline && topCard && typeof topCard.querySelectorAll === 'function') {
      const candidates = Array.from(topCard.querySelectorAll(
        '.text-body-medium, [class*="headline"], p.break-words, div.break-words'
      ));
      for (const el of candidates) {
        if (el.querySelector && el.querySelector('h1')) continue;
        let text = clean(el.innerText || el.textContent);
        if (name && text.toLowerCase().startsWith(name.toLowerCase())) {
          text = clean(text.slice(name.length).replace(/^[\s·\-\|,:]+/, ''));
        }
        if (isValidHeadline(text, name)) {
          headline = text;
          break;
        }
      }
    }

    if (!headline && document.title) {
      const cleanDocTitle = document.title.replace(/^\(\d+\+?\)\s*/, '').replace(/\s*\|\s*LinkedIn.*$/i, '').trim();
      const dashMatch = cleanDocTitle.match(/^[^\-\u2013\u2014]+[\-\u2013\u2014]\s*(.+)$/);
      if (dashMatch && isValidHeadline(dashMatch[1], name)) {
        headline = clean(dashMatch[1]);
      }
    }

    if (!headline) {
      const metaOg = document.querySelector('meta[property="og:title"], meta[name="twitter:title"]')?.getAttribute('content');
      if (metaOg) {
        const cleanMeta = metaOg.replace(/^\(\d+\+?\)\s*/, '').replace(/\s*\|\s*LinkedIn.*$/i, '').trim();
        const dashMatch = cleanMeta.match(/^[^\-\u2013\u2014]+[\-\u2013\u2014]\s*(.+)$/);
        if (dashMatch && isValidHeadline(dashMatch[1], name)) {
          headline = clean(dashMatch[1]);
        }
      }
    }

    if (headline && isFeedPostOrSpam(headline)) {
      headline = null;
    }

    // 4. Location
    let location = null;
    const locSelectors = ['.text-body-small.inline.t-black--light.break-words', '.pv-top-card--list-bullet'];
    for (const sel of locSelectors) {
      const el = document.querySelector(sel);
      if (el) {
        const text = clean(el.innerText);
        if (text && text.includes(',') && text.length < 60 && !text.includes('|') && !text.includes('@')) {
          location = text;
          break;
        }
      }
    }

    // 5. About
    let about = null;
    let aboutStatus = 'not_found';
    let aboutConfidence = 0.0;

    function sanitizeAbout(text) {
      if (!text || typeof text !== 'string') return null;
      let t = clean(text);
      t = t.replace(/(\s*[…\.]{1,3}\s*(more|see more|show more)\s*)+$/i, '').trim();
      if (t.length < 5 || isFeedPostOrSpam(t)) return null;
      if (/^(about|summary|overview|see more|show more)$/i.test(t)) return null;
      return t;
    }

    let aboutContainer = null;
    const aboutAnchor = document.getElementById('about') ||
      document.querySelector('[data-section="about"], [data-section="summary"], a[id="about"]');

    if (aboutAnchor) {
      aboutContainer = aboutAnchor.closest('section, div.artdeco-card, [data-view-name*="card"]') ||
        aboutAnchor.parentElement?.closest('section, div.artdeco-card, [data-view-name*="card"]') ||
        aboutAnchor.parentElement;
    }

    if (!aboutContainer) {
      aboutContainer = getSection('About') || getSection('Summary');
    }

    if (!aboutContainer) {
      const headings = Array.from(document.querySelectorAll('h2, h3, .pvs-header__title, .pv-profile-card__title'));
      for (const h of headings) {
        const ht = clean(h.innerText || h.textContent).toLowerCase();
        if (ht === 'about' || ht === 'summary' || /^about\b/i.test(ht) || /^summary\b/i.test(ht)) {
          aboutContainer = h.closest('section, div.artdeco-card, [data-view-name*="card"]') || h.parentElement?.parentElement;
          if (aboutContainer) break;
        }
      }
    }

    if (!aboutContainer) {
      const editAbout = document.querySelector('a[href*="edit/about"], a[aria-label*="Edit about" i], button[aria-label*="Edit about" i]');
      if (editAbout) {
        aboutContainer = editAbout.closest('section, div.artdeco-card, [data-view-name*="card"]') || editAbout.parentElement?.parentElement;
      }
    }

    if (aboutContainer) {
      // Priority 1: Un-truncated full text from visually-hidden span
      const hiddenSpans = Array.from(aboutContainer.querySelectorAll('.inline-show-more-text span.visually-hidden, span.visually-hidden'));
      for (const hSpan of hiddenSpans) {
        const raw = sanitizeAbout(hSpan.textContent || hSpan.innerText);
        if (raw && raw.length > 10) {
          about = raw;
          aboutStatus = 'extracted';
          aboutConfidence = 0.98;
          break;
        }
      }

      // Priority 2: Direct show-more text or visible container text
      if (!about) {
        const directEls = Array.from(aboutContainer.querySelectorAll(
          '.inline-show-more-text span[aria-hidden="true"], .inline-show-more-text, [class*="inline-show-more"], [class*="display-flex"], .pv-about__summary-text, .pv-shared-text-with-see-more'
        ));
        for (const el of directEls) {
          if (el.querySelector?.('h1, h2, h3, a[href*="edit"]')) continue;
          const t = sanitizeAbout(el.innerText || el.textContent);
          if (t && t.length > 10) {
            about = t;
            aboutStatus = 'extracted';
            aboutConfidence = 0.95;
            break;
          }
        }
      }

      // Priority 3: Scan all text containers inside aboutContainer
      if (!about) {
        const pEls = Array.from(aboutContainer.querySelectorAll('p, div, span'));
        const candidates = [];
        for (const el of pEls) {
          if (el.querySelector?.('h1, h2, h3, a[href*="edit"]')) continue;
          const t = sanitizeAbout(el.innerText || el.textContent);
          if (t && t.length > 15 && !/^(about|summary|experience|skills|education)$/i.test(t)) {
            candidates.push(t);
          }
        }
        if (candidates.length > 0) {
          candidates.sort((a, b) => b.length - a.length);
          about = candidates[0];
          aboutStatus = 'extracted';
          aboutConfidence = 0.88;
        }
      }
    }

    // Priority 4: Sibling search from #about if container was not matched
    if (!about && aboutAnchor) {
      let sib = aboutAnchor.nextElementSibling;
      while (sib) {
        const hidden = sib.querySelector?.('span.visually-hidden');
        if (hidden) {
          const t = sanitizeAbout(hidden.textContent || hidden.innerText);
          if (t && t.length > 10) {
            about = t;
            aboutStatus = 'extracted';
            aboutConfidence = 0.92;
            break;
          }
        }
        const t = sanitizeAbout(sib.innerText || sib.textContent);
        if (t && t.length > 15) {
          about = t;
          aboutStatus = 'extracted';
          aboutConfidence = 0.90;
          break;
        }
        sib = sib.nextElementSibling;
      }
    }

    if (about && isFeedPostOrSpam(about)) {
      about = null;
      aboutStatus = 'not_found';
      aboutConfidence = 0.0;
    }

    // 6. Experience
    const experienceEntries = [];
    let expStatus = 'not_found';
    let expConfidence = 0.0;
    let hasShowAllExp = false;

    const expSection = getSection('Experience');
    if (expSection) {
      function isShowAllExpButton(el) {
        if (!el) return false;
        const href = el.getAttribute?.('href') || '';
        if (href.includes('/details/experience')) return true;
        const aria = (el.getAttribute?.('aria-label') || '').toLowerCase();
        const text = (el.innerText || el.textContent || '').toLowerCase();
        if (/add experience|edit experience/i.test(aria) || /add experience|edit experience/i.test(text)) {
          return false;
        }
        if (/show all \d+ experience|show all experience|see all \d+ experience|see all experience/i.test(text) ||
            /show all \d+ experience|show all experience|see all \d+ experience|see all experience/i.test(aria)) {
          return true;
        }
        if (el.classList?.contains('pvs-list__footer') || el.closest?.('.pvs-list__footer')) {
          return true;
        }
        return false;
      }

      hasShowAllExp = Boolean(
        Array.from(expSection.querySelectorAll('a, button, [data-view-name*="show-all"], .pvs-list__footer')).some(isShowAllExpButton)
      );

      const allLis = Array.from(expSection.querySelectorAll('li.artdeco-list__item, li.pvs-list__paged-list-item, li'));
      const topLevelLis = allLis.filter(li => !li.parentElement?.closest('li'));

      if (topLevelLis.length > 0) {
        for (const li of topLevelLis) {
          const nestedList = li.querySelector('ul');
          if (nestedList) {
            // Grouped positions at a shared company
            const headerNodes = Array.from(li.querySelectorAll('span[aria-hidden="true"], p, div'))
              .filter(el => el.children && el.children.length === 0 && !nestedList.contains(el))
              .map(el => clean(el.innerText))
              .filter(t => t.length > 1 && !/^(experience|see more|show more|\d+\s+skills?)$/i.test(t));
            const headerLines = [...new Set(headerNodes)];
            let sharedCompany = null;
            for (const l of headerLines) {
              if (!isDateOrDuration(l) && !isLocationOrType(l)) {
                sharedCompany = l.split('·')[0].trim();
                break;
              }
            }

            const childLis = Array.from(nestedList.querySelectorAll('li.artdeco-list__item, li.pvs-list__paged-list-item, li'))
              .filter(cli => !cli.parentElement?.closest('li ul li'));
            const listToProcess = childLis.length > 0 ? childLis : Array.from(nestedList.children).filter(c => c.tagName === 'LI');

            for (const cli of listToProcess) {
              const roleNodes = Array.from(cli.querySelectorAll('span[aria-hidden="true"], p, div'))
                .filter(el => el.children && el.children.length === 0)
                .map(el => clean(el.innerText))
                .filter(t => t.length > 1 && !/^(experience|see more|show more|\d+\s+skills?)$/i.test(t));
              const roleLines = [...new Set(roleNodes)];
              if (!roleLines.length) continue;

              let roleTitle = null;
              let roleDuration = null;
              for (const line of roleLines) {
                if (isDateOrDuration(line)) {
                  if (!roleDuration) roleDuration = line.split(/[·•|]/)[0].trim();
                } else if (!isLocationOrType(line)) {
                  if (!roleTitle) roleTitle = line;
                }
              }

              const norm = normalizeTitleAndCompany(roleTitle, sharedCompany, headline);
              if (norm.title || norm.company) {
                experienceEntries.push({
                  title: norm.title,
                  company: norm.company,
                  duration: roleDuration,
                  isCurrent: experienceEntries.length === 0
                });
              }
            }
          } else {
            // Standalone single position
            const textNodes = Array.from(li.querySelectorAll('span[aria-hidden="true"], p, div'))
              .filter(el => el.children && el.children.length === 0)
              .map(el => clean(el.innerText))
              .filter(t => t.length > 1 && !/^(experience|see more|show more|\d+\s+skills?)$/i.test(t));

            const lines = [...new Set(textNodes)];
            if (!lines.length) continue;

            let entryTitle = null;
            let entryCompany = null;
            let entryDuration = null;

            const roleAndCo = [];
            for (const line of lines) {
              if (isDateOrDuration(line)) {
                if (!entryDuration) entryDuration = line.split(/[·•|]/)[0].trim();
              } else if (!isLocationOrType(line)) {
                roleAndCo.push(line);
              }
            }

            if (roleAndCo.length >= 2) {
              entryTitle = roleAndCo[0];
              entryCompany = roleAndCo[1].split('·')[0].trim();
            } else if (roleAndCo.length === 1) {
              const single = roleAndCo[0].split('·')[0].trim();
              const hlTitle = extractFromHeadline(headline, 'title');
              const hlCo = extractFromHeadline(headline, 'company');
              if (hlCo && single.toLowerCase() === hlCo.toLowerCase()) {
                entryCompany = single;
                entryTitle = hlTitle || null;
              } else {
                entryTitle = single;
              }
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
      }

      if (experienceEntries.length > 0) {
        expStatus = 'extracted';
        expConfidence = hasShowAllExp ? 0.75 : 0.95;
      } else {
        expStatus = 'failed';
        expConfidence = 0.3;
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

    // 7. Education
    const educationEntries = [];
    let eduStatus = 'not_found';
    let eduConfidence = 0.0;
    let hasShowAllEdu = false;

    const eduSection = getSection('Education');
    if (eduSection) {
      hasShowAllEdu = Boolean(
        eduSection.querySelector('a[href*="/details/education"], button[aria-label*="education" i], .pvs-list__footer, [data-view-name*="show-all"]') ||
        Array.from(eduSection.querySelectorAll('a, button, span')).some(el => /show all \d+ education|show all education/i.test(el.innerText || ''))
      );

      const pTags = Array.from(eduSection.querySelectorAll('p'))
        .filter(p => p.children && p.children.length === 0)
        .map(p => clean(p.innerText))
        .filter(t => t.length > 2 && t !== 'Education');
      for (let i = 0; i < pTags.length; i += 3) {
        if (pTags[i]) {
          educationEntries.push([pTags[i], pTags[i + 1]].filter(Boolean).join(' - '));
        }
      }
      if (educationEntries.length > 0) {
        eduStatus = 'extracted';
        eduConfidence = hasShowAllEdu ? 0.75 : 0.90;
      } else {
        eduStatus = 'failed';
        eduConfidence = 0.3;
      }
    }

    // 8. Skills
    const skills = [];
    let skillsStatus = 'not_found';
    let skillsConfidence = 0.0;
    let hasShowAllSkills = false;

    const skillsSection = getSection('Skills');
    if (skillsSection) {
      hasShowAllSkills = Boolean(
        skillsSection.querySelector('a[href*="/details/skills"], button[aria-label*="skill" i], .pvs-list__footer, [data-view-name*="show-all"]') ||
        Array.from(skillsSection.querySelectorAll('a, button, span')).some(el => /show all \d+ skills|show all skills|see all \d+ skills|see all skills/i.test(el.innerText || ''))
      );

      const texts = getSectionTexts(skillsSection);
      texts.filter(t =>
        t !== 'Skills' &&
        t.length < 60 &&
        t.length > 2 &&
        !/\d{4}|follower|connection|endorsement|endorse|show all|see all|dialog|window|escape/i.test(t)
      ).forEach(t => skills.push(t));

      if (skills.length > 0) {
        skillsStatus = 'extracted';
        skillsConfidence = hasShowAllSkills ? 0.75 : 0.90;
      } else {
        skillsStatus = 'failed';
        skillsConfidence = 0.3;
      }
    }

    // 9. Recent Posts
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
          if (/dialog|window|escape|cancel|close|beginning|notifications|premium|people you may|you might/i.test(low)) return false;
          if (/\b\d+[\d,\s]*(followers|connections|members)\b/i.test(low)) return false;
          if (/reposted this|shared this|liked this|commented on this|view full post|show all activity/i.test(low)) return false;
          if (/\b(flat|flats|apartment|apartments|house|houses|rent|renting|rental|broker|brokerage|without broker|bhk|pg|paying guest|roommate|roommates|property|properties|realty|real estate|lease|sublet|furnish|furnished)\b/i.test(low)) return false;
          if (/\b(we are hiring|we're hiring|hiring for|job alert|immediate joiner|urgent opening|opening for|apply now|send cv|send resume|share cv|share resume)\b/i.test(low)) return false;
          if (t.includes('|')) return false;
          if (cleanHead && (low.includes(cleanHead.slice(0, 30)) || cleanHead.includes(low.slice(0, 30)))) return false;
          if (cleanName && low.startsWith(cleanName)) return false;
          return true;
        })
        .forEach(t => { if (!recentPosts.includes(t)) recentPosts.push(t); });
    }

    const relationship = detectProfileButtonsAndStatus();
    const resumeLink = findResumeLink();

    const sectionMeta = {
      experience: { data: experienceEntries, status: expStatus, confidence: expConfidence, isComplete: expStatus === 'extracted' && !hasShowAllExp },
      education: { data: educationEntries, status: eduStatus, confidence: eduConfidence, isComplete: eduStatus === 'extracted' && !hasShowAllEdu },
      skills: { data: skills, status: skillsStatus, confidence: skillsConfidence, isComplete: skillsStatus === 'extracted' && !hasShowAllSkills },
      about: { data: about, status: aboutStatus, confidence: aboutConfidence, isComplete: true }
    };

    return {
      name,
      avatarUrl,
      bannerUrl,
      headline,
      currentTitle,
      currentCompany,
      location,
      about,
      resumeLink,
      recentPosts: recentPosts.slice(0, 3),
      experienceEntries,
      pastCompanies,
      educationEntries,
      skills,
      sectionMeta,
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

  function findResumeLink() {
    const featuredSec = getSection('Featured');
    if (featuredSec) {
      const links = Array.from(featuredSec.querySelectorAll('a[href]'));
      for (const a of links) {
        const href = a.href || '';
        const text = (a.innerText || '').toLowerCase();
        const aria = (a.getAttribute?.('aria-label') || '').toLowerCase();
        if (href.includes('linkedin.com')) continue;
        if (/\b(resume|curriculum-vitae)\b.*\.pdf$/i.test(href) ||
          (/\.pdf$/i.test(href) && (/resume/i.test(text) || /resume/i.test(aria)))) {
          return href;
        }
      }
    }
    return null;
  }

  // Robust Single Page Application (SPA) URL & Navigation Observer
  if (typeof window.__OUTREACHPILOT_CLEANUP__ === 'function') {
    try {
      window.__OUTREACHPILOT_CLEANUP__();
    } catch (_) {}
  }
  window.__OUTREACHPILOT_CLEANUP__ = cleanupLifecycle;

  let lastObservedUrl = window.location.href;

  function onUrlOrNavChanged() {
    if (isTornDown || !isExtensionContextValid()) {
      cleanupLifecycle();
      return;
    }
    if (window.location.href !== lastObservedUrl) {
      lastObservedUrl = window.location.href;
      setTimeout(() => {
        if (!isTornDown && isExtensionContextValid()) {
          checkAndReportContext();
        }
      }, 700);
    }
  }

  // 1. Intercept pushState and replaceState safely once
  if (!window.__OUTREACHPILOT_HISTORY_INTERCEPTED__) {
    window.__OUTREACHPILOT_HISTORY_INTERCEPTED__ = true;
    try {
      const origPushState = history.pushState;
      history.pushState = function() {
        origPushState.apply(this, arguments);
        onUrlOrNavChanged();
      };

      const origReplaceState = history.replaceState;
      history.replaceState = function() {
        origReplaceState.apply(this, arguments);
        onUrlOrNavChanged();
      };
    } catch (_) {}
  }

  // 2. popstate listener for back/forward navigation
  window.addEventListener('popstate', onUrlOrNavChanged);

  // 3. MutationObserver on document
  try {
    urlMutationObserver = new MutationObserver(onUrlOrNavChanged);
    urlMutationObserver.observe(document.documentElement || document.body, { childList: true, subtree: true });
  } catch (_) {}

  // 4. Polling fallback every 1.2s to guarantee no missed navigation
  navIntervalId = setInterval(onUrlOrNavChanged, 1200);

  if (typeof window !== 'undefined') {
    window.__OUTREACHPILOT_SCRAPE_PROFILE__ = scrapeProfile;
    window.__OUTREACHPILOT_IS_VALID_HEADLINE__ = isValidHeadline;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      clean,
      isValidHeadline,
      isFeedPostOrSpam,
      getSection,
      scrapeProfile
    };
  }

})();
