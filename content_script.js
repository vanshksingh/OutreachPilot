(function () {
  'use strict';

  // content_script.js: Extracts profile data and monitors profile sync events.
  // Strictly avoids em dashes and respects user privacy.

  // Re-injectable message listener to allow dynamic updates without page reload
  if (window.__HUBLOOP_MESSAGE_LISTENER__) {
    chrome.runtime.onMessage.removeListener(window.__HUBLOOP_MESSAGE_LISTENER__);
  }

  window.__HUBLOOP_MESSAGE_LISTENER__ = (msg, sender, sendResponse) => {
    if (msg.action === 'scrapeProfile') {
      scrapeWithScroll().then(profile => {
        sendResponse({ success: true, data: profile });
      }).catch(err => {
        sendResponse({ success: false, error: err.message });
      });
      return true;
    }

    if (msg.action === 'checkIfOwnProfile') {
      const isOwn = detectIfOwnProfile();
      sendResponse({ isOwn });
      return true;
    }
  };

  chrome.runtime.onMessage.addListener(window.__HUBLOOP_MESSAGE_LISTENER__);

  if (!window.__HUBLOOP_CONTENT_SCRIPT_INITIALIZED__) {
    window.__HUBLOOP_CONTENT_SCRIPT_INITIALIZED__ = true;

    // Auto-run on page load to detect if user is visiting their own profile or in messaging
    window.addEventListener('load', () => {
      setTimeout(() => {
        checkAndReportContext();
      }, 1200);
    });
  }

  // ─── Module-level Helper Functions ─────────────────────────────────────────────

  function _csClean(str) {
    return (str || '').replace(/\s+/g, ' ').replace(/[\u2014\u2013]/g, '-').trim();
  }

  function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // Scope the profile top card strictly to the container with h1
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

  // Find a profile section by its h2/heading text or ID anchor - MODULE LEVEL
  window.getSection = getSection;
  window.__HUBLOOP_GET_SECTION__ = getSection;
  function getSection(heading) {
    const low = heading.toLowerCase();
    // 1. Direct ID anchor match
    const byId = document.querySelector(`section#${low}`) ||
      document.querySelector(`#${low}`)?.closest?.('section, div.artdeco-card, [data-view-name*="card"], div') ||
      document.querySelector(`div#${low}`)?.closest?.('section, div.artdeco-card, [data-view-name*="card"], div') ||
      document.querySelector(`section[data-section="${low}"]`);
    if (byId) return byId;

    // 2. Heading text search across all sections
    return Array.from(document.querySelectorAll('section, div.artdeco-card, [data-view-name*="card"]')).find(s => {
      const headingEl = s.querySelector('h2, .pvs-header__title, .pv-profile-card__title, h3, span[aria-hidden="true"]');
      return headingEl && headingEl.innerText?.trim().toLowerCase().includes(low);
    }) || null;
  }

  // Get all leaf text nodes from a section
  function getSectionTexts(section) {
    if (!section || typeof section.querySelectorAll !== 'function') return [];
    return Array.from(section.querySelectorAll('p, span'))
      .filter(el => el.children && el.children.length === 0)
      .map(el => _csClean(el.innerText))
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
      const temp = t;
      t = c || hlTitle || null;
      c = temp;
    } else if (hlTitle && c && c.toLowerCase() === hlTitle.toLowerCase()) {
      const temp = c;
      c = t || hlCompany || null;
      t = temp;
    }

    const titleKeywords = /\b(engineer|developer|designer|manager|director|lead|founder|co-founder|ceo|cto|cpo|cro|cmo|vp|head\s+of|architect|analyst|consultant|specialist|intern|fellow|officer|partner|recruiter|coordinator|executive|scientist|researcher)\b/i;
    if (t && c && !titleKeywords.test(t) && titleKeywords.test(c)) {
      const temp = t;
      t = c;
      c = temp;
    }

    if (!t && hlTitle) t = hlTitle;
    if (!c && hlCompany) c = hlCompany;

    return { title: t, company: c };
  }

  function detectConnectionDegree() {
    const topCard = getTopCard();
    if (!topCard || typeof topCard.querySelector !== 'function') return null;

    // 1. Specific distance badge elements in hero section
    const distEl = topCard.querySelector('.dist-value, [class*="distance-badge"], [class*="dist-value"]');
    if (distEl && distEl.innerText) {
      const t = distEl.innerText.trim();
      if (/1st/i.test(t)) return '1st';
      if (/2nd/i.test(t)) return '2nd';
      if (/3rd/i.test(t)) return '3rd';
    }

    // 2. Near h1 title container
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

    // Signal 1: Check link to profile in global navigation / header
    const navProfileLinks = Array.from(document.querySelectorAll('header a[href*="/in/"], nav a[href*="/in/"], .global-nav a[href*="/in/"], a.global-nav__card-view-profile-link, a[data-control-name*="view_profile"]'));
    const currentPath = (window.location.pathname || '').toLowerCase().replace(/\/+$/, '');
    for (const a of navProfileLinks) {
      const href = a.getAttribute?.('href') || a.href || '';
      const hrefPath = href.split('?')[0].toLowerCase().replace(/\/+$/, '');
      if (hrefPath && currentPath && hrefPath.includes('/in/') && (hrefPath === currentPath || currentPath.endsWith(hrefPath) || hrefPath.endsWith(currentPath))) {
        return true;
      }
    }

    // Signal 2: Global Nav Me Avatar alt text matches page H1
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

    // Signal 3: Owner-exclusive edit buttons across top card and sections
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

    // Signal 4: Owner-only buttons and links: "Open to", "Add section", "Enhance profile"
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

    // Signal 5: Owner cards ("Private to you", "Analytics & tools")
    const ownerTexts = Array.from(document.querySelectorAll('section h2, .pvs-header__subtitle, h2, h3'));
    const hasPrivateCards = ownerTexts.some(el => {
      const t = (el.innerText || '').toLowerCase();
      return t.includes('private to you') || t.includes('analytics & tools') || t.includes('analytics and tools');
    });
    if (hasPrivateCards) return true;

    // Signal 6: Top card contains owner-only action buttons or edit trigger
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
    // 1. Self profile check via owner-only buttons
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

    // 2. Scope search strictly to the profile top card
    const topCard = getTopCard();
    const rawButtons = Array.from(topCard.querySelectorAll('button, a.artdeco-button, div[role="button"]'));
    const buttons = rawButtons.filter(b => typeof b.closest === 'function' && !b.closest('#msg-overlay, aside, nav, header[role="banner"], .feed-shared-update-v2, .pvs-list'));

    let hasPendingButton = false;
    let hasConnectButton = false;
    let hasFollowButton = false;

    for (const b of buttons) {
      const text = (b.innerText || '').trim().toLowerCase();
      const aria = (b.getAttribute('aria-label') || '').toLowerCase();

      // Check for Connect button
      if (
        text === 'connect' ||
        (aria.includes('invite') && aria.includes('to connect')) ||
        aria.endsWith('to connect') ||
        aria === 'connect'
      ) {
        hasConnectButton = true;
      }

      // Check for Follow button
      if (text === 'follow' || aria.startsWith('follow ')) {
        hasFollowButton = true;
      }

      // Check for Pending invitation button
      if (
        text === 'pending' ||
        text === 'invitation sent' ||
        aria.includes('withdraw invitation') ||
        aria.includes('pending invitation')
      ) {
        hasPendingButton = true;
      }
    }

    // 3. Degree badge detection in hero section
    const degree = detectConnectionDegree();

    // If Connect or Follow button is present, definitely not connected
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

    // If 1st degree badge found, already connected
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

    // If pending button is found, request has already been sent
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

    // If 2nd or 3rd degree badge found, not connected
    if (degree === '2nd' || degree === '3rd') {
      return {
        status: 'not_connected',
        degree,
        reason: 'Not connected',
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
    const isOwn = detectIfOwnProfile();
    if (isOwn) {
      try {
        const profile = scrapeProfile();
        chrome.runtime.sendMessage({
          action: 'ownProfileDetected',
          data: profile
        });
      } catch (_) { }
    } else if (window.location.href.includes('/in/') || window.location.href.includes('/messaging/')) {
      chrome.runtime.sendMessage({
        action: 'contextualIntentDetected',
        url: window.location.href
      });
    }
  }

  async function scrapeWithScroll() {
    window.scrollTo(0, 800); await wait(450);
    window.scrollTo(0, 1600); await wait(450);
    window.scrollTo(0, 2400); await wait(500);
    window.scrollTo(0, 0); await wait(250);
    return scrapeProfile();
  }

  function scrapeProfile() {
    const clean = _csClean;
    const topCard = getTopCard();

    // Avatar / Profile photo extraction
    let avatarUrl = null;
    const avatarEl = document.querySelector('img.pv-top-card-profile-picture__image') ||
      document.querySelector('.evi-image') ||
      document.querySelector('button.pv-top-card__edit-photo img') ||
      document.querySelector('.presence-entity__image');
    if (avatarEl && avatarEl.src && !avatarEl.src.includes('ghost')) {
      avatarUrl = avatarEl.src;
    }

    // Name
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

    // Headline
    let headline = null;

    // Messaging thread extraction fallback
    let messagingUrl = null;
    if (!name || window.location.href.includes('/messaging')) {
      const msgLink = document.querySelector(
        '.msg-thread__topcard a[href*="/in/"], ' +
        '.msg-entity-lockup a[href*="/in/"], ' +
        '.msg-title-bar a[href*="/in/"], ' +
        '.msg-conversation-header a[href*="/in/"], ' +
        'a.msg-thread__link-to-profile'
      );
      if (msgLink) {
        const msgName = clean(msgLink.innerText);
        if (msgName && msgName.length > 1 && msgName.toLowerCase() !== 'messaging') {
          name = msgName;
        }
        const href = msgLink.getAttribute('href') || '';
        if (href.includes('/in/')) {
          messagingUrl = href.startsWith('http') ? href.split('?')[0] : `https://www.linkedin.com${href.split('?')[0]}`;
        }
      }
      const msgHeadlineEl = document.querySelector(
        '.msg-entity-lockup__entity-info, ' +
        '.msg-entity-lockup__subtitle, ' +
        '.msg-thread__topcard .text-body-small, ' +
        '.msg-thread__topcard p, ' +
        '.msg-title-bar__entity-info'
      );
      if (msgHeadlineEl && !headline) {
        const hText = clean(msgHeadlineEl.innerText);
        if (hText && hText.length > 2 && hText.toLowerCase() !== name.toLowerCase()) {
          headline = hText;
        }
      }
      const msgAvatarEl = document.querySelector('.msg-entity-lockup img, .msg-thread__topcard img');
      if (msgAvatarEl && msgAvatarEl.src && !msgAvatarEl.src.includes('ghost') && !avatarUrl) {
        avatarUrl = msgAvatarEl.src;
      }
    }

    // 1. Direct headline selector inside left panel (LinkedIn's primary headline container)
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

    // 2. Class and attribute selectors across the top card
    if (!headline && topCard && typeof topCard.querySelectorAll === 'function') {
      const mediumEls = Array.from(topCard.querySelectorAll(
        '.pv-text-details__left-panel .text-body-medium, ' +
        '.text-body-medium.break-words, ' +
        'div[data-generated-suggestion-target], ' +
        '.pv-top-card-section__headline, ' +
        '.top-card-layout__headline, ' +
        '[data-field="headline"], ' +
        '[data-view-name*="headline"], ' +
        '.text-body-medium'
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

    // 3. Fallback: Sibling element of h1's container
    if (!headline && h1) {
      const parentContainer = (typeof h1.closest === 'function' ? h1.closest('.pv-text-details__left-panel') : null) || h1.parentElement?.parentElement || h1.parentElement;
      if (parentContainer && typeof parentContainer.querySelectorAll === 'function') {
        const allTexts = Array.from(parentContainer.querySelectorAll('div, p, span'))
          .filter(el => el.children && el.children.length === 0)
          .map(el => clean(el.innerText))
          .filter(t => t.length > 3 && t.toLowerCase() !== name.toLowerCase() && !/^(contact info|connections?|followers?|mutual|1st|2nd|3rd|verified|he\/him|she\/her|they\/them)$/i.test(t));
        if (allTexts.length > 0) {
          headline = allTexts[0];
        }
      }
    }

    // 4. Fallback: Document title (e.g. "Vansh Kumar Singh - Full-Stack AI Engineer | LinkedIn")
    if (!headline && document.title) {
      const cleanDocTitle = document.title.replace(/^\(\d+\+?\)\s*/, '').replace(/\s*\|\s*LinkedIn.*$/i, '').trim();
      const dashMatch = cleanDocTitle.match(/^[^\-\u2013\u2014]+[\-\u2013\u2014]\s*(.+)$/);
      if (dashMatch && dashMatch[1].trim().length > 3) {
        headline = clean(dashMatch[1]);
      }
    }

    // 5. Fallback: Meta description tag
    if (!headline) {
      const ogDesc = document.querySelector('meta[property="og:description"]')?.getAttribute('content') || '';
      if (ogDesc && ogDesc.length > 5) {
        const firstChunk = ogDesc.split(/·|•|\. Experience:|\. Education:/)[0].trim();
        if (firstChunk && firstChunk.length > 3 && firstChunk.toLowerCase() !== name.toLowerCase()) {
          headline = clean(firstChunk);
        }
      }
    }
    if (!headline) {
      const metaDesc = document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
      if (metaDesc) {
        const match = metaDesc.match(/·\s*([^·•\n]+?)\s*(?:·|•|\.|$)/);
        if (match && match[1].trim().length > 3) {
          headline = clean(match[1]);
        }
      }
    }

    // 6. Section candidate search
    if (!headline) {
      const allSections = Array.from(document.querySelectorAll('section, div.artdeco-card'));
      for (const sec of allSections) {
        if (sec.querySelector('h1')) {
          const candidates = Array.from(sec.querySelectorAll('p, div, span'))
            .filter(el => el.children && el.children.length === 0)
            .map(el => clean(el.innerText))
            .filter(t => t.length > 3 && t.toLowerCase() !== name.toLowerCase() && !t.includes('connection') && !t.includes('contact info') && !t.includes('followers'));
          const headlineEl = candidates.find(t =>
            t.includes('|') || t.includes('@') || t.includes('·') ||
            /manager|engineer|analyst|developer|designer|founder|director|lead|specialist|consultant|intern|fellow|trainee|architect|student|specializing/i.test(t)
          ) || candidates[0];
          if (headlineEl) { headline = headlineEl; break; }
        }
      }
    }

    // Location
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
    if (!location) {
      const allSections = Array.from(document.querySelectorAll('section'));
      for (const sec of allSections) {
        if (sec.querySelector('h1')) {
          const pTags = Array.from(sec.querySelectorAll('p'))
            .filter(p => p.children && p.children.length === 0)
            .map(p => clean(p.innerText))
            .filter(t => t.length > 3);
          const locEl = pTags.find(t =>
            t.includes(',') && t.length < 60 && !t.includes('|') && !t.includes('@')
          );
          if (locEl) { location = locEl; break; }
        }
      }
    }

    // About / Bio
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

    // Experience
    const experienceEntries = [];
    const expSection = getSection('Experience');
    if (expSection) {
      // Collect experience items by list items first (ul > li)
      const listItems = Array.from(expSection.querySelectorAll('li.artdeco-list__item, li.pvs-list__paged-list-item, li'));
      if (listItems.length > 0) {
        for (const li of listItems) {
          // Collect text elements inside this experience entry
          const textNodes = Array.from(li.querySelectorAll('span[aria-hidden="true"], p, div'))
            .filter(el => el.children && el.children.length === 0)
            .map(el => clean(el.innerText))
            .filter(t => t.length > 1 && !/^(experience|see more|show more|\d+\s+skills?)$/i.test(t));

          // Deduplicate sequential identical strings
          const lines = [];
          for (const t of textNodes) {
            if (!lines.includes(t)) lines.push(t);
          }

          if (!lines.length) continue;

          let entryTitle = null;
          let entryCompany = null;
          let entryDuration = null;

          // Separate lines by type: date/duration, location/type, or name/role
          const roleAndCo = [];
          for (const line of lines) {
            if (isDateOrDuration(line)) {
              if (!entryDuration) entryDuration = line;
            } else if (isLocationOrType(line)) {
              // Location or employment type (skip)
            } else {
              roleAndCo.push(line);
            }
          }

          if (roleAndCo.length >= 2) {
            entryTitle = roleAndCo[0];
            entryCompany = roleAndCo[1].split('·')[0].trim();
          } else if (roleAndCo.length === 1) {
            // If only 1 text, check if it matches headline title or company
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

          // Safety guards: Never allow date or duration to masquerade as company or title
          if (entryCompany && (isDateOrDuration(entryCompany) || isLocationOrType(entryCompany))) {
            entryCompany = null;
          }
          if (entryTitle && (isDateOrDuration(entryTitle) || isLocationOrType(entryTitle))) {
            entryTitle = null;
          }

          const norm = normalizeTitleAndCompany(entryTitle, entryCompany, headline);
          entryTitle = norm.title;
          entryCompany = norm.company;

          if (entryTitle || entryCompany) {
            experienceEntries.push({
              title: entryTitle,
              company: entryCompany,
              duration: entryDuration,
              isCurrent: experienceEntries.length === 0
            });
          }
        }
      }

      // Fallback: if list item parsing found nothing, inspect paragraph tags safely
      if (experienceEntries.length === 0) {
        const pTags = Array.from(expSection.querySelectorAll('p, span[aria-hidden="true"]'))
          .filter(p => p.children && p.children.length === 0)
          .map(p => clean(p.innerText))
          .filter(t => t.length > 2 && !/^(experience|see more|show more)$/i.test(t));

        const filtered = pTags.filter(t => !isDateOrDuration(t) && !isLocationOrType(t));
        for (let i = 0; i < filtered.length; i += 2) {
          const rawT = filtered[i];
          const rawC = filtered[i + 1] ? filtered[i + 1].split('·')[0].trim() : null;
          const norm = normalizeTitleAndCompany(rawT, rawC, headline);
          if (norm.title || norm.company) {
            experienceEntries.push({
              title: norm.title,
              company: norm.company,
              duration: null,
              isCurrent: experienceEntries.length === 0
            });
          }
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

    // Skills
    const skills = [];
    const skillsSection = getSection('Skills');
    if (skillsSection) {
      const texts = getSectionTexts(skillsSection);
      texts.filter(t =>
        t !== 'Skills' &&
        t.length < 60 &&
        t.length > 2 &&
        !/\d{4}|follower|connection|endorsement|endorse|show all|see all|dialog|window|escape/i.test(t)
      ).forEach(t => skills.push(t));
    }

    // Education
    const educationEntries = [];
    const eduSection = getSection('Education');
    if (eduSection) {
      const pTags = Array.from(eduSection.querySelectorAll('p'))
        .filter(p => p.children && p.children.length === 0)
        .map(p => clean(p.innerText))
        .filter(t => t.length > 2 && t !== 'Education');
      for (let i = 0; i < pTags.length; i += 3) {
        if (pTags[i]) {
          educationEntries.push(
            [pTags[i], pTags[i + 1]].filter(Boolean).join(' - ')
          );
        }
      }
    }

    // Recent Posts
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
          // Ignore dialog and navigation boilerplates
          if (/dialog|window|escape|cancel|close|beginning|notifications|premium|people you may|you might/i.test(low)) return false;
          // Ignore follower counts, connections, and activity feed meta lines
          if (/\b\d+[\d,\s]*(followers|connections|members)\b/i.test(low)) return false;
          if (/reposted this|shared this|liked this|commented on this|view full post|show all activity/i.test(low)) return false;
          // Exclude pipe-separated job headlines or matches with profile name/headline
          if (t.includes('|')) return false;
          if (cleanHead && (low.includes(cleanHead.slice(0, 30)) || cleanHead.includes(low.slice(0, 30)))) return false;
          if (cleanName && low.startsWith(cleanName)) return false;
          return true;
        })
        .forEach(t => { if (!recentPosts.includes(t)) recentPosts.push(t); });
    }

    const relationship = detectProfileButtonsAndStatus();
    const resumeLink = findResumeLink();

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
      connectionStatus: relationship.status, // 'self' | 'connected' | 'pending' | 'not_connected'
      connectionDegree: relationship.degree, // '1st' | '2nd' | '3rd' | null
      connectionReason: relationship.reason,
      hasConnectButton: relationship.hasConnectButton || false,
      hasFollowButton: relationship.hasFollowButton || false,
      hasPendingButton: relationship.hasPendingButton || false
    };
  }

  function findResumeLink() {
    // Only detect if an explicit resume PDF document exists in the Featured section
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

  // ─── SPA URL & Navigation Observer ───────────────────────────────────────────
  let lastObservedUrl = window.location.href;
  const urlMutationObserver = new MutationObserver(() => {
    if (window.location.href !== lastObservedUrl) {
      lastObservedUrl = window.location.href;
      setTimeout(() => {
        checkAndReportContext();
      }, 900);
    }
  });
  urlMutationObserver.observe(document.body || document.documentElement, { childList: true, subtree: true });

  window.addEventListener('popstate', () => {
    if (window.location.href !== lastObservedUrl) {
      lastObservedUrl = window.location.href;
      setTimeout(() => {
        checkAndReportContext();
      }, 900);
    }
  });

})();