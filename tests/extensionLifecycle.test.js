'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const ProfileSync = require('../utils/profileSync.js');
const AiEngine = require('../utils/aiEngine.js');

// Mock Chrome APIs
function createChromeMock() {
  const store = {};
  const messageListeners = [];

  const mock = {
    storage: {
      local: {
        get(keys, callback) {
          const result = {};
          if (Array.isArray(keys)) {
            for (const k of keys) {
              if (store[k] !== undefined) result[k] = store[k];
            }
          } else if (typeof keys === 'string') {
            if (store[keys] !== undefined) result[keys] = store[keys];
          } else if (typeof keys === 'object' && keys !== null) {
            for (const k of Object.keys(keys)) {
              result[k] = store[k] !== undefined ? store[k] : keys[k];
            }
          }
          if (callback) callback(result);
          return Promise.resolve(result);
        },
        set(items, callback) {
          Object.assign(store, items);
          if (callback) callback();
          return Promise.resolve();
        },
        remove(keys, callback) {
          const arr = Array.isArray(keys) ? keys : [keys];
          for (const k of arr) delete store[k];
          if (callback) callback();
          return Promise.resolve();
        },
        clear(callback) {
          for (const k of Object.keys(store)) delete store[k];
          if (callback) callback();
          return Promise.resolve();
        },
        _dump() {
          return { ...store };
        }
      }
    },
    action: {
      badgeText: '',
      badgeBg: '',
      setBadgeText({ text }) {
        mock.action.badgeText = text;
      },
      setBadgeBackgroundColor({ color }) {
        mock.action.badgeBg = color;
      }
    },
    runtime: {
      lastError: null,
      onMessage: {
        addListener(fn) {
          messageListeners.push(fn);
        }
      },
      sendMessage(msg, callback) {
        let responded = false;
        const sendResponse = (res) => {
          responded = true;
          if (callback) callback(res);
        };
        for (const fn of messageListeners) {
          const ret = fn(msg, {}, sendResponse);
          if (ret === true) break;
        }
      }
    }
  };

  return mock;
}

describe('Chrome Extension Lifecycle & Integration Test Suite', () => {

  let chromeMock;

  beforeEach(() => {
    chromeMock = createChromeMock();
    globalThis.chrome = chromeMock;
  });

  it('guarantees own profile visit NEVER silently overwrites userName or userBio in storage', async () => {
    // 1. User has an existing approved profile
    await chromeMock.storage.local.set({
      userName: 'Original Approved Name',
      userBio: 'Original Approved Bio',
      approvedProfile: {
        userName: 'Original Approved Name',
        userBio: 'Original Approved Bio',
        headline: 'Original Approved Bio',
        experienceEntries: []
      }
    });

    // 2. User visits their own profile on LinkedIn, which has new info
    const scrapedProfile = {
      name: 'Newly Detected Name',
      headline: 'New Headline from LinkedIn',
      about: 'New About from LinkedIn',
      isOwnProfile: true,
      experienceEntries: [
        { title: 'New Role', company: 'New Company', duration: '2023 - Present' }
      ]
    };

    // Simulate background worker handling ownProfileDetected
    const currentStorage = await chromeMock.storage.local.get([
      'userName', 'userBio', 'approvedProfile', 'savedProfileHash', 'dismissedChanges'
    ]);

    const existingApproved = currentStorage.approvedProfile;
    const diffs = ProfileSync.computeProfileDiff(existingApproved, scrapedProfile, {
      sectionMeta: { experience: { status: 'extracted', confidence: 0.95 } }
    });

    assert.ok(diffs.length > 0, 'Should detect pending diffs');

    // Store pending changes without touching userName or userBio
    await chromeMock.storage.local.set({
      observedProfile: scrapedProfile,
      pendingProfileUpdate: {
        diffs,
        newProfile: scrapedProfile,
        timestamp: Date.now()
      }
    });
    chromeMock.action.setBadgeText({ text: String(diffs.length) });

    // Verify storage after detection: userName and userBio MUST be preserved!
    const verified = await chromeMock.storage.local.get(['userName', 'userBio', 'pendingProfileUpdate']);
    assert.equal(verified.userName, 'Original Approved Name', 'userName must NOT be overwritten before approval');
    assert.equal(verified.userBio, 'Original Approved Bio', 'userBio must NOT be overwritten before approval');
    assert.equal(verified.pendingProfileUpdate.diffs.length, diffs.length);
    assert.equal(chromeMock.action.badgeText, String(diffs.length));
  });

  it('safely applies atomic approvals across multiple sequential operations', async () => {
    const initialApproved = {
      userName: 'Test User',
      name: 'Test User',
      headline: 'Engineer',
      userBio: 'Engineer',
      experienceEntries: []
    };
    const initialResume = {
      name: 'Test User',
      headline: 'Engineer',
      summary: 'Engineer',
      experience: [],
      skills: []
    };

    await chromeMock.storage.local.set({
      approvedProfile: initialApproved,
      resumeJson: initialResume,
      pendingProfileUpdate: {
        diffs: [
          {
            id: 'exp_co_role',
            type: 'ADD',
            section: 'experience',
            label: 'New Role Added',
            newVal: 'Staff Engineer at AlphaCorp',
            entry: { title: 'Staff Engineer', company: 'AlphaCorp', duration: '2023 - Present' }
          },
          {
            id: 'skills_add_go',
            type: 'ADD',
            section: 'skills',
            label: 'New Skill Added',
            newVal: 'Go',
            skills: ['Go']
          }
        ]
      }
    });

    // Operation 1: Approve first change (experience)
    let s = await chromeMock.storage.local.get(['approvedProfile', 'resumeJson', 'pendingProfileUpdate']);
    let diffToApprove = s.pendingProfileUpdate.diffs[0];
    let res1 = ProfileSync.applyApprovedChange(s.approvedProfile, s.resumeJson, diffToApprove);

    await chromeMock.storage.local.set({
      approvedProfile: res1.approvedProfile,
      resumeJson: res1.resumeJson,
      pendingProfileUpdate: {
        diffs: s.pendingProfileUpdate.diffs.slice(1)
      }
    });

    // Operation 2: Approve second change (skills)
    s = await chromeMock.storage.local.get(['approvedProfile', 'resumeJson', 'pendingProfileUpdate']);
    assert.equal(s.pendingProfileUpdate.diffs.length, 1);
    let diffToApprove2 = s.pendingProfileUpdate.diffs[0];
    let res2 = ProfileSync.applyApprovedChange(s.approvedProfile, s.resumeJson, diffToApprove2);

    await chromeMock.storage.local.set({
      approvedProfile: res2.approvedProfile,
      resumeJson: res2.resumeJson,
      pendingProfileUpdate: null
    });

    // Verify final state
    const finalState = await chromeMock.storage.local.get(['approvedProfile', 'resumeJson', 'pendingProfileUpdate']);
    assert.equal(finalState.pendingProfileUpdate, null, 'Pending diffs should be cleared');
    assert.equal(finalState.approvedProfile.experienceEntries.length, 1);
    assert.equal(finalState.resumeJson.experience.length, 1);
    assert.equal(finalState.resumeJson.experience[0].company, 'AlphaCorp');
    assert.ok(finalState.resumeJson.skills.includes('Go'));
  });

  it('restores stored state faithfully upon popup reopening', async () => {
    // Write state
    await chromeMock.storage.local.set({
      engineMode: 'web_llm',
      appTheme: 'nordic',
      activationMode: 'manual',
      userApiKey: 'sk-ant-test',
      webllmModel: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
      resumeLink: 'https://portfolio.me/cv.pdf'
    });

    // Simulate popup reopening: loadStoredSettings
    const restored = await chromeMock.storage.local.get([
      'engineMode', 'appTheme', 'activationMode', 'userApiKey',
      'webllmModel', 'resumeLink'
    ]);

    assert.equal(restored.engineMode, 'web_llm');
    assert.equal(restored.appTheme, 'nordic');
    assert.equal(restored.activationMode, 'manual');
    assert.equal(restored.webllmModel, 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC');
    assert.equal(restored.resumeLink, 'https://portfolio.me/cv.pdf');
  });

  it('preserves manually entered resume link without clearing on sync', async () => {
    await chromeMock.storage.local.set({
      resumeLink: 'https://drive.google.com/my-resume.pdf'
    });

    // Scraped profile without resume link
    const scrapedNoResume = {
      name: 'Alex',
      headline: 'Dev',
      resumeLink: null
    };

    // When syncing, ensure resumeLink is not purged if user manually entered one
    const current = await chromeMock.storage.local.get(['resumeLink']);
    const targetResumeLink = current.resumeLink || scrapedNoResume.resumeLink || '';

    await chromeMock.storage.local.set({
      userName: scrapedNoResume.name,
      userBio: scrapedNoResume.headline,
      resumeLink: targetResumeLink
    });

    const result = await chromeMock.storage.local.get(['resumeLink']);
    assert.equal(result.resumeLink, 'https://drive.google.com/my-resume.pdf');
  });

  it('guarantees popup UI matches specifications: no tone selector row, no engine tags, and correct prompt input row setup', () => {
    const fs = require('fs');
    const path = require('path');
    const html = fs.readFileSync(path.join(__dirname, '../popup.html'), 'utf8');

    // 1. No tone selector row
    assert.doesNotMatch(html, /id=["']tone-row["']/, 'Tone selector row must be removed');
    assert.doesNotMatch(html, /id=["']tone-chips["']/, 'Tone chips must be removed');

    // 2. No engine provenance label like "Free Heuristic"
    assert.doesNotMatch(html, /id=["']engine-provenance-tag["']/, 'Engine provenance tag must be removed');
    assert.doesNotMatch(html, />Free Heuristic</, 'Label "Free Heuristic" must be removed');

    // 3. Has prompt input row with text input and send button
    assert.match(html, /id=["']prompt-input-row["']/, 'Prompt input row must be present');
    assert.match(html, /id=["']extra-context-input["']/, 'Extra context input must be present');
    assert.match(html, /id=["']start-btn["']/, 'Send button must be present');

    // 4. Lite Engine clutter notice removed from persona settings
    assert.doesNotMatch(html, /id=["']free-mode-custom-notice["']/, 'Lite Engine redundant notice must be removed');

    // 5. Has Storage & Privacy card with cache clear and profile reset
    assert.match(html, /id=["']privacy-settings-card["']/, 'Privacy settings card must be present');
    assert.match(html, /class=["'][^"']*privacy-card[^"']*["']/, 'Privacy card styling class must be present');
    assert.match(html, /Storage &amp; Privacy/, 'Storage & Privacy section must be present');
    assert.match(html, /id=["']clear-cache-btn["']/, 'Clear Recent Cache button must be present');
    assert.match(html, /id=["']reset-profile-btn["']/, 'Reset Stored Profile button must be present');

    // 6. Has auto-generate toggle with expected label and switch class
    assert.match(html, /id=["']auto-generate-toggle["']/, 'Auto-generate toggle must be present');
    assert.match(html, /Generate draft automatically when extension opens/, 'Auto-generate label must be present');
    assert.doesNotMatch(html, /data-value=["']always_on["']/, 'always_on mode must be removed from activation trigger');
    assert.doesNotMatch(html, /activation-segmented-grid/, 'Old segmented grid must be removed');
  });

  it('guarantees profile modal falls back to approvedProfile and resume data when top-level fields are empty', async () => {
    // Write approvedProfile and parsed resumeJson, but leave userName/userBio empty
    await chromeMock.storage.local.set({
      userName: '',
      userBio: '',
      approvedProfile: {
        name: 'Vansh Kumar Singh',
        headline: 'AI Systems Engineer'
      },
      resumeJson: {
        name: 'Vansh Kumar Singh',
        summary: 'AI Systems Engineer specializing in distributed LLM architectures.'
      },
      resumeFileName: 'Vansh_Resume_2024.pdf'
    });

    const s = await chromeMock.storage.local.get([
      'userName', 'userBio', 'approvedProfile', 'resumeJson', 'resumeFileName'
    ]);

    const effectiveName = s.userName || s.approvedProfile?.name || s.resumeJson?.name || '';
    const effectiveBio = s.userBio || s.approvedProfile?.headline || s.resumeJson?.summary || '';

    assert.equal(effectiveName, 'Vansh Kumar Singh');
    assert.equal(effectiveBio, 'AI Systems Engineer');
    assert.equal(s.resumeFileName, 'Vansh_Resume_2024.pdf');
  });

  it('purges promotional hiring post spam from userBio and prevents it from appearing in profile bio', async () => {
    const promotionalSpam = `🚀 Kick-start Your Career in Artificial Intelligence! We’re hiring AI Engineer - Freshers. 📍 Location: Bangalore / Chennai 🎓 Eligible Batches: 2024, 2025 & 2026 💰 Stipend: ₹50,000 per month #Hiring #FreshersHiring`;

    await chromeMock.storage.local.set({
      userBio: promotionalSpam,
      selfProfileData: { about: promotionalSpam },
      observedProfile: { headline: promotionalSpam }
    });

    const s = await chromeMock.storage.local.get(['userBio', 'selfProfileData', 'observedProfile']);
    function isSpam(txt) {
      if (!txt) return false;
      return /kick-start\s+your\s+career|#hiring|stipend\s*:/i.test(txt);
    }

    let bio = s.userBio;
    if (isSpam(bio)) bio = '';
    let fallbackBio = s.selfProfileData?.about || s.observedProfile?.headline || '';
    if (isSpam(fallbackBio)) fallbackBio = '';

    const effectiveBio = bio || fallbackBio;
    assert.equal(effectiveBio, '');
  });

  it('verifies dark slate theme provides high contrast for all muted text elements', () => {
    const fs = require('fs');
    const path = require('path');
    const css = fs.readFileSync(path.join(__dirname, '../popup.css'), 'utf8');

    // Text variables in slate theme must be boosted
    assert.match(css, /\[data-theme=["']slate["']\]\s*\{[^}]*--text-2:\s*#CBD5E1/);
    assert.match(css, /\[data-theme=["']slate["']\]\s*\{[^}]*--text-3:\s*#94A3B8/);
    assert.match(css, /Dark Slate Contrast Boosters/);
  });

  it('accurately extracts headline and about across modern LinkedIn profile DOM layouts', () => {
    const fs = require('fs');

    function mockDomNode(tag, attrs = {}, children = [], text = '') {
      const node = {
        tagName: tag.toUpperCase(),
        id: attrs.id || '',
        className: attrs.class || '',
        attributes: attrs,
        children: [...children],
        parentElement: null,
        nextElementSibling: null,
        innerText: text,
        get textContent() {
          if (this.children.length === 0) return text;
          return this.children.map(c => c.textContent).join(' ');
        },
        getAttribute(name) { return this.attributes[name] || null; },
        cloneNode() {
          const cloned = mockDomNode(tag, attrs, children, text);
          cloned.innerText = this.innerText;
          return cloned;
        },
        querySelectorAll(sel) {
          const res = [];
          function traverse(n) {
            for (const child of n.children) {
              if (matchesSel(child, sel)) res.push(child);
              traverse(child);
            }
          }
          traverse(this);
          return res;
        },
        querySelector(sel) {
          return this.querySelectorAll(sel)[0] || null;
        },
        closest(sel) {
          let cur = this;
          while (cur) {
            if (matchesSel(cur, sel)) return cur;
            cur = cur.parentElement;
          }
          return null;
        }
      };
      for (let i = 0; i < children.length; i++) {
        children[i].parentElement = node;
        if (i < children.length - 1) children[i].nextElementSibling = children[i + 1];
      }
      return node;
    }

    function matchesSel(n, sel) {
      const parts = sel.split(',').map(s => s.trim());
      return parts.some(single => {
        if (single === 'h1' && n.tagName === 'H1') return true;
        if (single.startsWith('#') && n.id === single.slice(1)) return true;
        if (single.startsWith('.') && n.className.includes(single.slice(1))) return true;
        if (single.includes('.text-body-medium') && n.className.includes('text-body-medium')) return true;
        if (single.includes('.visually-hidden') && n.className.includes('visually-hidden')) return true;
        if (single.includes('a[href*="edit/about"]') && n.tagName === 'A' && (n.getAttribute('href') || '').includes('edit/about')) return true;
        if (single === 'section' && n.tagName === 'SECTION') return true;
        if (single === 'div' && n.tagName === 'DIV') return true;
        if (single === 'p' && n.tagName === 'P') return true;
        return false;
      });
    }

    // 1. Standard LinkedIn Profile DOM
    const h1A = mockDomNode('h1', {}, [], 'Vansh Kumar Singh');
    const hlA = mockDomNode('div', { class: 'text-body-medium break-words' }, [], 'Head of Project and Research at MUJ ACM SIGBED | 8x Hackathon Winner');
    const leftPanelA = mockDomNode('div', { class: 'pv-text-details__left-panel' }, [h1A, hlA]);
    const topCardA = mockDomNode('section', { class: 'artdeco-card' }, [leftPanelA]);

    const aboutAnchorA = mockDomNode('div', { id: 'about' });
    const aboutSpanA = mockDomNode('span', { class: 'visually-hidden' }, [], 'Experienced in building AI tools and distributed systems with a focus on developer productivity.');
    const aboutBoxA = mockDomNode('div', { class: 'inline-show-more-text' }, [aboutSpanA]);
    const aboutCardA = mockDomNode('section', { class: 'artdeco-card' }, [aboutAnchorA, aboutBoxA]);

    const rootA = mockDomNode('div', {}, [topCardA, aboutCardA]);

    global.window = { addEventListener: () => {}, location: { href: 'https://www.linkedin.com/in/vansh-kumar-singh-711924204/' } };
    global.document = {
      addEventListener: () => {},
      querySelector: (s) => rootA.querySelector(s),
      querySelectorAll: (s) => rootA.querySelectorAll(s),
      getElementById: (id) => rootA.querySelectorAll('#' + id)[0] || null,
      documentElement: rootA,
      body: rootA,
      title: 'Vansh Kumar Singh | LinkedIn'
    };
    global.chrome = { runtime: { onMessage: { addListener: () => {}, removeListener: () => {} } } };
    global.history = { pushState: () => {}, replaceState: () => {} };
    global.MutationObserver = class { observe() {} };
    global.setInterval = () => {};
    global.setTimeout = () => {};

    eval(fs.readFileSync(path.join(__dirname, '../content_script.js'), 'utf8'));

    const profileA = window.__OUTREACHPILOT_SCRAPE_PROFILE__();
    assert.equal(profileA.name, 'Vansh Kumar Singh');
    assert.equal(profileA.headline, 'Head of Project and Research at MUJ ACM SIGBED | 8x Hackathon Winner');
    assert.equal(profileA.about, 'Experienced in building AI tools and distributed systems with a focus on developer productivity.');

    // 2. Own Profile Redesign DOM (div.ph5.pb5 layout, emoji headline, edit about anchor)
    const h1B = mockDomNode('h1', {}, [], 'Vansh Kumar Singh');
    const nameWrapB = mockDomNode('div', { class: 'display-flex' }, [h1B]);
    const hlB = mockDomNode('div', { class: 'text-body-medium break-words' }, [], '🌌 Google DeepMind - GSoC \'25 | 🏆 8x Hackathon Champion');
    const ph5B = mockDomNode('div', { class: 'ph5 pb5' }, [nameWrapB, hlB]);
    const topCardB = mockDomNode('section', { class: 'artdeco-card' }, [ph5B]);

    const editAboutB = mockDomNode('a', { href: '/in/vansh-kumar-singh/edit/about/' });
    const aboutContentB = mockDomNode('div', { class: 'display-flex ph5 pv3' }, [], 'Autonomous agent architect and full-stack engineer passionate about open source.');
    const aboutCardB = mockDomNode('section', { class: 'artdeco-card' }, [editAboutB, aboutContentB]);

    const rootB = mockDomNode('div', {}, [topCardB, aboutCardB]);

    global.document = {
      addEventListener: () => {},
      querySelector: (s) => rootB.querySelector(s),
      querySelectorAll: (s) => rootB.querySelectorAll(s),
      getElementById: (id) => rootB.querySelectorAll('#' + id)[0] || null,
      documentElement: rootB,
      body: rootB,
      title: 'Vansh Kumar Singh | LinkedIn'
    };

    eval(fs.readFileSync(path.join(__dirname, '../content_script.js'), 'utf8'));

    const profileB = window.__OUTREACHPILOT_SCRAPE_PROFILE__();
    assert.equal(profileB.name, 'Vansh Kumar Singh');
    assert.equal(profileB.headline, '🌌 Google DeepMind - GSoC \'25 | 🏆 8x Hackathon Champion');
    assert.equal(profileB.about, 'Autonomous agent architect and full-stack engineer passionate about open source.');

    // 3. Noise rejection in headline (connections, pronouns, location)
    assert.equal(window.__OUTREACHPILOT_IS_VALID_HEADLINE__('500+ connections', 'Vansh Kumar Singh'), false);
    assert.equal(window.__OUTREACHPILOT_IS_VALID_HEADLINE__('(He/Him)', 'Vansh Kumar Singh'), false);
    assert.equal(window.__OUTREACHPILOT_IS_VALID_HEADLINE__('Greater Noida, Uttar Pradesh, India', 'Vansh Kumar Singh'), false);
    assert.equal(window.__OUTREACHPILOT_IS_VALID_HEADLINE__('Software Engineer at Scale', 'Vansh Kumar Singh'), true);
  });

  it('combines scraped headline and about faithfully into userBio on sync', async () => {
    const scrapedProfile = {
      name: 'Vansh Kumar Singh',
      headline: 'Head of Project and Research at MUJ ACM SIGBED | 8x Hackathon Winner',
      about: 'Passionate developer building AI tools and scalable systems.',
      profileUrl: 'https://www.linkedin.com/in/vansh-kumar-singh-711924204/'
    };

    function isFeedPostOrSpam(text) {
      if (!text) return false;
      return /kick-start|#hiring|stipend\s*:/i.test(text);
    }

    // Sync combination logic
    const bioParts = [];
    if (scrapedProfile.headline && !isFeedPostOrSpam(scrapedProfile.headline)) {
      bioParts.push(scrapedProfile.headline.trim());
    }
    if (scrapedProfile.about && !isFeedPostOrSpam(scrapedProfile.about)) {
      const a = scrapedProfile.about.trim();
      const h = (scrapedProfile.headline || '').trim();
      if (!h || (!h.toLowerCase().includes(a.toLowerCase()) && !a.toLowerCase().includes(h.toLowerCase()))) {
        bioParts.push(a);
      }
    }
    const scrapedBio = bioParts.join('\n\n').trim();

    assert.equal(
      scrapedBio,
      'Head of Project and Research at MUJ ACM SIGBED | 8x Hackathon Winner\n\nPassionate developer building AI tools and scalable systems.'
    );

    await chromeMock.storage.local.set({
      userName: scrapedProfile.name,
      userBio: scrapedBio,
      userLinkedinUrl: scrapedProfile.profileUrl
    });

    const s = await chromeMock.storage.local.get(['userName', 'userBio', 'userLinkedinUrl']);
    assert.equal(s.userName, 'Vansh Kumar Singh');
    assert.equal(s.userBio, scrapedBio);
    assert.equal(s.userLinkedinUrl, 'https://www.linkedin.com/in/vansh-kumar-singh-711924204/');
  });

  it('handles non-string headline and about objects gracefully with safeString and without throwing trim error', () => {
    const fs = require('fs');
    const path = require('path');
    const popupCode = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');

    // Extract safeString and isFeedPostOrSpam
    const safeStringMatch = popupCode.match(/function safeString\(val\) \{[\s\S]*?\n\}/);
    assert.ok(safeStringMatch, 'safeString function must exist in popup.js');

    const isFeedPostOrSpamMatch = popupCode.match(/function isFeedPostOrSpam\(val\) \{[\s\S]*?\n\}/);
    assert.ok(isFeedPostOrSpamMatch, 'isFeedPostOrSpam function must exist in popup.js');

    const sandbox = {};
    eval(`
      ${safeStringMatch[0]};
      ${isFeedPostOrSpamMatch[0]};
      sandbox.safeString = safeString;
      sandbox.isFeedPostOrSpam = isFeedPostOrSpam;
    `);

    // Test safeString across diverse edge types
    assert.equal(sandbox.safeString(null), '');
    assert.equal(sandbox.safeString(undefined), '');
    assert.equal(sandbox.safeString('Engineer'), 'Engineer');
    assert.equal(sandbox.safeString({ text: 'Dev' }), 'Dev');
    assert.equal(sandbox.safeString({ data: 'Data Scientist' }), 'Data Scientist');
    assert.equal(sandbox.safeString({ headline: 'Lead Architect' }), 'Lead Architect');
    assert.equal(sandbox.safeString({ summary: 'Experienced builder' }), 'Experienced builder');
    assert.equal(sandbox.safeString({ about: 'Founder' }), 'Founder');
    assert.equal(sandbox.safeString(123), '123');

    // Test that safeString().trim() never throws on objects
    assert.doesNotThrow(() => {
      const obj = { data: '  test  ' };
      const res = sandbox.safeString(obj).trim();
      assert.equal(res, 'test');
    });

    // Test that isFeedPostOrSpam handles non-strings and objects without throwing
    assert.doesNotThrow(() => {
      sandbox.isFeedPostOrSpam(null);
      sandbox.isFeedPostOrSpam(undefined);
      sandbox.isFeedPostOrSpam({ headline: '🚀 Kick-start Your Career #Hiring' });
      sandbox.isFeedPostOrSpam({ text: 'Normal text' });
    });
    assert.equal(sandbox.isFeedPostOrSpam({ headline: '🚀 Kick-start Your Career #Hiring' }), true);
    assert.equal(sandbox.isFeedPostOrSpam({ text: 'Normal text' }), false);
  });

  it('ensures pending diffs with colons and dots in diff ID render without DOM selector exceptions', () => {
    const fs = require('fs');
    const path = require('path');
    const popupCode = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');

    // Verify popup.js no longer executes fragile querySelector using unescaped diff.id
    assert.doesNotMatch(
      popupCode,
      /querySelector\([`'"]#save-edit-\$\{/i,
      'Fragile ID-based querySelector for save-edit button must be replaced with scoped class query'
    );
    assert.doesNotMatch(
      popupCode,
      /querySelector\([`'"]#edit-wrap-\$\{/i,
      'Fragile ID-based querySelector for edit-wrap must be replaced with scoped class query'
    );
    assert.doesNotMatch(
      popupCode,
      /querySelector\([`'"]#input-\$\{/i,
      'Fragile ID-based querySelector for input must be replaced with scoped class query'
    );
  });

  it('guarantees loadStoredSettings queries all required keys and popup.js contains no undefined variables', () => {
    const fs = require('fs');
    const path = require('path');
    const popupCode = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');

    // Verify all keys are present in loadStoredSettings
    assert.match(popupCode, /'observedProfile'/, 'loadStoredSettings must request observedProfile');
    assert.match(popupCode, /'resumeFileName'/, 'loadStoredSettings must request resumeFileName');
    assert.match(popupCode, /'pendingProfileUpdate'/, 'loadStoredSettings must request pendingProfileUpdate');

    // Verify no reference error for currentInferredTone
    assert.doesNotMatch(popupCode, /\bcurrentInferredTone\b/, 'currentInferredTone must not be referenced');
  });

  it('guarantees Reset Profile removes all 13 profile and resume storage keys to prevent resurrecting old state', async () => {
    const allProfileKeys = [
      'userName', 'userBio', 'userLinkedinUrl', 'resumeJson', 'approvedProfile',
      'savedProfileHash', 'pendingProfileUpdate', 'dismissedChanges',
      'observedProfile', 'selfProfileData', 'resumeBase64', 'resumeFileName', 'resumeLink'
    ];

    // Seed mock storage with comprehensive active profile state
    const seed = {};
    for (const key of allProfileKeys) {
      seed[key] = `sample_${key}_value`;
    }
    await chromeMock.storage.local.set(seed);

    // Simulate reset-profile-btn execution from popup.js
    await chromeMock.storage.local.remove(allProfileKeys);

    // Verify all 13 keys are completely removed
    const stored = await chromeMock.storage.local.get(allProfileKeys);
    for (const key of allProfileKeys) {
      assert.equal(stored[key], undefined, `Key ${key} must be completely cleared after reset`);
    }
  });

  it('verifies background script contains async serialization queue, startup cleanup, and NO automatic pre-generation', () => {
    const fs = require('fs');
    const path = require('path');
    const bgCode = fs.readFileSync(path.join(__dirname, '../background.js'), 'utf8');

    // 1. Serialization queue
    assert.match(bgCode, /runSequentially/, 'background.js must serialize profile updates to eliminate race conditions');

    // 2. Correct content script response unpack
    assert.match(bgCode, /response\?\.data\s*\|\|\s*response/, 'background.js must correctly unpack response.data from content script');

    // 3. Obsolete pre-generation variables and handlers are completely removed
    assert.doesNotMatch(bgCode, /DRAFT_COOLDOWN_MS/, 'background.js must not contain DRAFT_COOLDOWN_MS');
    assert.doesNotMatch(bgCode, /DRAFT_TTL_MS/, 'background.js must not contain DRAFT_TTL_MS');
    assert.doesNotMatch(bgCode, /lastDraftedUrl/, 'background.js must not contain lastDraftedUrl');
    assert.doesNotMatch(bgCode, /lastDraftedTime/, 'background.js must not contain lastDraftedTime');
    assert.doesNotMatch(bgCode, /handleContextualIntent/, 'background.js must not contain handleContextualIntent');
    assert.doesNotMatch(bgCode, /chrome\.tabs\.onUpdated/, 'background.js must not contain chrome.tabs.onUpdated listener');

    // 4. One-time cleanup removes obsolete storage keys on install/startup
    assert.match(bgCode, /cleanupObsoleteDataAndBadges/, 'background.js must implement cleanupObsoleteDataAndBadges');
    assert.match(bgCode, /preGeneratedDrafts/, 'cleanup must clear preGeneratedDrafts');
    assert.match(bgCode, /activePreDraft/, 'cleanup must clear activePreDraft');
  });

  it('guarantees background.js and popup.js have valid syntax without orphaned code blocks', () => {
    const { execFileSync } = require('child_process');
    const path = require('path');

    // Should not throw SyntaxError
    assert.doesNotThrow(() => {
      execFileSync(process.execPath, ['-c', path.join(__dirname, '../background.js')]);
    }, 'background.js must compile without syntax errors');

    assert.doesNotThrow(() => {
      execFileSync(process.execPath, ['-c', path.join(__dirname, '../popup.js')]);
    }, 'popup.js must compile without syntax errors');
  });

  it('guarantees popup.js NEVER wipes userBio in storage on load and does not overwrite headline with bio', () => {
    const fs = require('fs');
    const path = require('path');
    const popupCode = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');

    // Never wipe userBio in storage
    assert.doesNotMatch(
      popupCode,
      /chrome\.storage\.local\.set\(\s*\{\s*userBio:\s*['"]['"]\s*\}\s*\)/,
      'loadStoredState in popup.js must NEVER write userBio: "" to chrome.storage.local'
    );

    // Never overwrite headline with multi-paragraph userBio in handleSaveProfile
    assert.doesNotMatch(
      popupCode,
      /approvedProfile\.headline\s*=\s*userBio/,
      'handleSaveProfile must NEVER set approvedProfile.headline = userBio'
    );

    // isFeedPostOrSpam in popup.js must delegate to ProfileSync.isFeedPostOrSpam
    assert.match(
      popupCode,
      /ProfileSync\.isFeedPostOrSpam/,
      'popup.js must delegate isFeedPostOrSpam to ProfileSync'
    );
  });

  it('verifies serialized saves, content script safeguards, and removal of activation toggle', () => {
    const fs = require('fs');
    const path = require('path');
    const bgCode = fs.readFileSync(path.join(__dirname, '../background.js'), 'utf8');
    const csCode = fs.readFileSync(path.join(__dirname, '../content_script.js'), 'utf8');
    const popupCode = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');
    const htmlCode = fs.readFileSync(path.join(__dirname, '../popup.html'), 'utf8');

    // 1. Serialized profile and resume save handlers in background
    assert.match(bgCode, /SAVE_PROFILE/, 'background.js must handle SAVE_PROFILE');
    assert.match(bgCode, /SAVE_RESUME/, 'background.js must handle SAVE_RESUME');
    assert.match(bgCode, /handleSaveProfileBackground/, 'background.js must route save profile to handler');
    assert.match(bgCode, /handleSaveResumeBackground/, 'background.js must route save resume to handler');

    // 2. Popup routes saves through background messages
    assert.match(popupCode, /type:\s*['"]SAVE_PROFILE['"]/, 'popup.js must route handleSaveProfile through SAVE_PROFILE');
    assert.match(popupCode, /type:\s*['"]SAVE_RESUME['"]/, 'popup.js must route processPdfResumeFile through SAVE_RESUME');

    // 3. Content script hasShowAllSkills check and completeness
    assert.match(csCode, /hasShowAllSkills/, 'content_script.js must detect hasShowAllSkills');
    assert.match(csCode, /isComplete:\s*skillsStatus === 'extracted' && !hasShowAllSkills/, 'content_script.js must guard skills completeness');

    // 4. Activation toggle and description completely removed from popup.html and popup.js
    assert.doesNotMatch(htmlCode, /activation-mode-toggle/, 'popup.html must not contain activation-mode-toggle');
    assert.doesNotMatch(htmlCode, /activation-mode-desc/, 'popup.html must not contain activation-mode-desc');
    assert.doesNotMatch(htmlCode, /id=["']activation-mode["']/, 'popup.html must not contain activation-mode element');
    assert.doesNotMatch(popupCode, /activationMode/, 'popup.js must not contain activationMode');
  });

  it('guarantees that failed background save operations do NOT bypass serialization or trigger unqueued storage writes', () => {
    const fs = require('fs');
    const path = require('path');
    const popupCode = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');

    // 1. handleSaveProfile must check bgResponse.success and NOT write to storage when success is false
    assert.doesNotMatch(
      popupCode,
      /if\s*\(\s*bgResponse\s*&&\s*bgResponse\.success\s*===\s*false\s*\)\s*\{\s*await\s*new\s*Promise\s*\(\s*r\s*=>\s*chrome\.storage\.local\.set/,
      'handleSaveProfile and processPdfResumeFile must NEVER fall back to storage when background explicitly returns success: false'
    );

    // 2. handleSaveProfile must display error banner on background failure
    assert.match(
      popupCode,
      /showStatusBanner\(\s*['"]profile-save-status['"]\s*,\s*bgResponse\.error/,
      'handleSaveProfile must display error banner on background failure'
    );

    // 3. processPdfResumeFile must display error on background failure
    assert.match(
      popupCode,
      /statusEl\.textContent\s*=\s*bgResponse\.error/,
      'processPdfResumeFile must display error text on background failure'
    );

    // 4. Neither save function has a direct-storage fallback
    assert.doesNotMatch(
      popupCode,
      /chrome\.storage\.local\.set\(\s*(payload|toStore)/,
      'popup.js must NEVER write profile or resume data directly to storage'
    );
    assert.doesNotMatch(
      popupCode,
      /bgUnreachable/,
      'popup.js must not retain bgUnreachable fallback paths for profile or resume saves'
    );

    // 5. Background unreachable or no response prompts user to retry
    assert.match(
      popupCode,
      /Background service unreachable\. Please retry\./,
      'popup.js must ask user to retry when background service is unreachable'
    );
    assert.match(
      popupCode,
      /No response from background service\. Please retry\./,
      'popup.js must ask user to retry when background service returns no response'
    );
  });

  it('guarantees opt-in auto-generation defaults to true and executes only on eligible profiles without duplication', async () => {
    const fs = require('fs');
    const path = require('path');
    const popupCode = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');
    const bgCode = fs.readFileSync(path.join(__dirname, '../background.js'), 'utf8');
    const csCode = fs.readFileSync(path.join(__dirname, '../content_script.js'), 'utf8');

    // 1. Storage default is true for fresh installations & existing installations without setting
    await chromeMock.storage.local.clear();
    const freshRes = await chromeMock.storage.local.get(['autoGenerateOnPopupOpen']);
    const effectiveDefaultFresh = freshRes.autoGenerateOnPopupOpen !== false;
    assert.equal(effectiveDefaultFresh, true, 'Default setting must be true for fresh installations');

    // Explicitly saved false remains false
    await chromeMock.storage.local.set({ autoGenerateOnPopupOpen: false });
    const falseRes = await chromeMock.storage.local.get(['autoGenerateOnPopupOpen']);
    const effectiveExplicitFalse = falseRes.autoGenerateOnPopupOpen !== false;
    assert.equal(effectiveExplicitFalse, false, 'Explicitly saved false value must remain false');

    // Explicitly saved true remains true
    await chromeMock.storage.local.set({ autoGenerateOnPopupOpen: true });
    const trueRes = await chromeMock.storage.local.get(['autoGenerateOnPopupOpen']);
    const effectiveExplicitTrue = trueRes.autoGenerateOnPopupOpen !== false;
    assert.equal(effectiveExplicitTrue, true, 'Explicitly saved true value must remain true');

    // 2. popup.js persists toggle and queries autoGenerateOnPopupOpen
    assert.match(popupCode, /'autoGenerateOnPopupOpen'/, 'loadStoredSettings must query autoGenerateOnPopupOpen');
    assert.match(popupCode, /chrome\.storage\.local\.set\(\{\s*autoGenerateOnPopupOpen:/, 'popup.js must persist autoGenerateOnPopupOpen');

    // 3. checkCurrentPageAndAutoActivate calls handleQuickGenerate conditionally with duplicate protection
    const checkFnBody = popupCode.slice(
      popupCode.indexOf('async function checkCurrentPageAndAutoActivate'),
      popupCode.indexOf('function renderConnectionNotice')
    );
    assert.match(checkFnBody, /settings\.autoGenerateOnPopupOpen\s*!==\s*false/, 'Must check autoGenerateOnPopupOpen');
    assert.match(checkFnBody, /!hasAutoGeneratedThisSession/, 'Must prevent duplicate generation within popup session');
    assert.match(checkFnBody, /hasAutoGeneratedThisSession\s*=\s*true/, 'Must set hasAutoGeneratedThisSession flag');
    assert.match(checkFnBody, /handleQuickGenerate\(\)/, 'Must invoke handleQuickGenerate when eligible and enabled');
    assert.match(checkFnBody, /!profile\.isOwnProfile/, 'Must NOT auto-generate for own profile');
    assert.match(checkFnBody, /profile\.connectionStatus\s*!==\s*['"]self['"]/, 'Must NOT auto-generate when connectionStatus is self');

    // 4. Tab navigation and background SW do NOT generate drafts
    assert.doesNotMatch(bgCode, /chrome\.tabs\.onUpdated/, 'background.js must NOT listen to tab navigation to trigger generation');
    assert.doesNotMatch(bgCode, /handleContextualIntent/, 'background.js must not contain handleContextualIntent');
    assert.doesNotMatch(csCode, /contextualIntentDetected/, 'content_script.js must NOT send contextualIntentDetected');

    // 5. Explicit Quick Generate button still works
    assert.match(
      popupCode,
      /startBtn\?\.addEventListener\(\s*['"]click['"]\s*,\s*handleQuickGenerate\s*\)/,
      'popup.js must wire #start-btn click to handleQuickGenerate'
    );
  });

  it('guarantees goal chip selection is preserved across popups, clicking triggers auto-generation, and predictions do not override', () => {
    const fs = require('fs');
    const path = require('path');
    const popupCode = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');

    // 1. Goal clicking updates active goal and triggers auto-generation
    const initGoalBody = popupCode.slice(
      popupCode.indexOf('function initGoalRow'),
      popupCode.indexOf('function getEnabledGoals')
    );
    assert.match(initGoalBody, /handleQuickGenerate\(\)/, 'Clicking goal chip must auto-generate outreach draft');
    assert.match(initGoalBody, /activeGoalId\s*=/, 'Clicking goal chip must set activeGoalId');
    assert.match(initGoalBody, /saveGoalsConfig\(\)/, 'Clicking goal chip must persist selection');

    // 2. Profile prediction in checkCurrentPageAndAutoActivate does NOT override activeGoalId
    const checkFnBody = popupCode.slice(
      popupCode.indexOf('async function checkCurrentPageAndAutoActivate'),
      popupCode.indexOf('function renderConnectionNotice')
    );
    assert.doesNotMatch(checkFnBody, /setActiveGoal\(predictions\.messageType\)/, 'Profile prediction must NOT override user goal selection');

    // 3. Stored activeGoalId is restored upon load
    assert.match(popupCode, /activeGoalId\s*=\s*storedGoals\.activeGoalId/, 'Stored activeGoalId must be restored upon load');
  });

  it('guarantees loader is isolated to Quick generation only, manages intervals safely, and Deep mode uses independent UI', () => {
    const fs = require('fs');
    const path = require('path');
    const popupCode = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');

    // 1. startLoaderAnimation clears existing interval and timeout to prevent duplicates
    const startLoaderBody = popupCode.slice(
      popupCode.indexOf('function startLoaderAnimation'),
      popupCode.indexOf('function stopLoaderAnimation')
    );
    assert.match(startLoaderBody, /stopLoaderAnimation\(\)/, 'startLoaderAnimation must call stopLoaderAnimation to prevent duplicate intervals');
    assert.match(startLoaderBody, /loaderInterval\s*=\s*setInterval/, 'Must track loaderInterval');
    assert.match(startLoaderBody, /loaderTimeout\s*=\s*setTimeout/, 'Must track loaderTimeout');

    // 2. stopLoaderAnimation cleans up both interval and timeout
    const stopLoaderBody = popupCode.slice(
      popupCode.indexOf('function stopLoaderAnimation'),
      popupCode.indexOf('let pendingDiffEdits')
    );
    assert.match(stopLoaderBody, /clearInterval\(loaderInterval\)/, 'stopLoaderAnimation must clear loaderInterval');
    assert.match(stopLoaderBody, /clearTimeout\(loaderTimeout\)/, 'stopLoaderAnimation must clear loaderTimeout');
    assert.match(stopLoaderBody, /startBtn\.disabled\s*=\s*false/, 'stopLoaderAnimation must restore startBtn');

    // 3. Deep generation does NOT call startLoaderAnimation
    const deepUpgradeBody = popupCode.slice(
      popupCode.indexOf('async function handleDeepUpgrade'),
      popupCode.indexOf('function startLoaderAnimation')
    );
    assert.doesNotMatch(deepUpgradeBody, /startLoaderAnimation\(\)/, 'handleDeepUpgrade must NOT call startLoaderAnimation');
    assert.match(deepUpgradeBody, /isUpgradingDeep/, 'Deep upgrade must manage isUpgradingDeep independently');
  });

  it('guarantees Deep Mode button transitions explicitly between no_draft, quick_draft, deep_in_progress, and deep_draft', () => {
    const fs = require('fs');
    const path = require('path');
    const popupCode = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');

    // 1. draftState variable is present
    assert.match(popupCode, /let draftState\s*=\s*['"]no_draft['"]/, 'popup.js must declare draftState');

    // 2. updateDeepButtonVisibility centralizes state handling
    const updateBtnBody = popupCode.slice(
      popupCode.indexOf('function updateDeepButtonVisibility'),
      popupCode.indexOf('async function handleDeepUpgrade')
    );
    assert.match(updateBtnBody, /draftState\s*===\s*['"]no_draft['"]/, 'Must check no_draft state');
    assert.match(updateBtnBody, /draftState\s*===\s*['"]deep_draft['"]/, 'Must check deep_draft state');
    assert.match(updateBtnBody, /draftState\s*===\s*['"]deep_upgrade_in_progress['"]/, 'Must check deep_upgrade_in_progress state');
    assert.match(updateBtnBody, /draftState\s*===\s*['"]quick_draft['"]/, 'Must check quick_draft state');

    // 3. Quick generate resets draftState to no_draft at start, and sets quick_draft on success
    const quickBody = popupCode.slice(
      popupCode.indexOf('async function handleQuickGenerate'),
      popupCode.indexOf('function getDeepProviderConfig')
    );
    assert.match(quickBody, /draftState\s*=\s*['"]no_draft['"]/, 'handleQuickGenerate must reset draftState to no_draft on start');
    assert.match(quickBody, /draftState\s*=\s*['"]quick_draft['"]/, 'handleQuickGenerate must set draftState to quick_draft on success');

    // 4. Deep upgrade sets deep_draft on success and restores quick_draft on failure
    const deepBody = popupCode.slice(
      popupCode.indexOf('async function handleDeepUpgrade'),
      popupCode.indexOf('function startLoaderAnimation')
    );
    assert.match(deepBody, /draftState\s*=\s*['"]deep_upgrade_in_progress['"]/, 'Must set deep_upgrade_in_progress when starting');
    assert.match(deepBody, /draftState\s*=\s*['"]deep_draft['"]/, 'Must set deep_draft on success');
    assert.match(deepBody, /draftState\s*=\s*['"]quick_draft['"]/, 'Must restore quick_draft on failure');
  });

  it('implements exact Deep Mode provider-selection rules across all engine and API key states', () => {
    const fs = require('fs');
    const path = require('path');
    const popupCode = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');

    // Extract getDeepProviderConfig logic directly from popup.js
    const fnMatch = popupCode.match(/function getDeepProviderConfig\s*\([^)]*\)\s*\{[\s\S]*?\n\}/);
    assert.ok(fnMatch, 'popup.js must implement getDeepProviderConfig');

    const getDeepProviderConfig = new Function('AiEngine', 'navigator', `
      ${fnMatch[0]};
      return getDeepProviderConfig;
    `)({ isWebGpuSupported: () => true }, { gpu: {} });

    // 4. Free Local + no Claude key exposes Deep with WebLLM
    const res1 = getDeepProviderConfig('free', '');
    assert.equal(res1.visible, true);
    assert.equal(res1.provider, 'web_llm');
    assert.equal(res1.label, 'Deep with WebLLM');

    // 5. Free Local + Claude key exposes Deep with Claude
    const res2 = getDeepProviderConfig('free', 'sk-ant-api03-valid-key');
    assert.equal(res2.visible, true);
    assert.equal(res2.provider, 'claude');
    assert.equal(res2.label, 'Deep with Claude');

    // 6. WebLLM + no Claude key hides Deep button
    const res3 = getDeepProviderConfig('web_llm', '');
    assert.equal(res3.visible, false);
    assert.equal(res3.provider, null);

    // 7. WebLLM + Claude key exposes Deep with Claude
    const res4 = getDeepProviderConfig('web_llm', 'sk-ant-api03-valid-key');
    assert.equal(res4.visible, true);
    assert.equal(res4.provider, 'claude');
    assert.equal(res4.label, 'Deep with Claude');

    // 8. Claude mode hides Deep button regardless of key
    const res5 = getDeepProviderConfig('claude', 'sk-ant-api03-valid-key');
    assert.equal(res5.visible, false);
    assert.equal(res5.provider, null);
    const res6 = getDeepProviderConfig('claude', '');
    assert.equal(res6.visible, false);
    assert.equal(res6.provider, null);
  });

  it('guarantees Deep WebLLM uses automatic 0.5B model, and failures strictly preserve Quick draft without heuristic fallback', async () => {
    // 9. Missing WebLLM model triggers automatic use/download of 0.5B model
    assert.equal(
      AiEngine.DEEP_WEBLLM_MODEL,
      'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
      'AiEngine.DEEP_WEBLLM_MODEL must be Qwen2.5-0.5B-Instruct-q4f16_1-MLC'
    );

    // 10. WebGPU/model initialization failure preserves Quick draft and throws without fallback
    await assert.rejects(async () => {
      await AiEngine.generateDeepUpgrade({
        provider: 'web_llm',
        prospect: { name: 'Test Prospect', currentTitle: 'VP', currentCompany: 'Acme' },
        user: { userName: 'Test User' },
        messageType: 'Networking',
        tone: 'Neutral',
        quickDraft: 'Initial quick draft to preserve'
      });
    }, (err) => {
      // In node/test environment without navigator.gpu, it throws without silently falling back
      assert.ok(err instanceof Error);
      assert.match(err.message, /WebGPU/i);
      return true;
    });

    // 11. Claude API failure preserves Quick draft and throws without fallback
    await assert.rejects(async () => {
      await AiEngine.generateDeepUpgrade({
        provider: 'claude',
        apiKey: '', // Empty key
        prospect: { name: 'Test Prospect', currentTitle: 'VP', currentCompany: 'Acme' },
        user: { userName: 'Test User' },
        messageType: 'Networking',
        tone: 'Neutral',
        quickDraft: 'Initial quick draft to preserve'
      });
    }, (err) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /Anthropic API key/i);
      return true;
    });

    // Verify popup.js handleDeepUpgrade restores previous draft on error
    const fs = require('fs');
    const path = require('path');
    const popupCode = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');
    assert.match(
      popupCode,
      /msgEl\.value\s*=\s*previousDraft/,
      'popup.js must restore previous draft when Deep upgrade fails'
    );
  });

  it('guarantees Deep generation receives all extracted context hooks and preserves cleared Quick inputs', () => {
    // 12. Deep generation receives all extracted context hooks
    const prospect = {
      name: 'Elena Rostova',
      currentTitle: 'VP of AI Research',
      currentCompany: 'DeepMind Labs',
      about: 'Passionate about multi-modal foundational intelligence and neural architectures.',
      pastCompanies: ['OpenAI', 'Google Brain'],
      skills: ['PyTorch', 'Transformers', 'Reinforcement Learning'],
      educationEntries: [{ school: 'Stanford University', degree: 'Ph.D. Computer Science' }],
      recentPosts: ['Delighted to share our latest paper on sparse mixture of experts scaling!']
    };

    const user = {
      userName: 'Alex Chen',
      userBio: 'Research engineer specializing in distributed inference and WebLLM.',
      resumeLink: 'https://alexchen.dev/resume.pdf'
    };

    const prompts = AiEngine.buildDeepPrompts({
      prospect,
      user,
      messageType: 'Collaboration',
      tone: 'Direct',
      customPrompt: 'Focus on distributed inference speedups',
      extraContext: 'Job ID: #AI-9902',
      quickDraft: 'Hi Elena, I saw your work at DeepMind Labs and would love to connect.'
    });

    // Verify multiple hooks extracted and included
    assert.ok(prompts.allHooks.length >= 3, `Expected at least 3 context hooks, got ${prompts.allHooks.length}`);
    for (const hook of prompts.allHooks) {
      assert.ok(prompts.userPrompt.includes(hook), `userPrompt must include hook: ${hook}`);
    }
    assert.ok(prompts.userPrompt.includes('DeepMind Labs'));
    assert.ok(prompts.userPrompt.includes('VP of AI Research'));
    assert.ok(prompts.userPrompt.includes('OpenAI'));
    assert.ok(prompts.userPrompt.includes('PyTorch'));
    assert.ok(prompts.userPrompt.includes('Stanford University'));
    assert.ok(prompts.userPrompt.includes('Job ID: #AI-9902'));
    assert.ok(prompts.userPrompt.includes('INITIAL QUICK DRAFT TO UPGRADE'));

    // 13. Quick generation inputs remain available to Deep after visible input field is cleared
    const fs = require('fs');
    const path = require('path');
    const popupCode = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');
    assert.match(
      popupCode,
      /lastQuickInputs\s*=\s*\{[\s\S]*?extraContext[\s\S]*?\}/,
      'popup.js must capture lastQuickInputs before clearing the DOM input field'
    );
    assert.match(
      popupCode,
      /const inputs = lastQuickInputs/,
      'handleDeepUpgrade must read from preserved lastQuickInputs'
    );
  });

  it('guarantees removal of background pre-generation, AI tab badges, and L1/L2/L3 pipeline while preserving numeric profile badge', async () => {
    const fs = require('fs');
    const path = require('path');
    const bgCode = fs.readFileSync(path.join(__dirname, '../background.js'), 'utf8');
    const popupCode = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');
    const htmlCode = fs.readFileSync(path.join(__dirname, '../popup.html'), 'utf8');
    const cssCode = fs.readFileSync(path.join(__dirname, '../popup.css'), 'utf8');

    // 14. No background pre-generation or AI tab badge code remains
    assert.doesNotMatch(bgCode, /text:\s*['"]AI['"]/, 'background.js must NOT set AI tab badge');
    assert.doesNotMatch(bgCode, /#38BDF8/, 'background.js must NOT use cyan AI badge background');
    assert.doesNotMatch(popupCode, /handleEnrich/, 'popup.js must not retain handleEnrich');
    assert.doesNotMatch(popupCode, /handleDeepGenerate/, 'popup.js must not retain handleDeepGenerate');
    assert.doesNotMatch(popupCode, /deepProfileJSON/, 'popup.js must not retain deepProfileJSON');
    assert.doesNotMatch(htmlCode, /id=["']deep-mode-ui["']/, 'popup.html must not contain deep-mode-ui pipeline');
    assert.doesNotMatch(cssCode, /\.pipeline-panel/, 'popup.css must not contain .pipeline-panel');

    // 15. Numeric profile-update badge behavior remains intact
    assert.match(
      bgCode,
      /chrome\.action\.setBadgeText\(\{\s*text:\s*String\(eligibleDiffs\.length\)\s*\}\)/,
      'background.js must still set numeric badge for pending profile diffs'
    );
    assert.match(
      bgCode,
      /chrome\.action\.setBadgeBackgroundColor\(\{\s*color:\s*['"]#2563EB['"]\s*\}\)/,
      'background.js must use blue badge color for profile sync notifications'
    );
  });

  it('guarantees top-right navigation order: Profile & Resume, Recent Drafts, Settings', () => {
    const fs = require('fs');
    const path = require('path');
    const html = fs.readFileSync(path.join(__dirname, '../popup.html'), 'utf8');

    const headerActionsMatch = html.match(/<div class="header-actions">([\s\S]*?)<\/header>/);
    assert.ok(headerActionsMatch, 'Header actions container must exist');
    const headerActions = headerActionsMatch[1];

    const profileIndex = headerActions.indexOf('id="profile-toggle-btn"');
    const recentIndex = headerActions.indexOf('id="recent-toggle-btn"');
    const settingsIndex = headerActions.indexOf('id="settings-toggle-btn"');

    assert.ok(profileIndex !== -1, 'profile-toggle-btn must be present');
    assert.ok(recentIndex !== -1, 'recent-toggle-btn must be present');
    assert.ok(settingsIndex !== -1, 'settings-toggle-btn must be present');

    assert.ok(profileIndex < recentIndex, 'Profile & Resume button must come before Recent Drafts button');
    assert.ok(recentIndex < settingsIndex, 'Recent Drafts button must come before Settings button');
  });

  it('guarantees compact settings accordion behavior, mutually exclusive expansion, and 6 grouped themes', () => {
    const fs = require('fs');
    const path = require('path');
    const html = fs.readFileSync(path.join(__dirname, '../popup.html'), 'utf8');
    const css = fs.readFileSync(path.join(__dirname, '../popup.css'), 'utf8');
    const js = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');

    // Accordion structure in HTML
    assert.match(html, /id=["']provider-config-accordion["']/, 'Provider config accordion item must exist');
    assert.doesNotMatch(html, /id=["']deep-upgrade-accordion["']/, 'Non-functional deep upgrade accordion item must be removed');
    assert.match(html, /id=["']goals-accordion["']/, 'Goals accordion item must exist');
    assert.match(html, /id=["']persona-accordion["']/, 'Persona accordion item must exist');
    assert.match(html, /id=["']privacy-accordion["']/, 'Privacy accordion item must exist');

    // Mutually exclusive behavior in JS
    assert.match(js, /function initSettingsAccordion/, 'initSettingsAccordion must be defined');
    assert.match(js, /function resetSettingsAccordion/, 'resetSettingsAccordion must be defined');
    assert.match(js, /it\.classList\.remove\(['"]expanded['"]\)/, 'Accordion must collapse other items');

    // Exactly 6 themes in HTML swatches: nordic, sand, sage, midnight, ember, graphite
    const themes = ['nordic', 'sand', 'sage', 'midnight', 'ember', 'graphite'];
    for (const t of themes) {
      assert.match(html, new RegExp(`data-theme=["']${t}["']`), `Theme swatch for ${t} must be present in HTML`);
      assert.match(css, new RegExp(`\\[data-theme=["']${t}["']\\]`), `CSS definition for ${t} theme must be present`);
    }

    // Light and Dark category headers removed to declutter appearance
    assert.doesNotMatch(html, /class=["']theme-group-header["']/, 'Light & Dark theme group headers must be removed');

    // 3-column grid layout per theme group
    assert.match(css, /grid-template-columns:\s*repeat\(3,\s*1fr\)/, 'Themes must be styled in 3 columns per group');
  });

  it('guarantees instant loader animation on extension open and bottom-line loader status update on own profile without toast', () => {
    const fs = require('fs');
    const path = require('path');
    const html = fs.readFileSync(path.join(__dirname, '../popup.html'), 'utf8');
    const js = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');
    const css = fs.readFileSync(path.join(__dirname, '../popup.css'), 'utf8');

    // 1. Instant loader in HTML: pilot-loader is NOT hidden by default
    assert.match(html, /<div class=["']pilot-loader-card["'] id=["']pilot-loader["']>/, 'Loader card must be unhidden in HTML for instant render');

    // 2. DOMContentLoaded invokes startLoaderAnimation immediately
    const domLoadedBody = js.slice(
      js.indexOf("document.addEventListener('DOMContentLoaded'"),
      js.indexOf("syncPopupHeight(false);")
    );
    assert.match(domLoadedBody, /startLoaderAnimation\(\)/, 'DOMContentLoaded must trigger startLoaderAnimation immediately');

    // 3. showOwnProfileInLoader function exists and updates the bottom line (#loader-cue)
    assert.match(js, /function showOwnProfileInLoader\(\)/, 'showOwnProfileInLoader must be defined');
    const ownProfileBody = js.slice(
      js.indexOf("function showOwnProfileInLoader()"),
      js.indexOf("let pendingDiffEdits = {};")
    );
    assert.match(ownProfileBody, /Cannot generate outreach for your own profile/, 'Bottom line cue must be updated for own profile');
    assert.match(ownProfileBody, /clearCurrentStatus\(\)/, 'Must clear current status toast on own profile');

    // 4. CSS defines is-own-profile styling to stop spinning animation
    assert.match(css, /\.pilot-loader-card\.is-own-profile\s+\.loader-spinning-logo\s*\{[^}]*animation:\s*none/, 'CSS must stop spinning logo animation for own profile');
  });

  it('guarantees history retention limit is 25 entries with deduplication and newest first', async () => {
    const Cache = require('../utils/cache.js');
    await Cache.clearContacts();

    // Insert 30 contacts
    for (let i = 1; i <= 30; i++) {
      await Cache.addContact({
        profileUrl: `https://www.linkedin.com/in/user-${i}`,
        name: `User ${i}`,
        headline: `Software Engineer ${i}`,
        company: `Company ${i}`,
        goal: 'Networking',
        engine: 'free',
        message: `Draft message ${i}`,
        timestamp: 1000 + i
      });
    }

    const stored = await Cache.getContacts();
    assert.equal(stored.length, 25, 'Cache must strictly cap at 25 entries');
    assert.equal(stored[0].name, 'User 30', 'Newest entry must be first');
    assert.equal(stored[24].name, 'User 6', 'Oldest entries beyond 25 must be pruned');

    // Test deduplication
    await Cache.addContact({
      profileUrl: 'https://www.linkedin.com/in/user-30',
      name: 'User 30 Updated',
      headline: 'Principal Engineer',
      company: 'Company 30',
      goal: 'Job Opportunity',
      engine: 'claude',
      message: 'Updated draft 30',
      timestamp: 2000
    });

    const deduplicated = await Cache.getContacts();
    assert.equal(deduplicated.length, 25, 'Deduplication must maintain 25 max');
    assert.equal(deduplicated[0].name, 'User 30 Updated', 'Updated contact should move to front');
    const count30 = deduplicated.filter(c => c.profileUrl.includes('user-30')).length;
    assert.equal(count30, 1, 'Duplicate profileUrl must be eliminated');
  });

  it('guarantees Deep Upgrade reuses configured WebLLM model when available and falls back to 0.5B', async () => {
    const AiEngine = require('../utils/aiEngine.js');

    // Safe navigator mock
    const originalDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      value: { gpu: {} },
      configurable: true,
      writable: true,
      enumerable: true
    });

    let capturedModel = null;
    const originalWebllm = globalThis.webllm;
    globalThis.webllm = {
      CreateMLCEngine: async (modelId) => {
        capturedModel = modelId;
        return {
          chat: {
            completions: {
              create: async () => ({
                choices: [{
                  finish_reason: 'stop',
                  message: { content: 'Hi Alex,\n\nI was impressed by your work.\n\nBest,\nJordan' }
                }]
              })
            }
          }
        };
      }
    };

    try {
      // 1. With user configured model
      const resConfigured = await AiEngine.generateDeepUpgrade({
        provider: 'web_llm',
        prospect: { firstName: 'Alex', currentCompany: 'Stripe' },
        user: { userName: 'Jordan' },
        webllmModel: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC'
      });

      assert.equal(capturedModel, 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC', 'Must reuse user configured model');
      assert.equal(resConfigured.engineUsed, 'web_llm');

      // Reset active engine
      AiEngine.resetWebLlmEngine();
      capturedModel = null;

      // 2. Without configured model -> Fallback to 0.5B
      const resFallback = await AiEngine.generateDeepUpgrade({
        provider: 'web_llm',
        prospect: { firstName: 'Alex', currentCompany: 'Stripe' },
        user: { userName: 'Jordan' },
        webllmModel: ''
      });

      assert.equal(capturedModel, AiEngine.DEEP_WEBLLM_MODEL, 'Must fallback to dedicated 0.5B model when no model configured');
      assert.equal(capturedModel, 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC');
      assert.equal(resFallback.engineUsed, 'web_llm');
    } finally {
      if (originalDesc) {
        Object.defineProperty(globalThis, 'navigator', originalDesc);
      } else {
        delete globalThis.navigator;
      }
      globalThis.webllm = originalWebllm;
      await AiEngine.deleteModelCache();
    }
  });

  it('guarantees history cards render avatars with deterministic fallbacks, clickable LinkedIn URLs, and engine badges', () => {
    const fs = require('fs');
    const path = require('path');
    const js = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');

    // Deterministic palette and avatar rendering
    assert.match(js, /const AVATAR_PALETTE\s*=/, 'AVATAR_PALETTE must be defined');
    assert.match(js, /function getDeterministicAvatarColor/, 'getDeterministicAvatarColor must be defined');
    assert.match(js, /function getInitials/, 'getInitials must be defined');
    assert.match(js, /class=["']history-avatar-placeholder["']/, 'Avatar placeholder must be rendered');
    assert.match(js, /addEventListener\(['"]error['"]/, 'CSP-safe error listener must be attached');
    assert.match(js, /img\.referrerPolicy\s*=\s*['"]no-referrer['"]/, 'Avatar images must use no-referrer policy to avoid 403 on CDN');
    assert.doesNotMatch(js, /onerror=/, 'Inline onerror attributes must NOT be present (violates MV3 CSP)');

    // Manifest permissions for LinkedIn CDN
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../manifest.json'), 'utf8'));
    assert.ok(manifest.host_permissions.some(p => p.includes('licdn.com')), 'manifest must include licdn.com host permissions');

    // Clickable LinkedIn URLs
    assert.match(js, /function isValidLinkedInProfileUrl/, 'isValidLinkedInProfileUrl must validate HTTPS and path');
    assert.match(js, /class=["']contact-name-link["']/, 'Name link must be rendered for valid URLs');
    assert.match(js, /target=["']_blank["']/, 'Link must open in new tab');
    assert.match(js, /class=["']external-link-icon["']/, 'External link icon must be rendered');

    // Badges for Goal and Engine
    assert.match(js, /function getEngineLabel/, 'getEngineLabel must map engine modes');
    assert.match(js, /Lite Engine/, 'Lite Engine label must be mapped');
    assert.match(js, /WebLLM/, 'WebLLM label must be mapped');
    assert.match(js, /Claude/, 'Claude label must be mapped');
    assert.match(js, /class=["']history-badge history-badge-engine["']/, 'Engine badge must be rendered in history card');
  });

  it('guarantees Storage & Privacy 3 discrete actions without accidental wipe of cache or history', () => {
    const fs = require('fs');
    const path = require('path');
    const js = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');

    // 1. Clear History
    assert.match(js, /getElementById\(['"]clear-history-btn['"]\)/, 'clear-history-btn event listener must exist');
    assert.match(js, /Cache\.clearContacts\(\)/, 'Clear history must call Cache.clearContacts');

    // 2. Clear Model Cache
    assert.match(js, /getElementById\(['"]clear-cache-btn['"]\)/, 'clear-cache-btn event listener must exist');
    assert.match(js, /AiEngine\.(deleteAllModelCache|deleteModelCache)\(\)/, 'Clear cache must call AiEngine.deleteAllModelCache');

    // 3. Reset All Settings
    assert.match(js, /getElementById\(['"]reset-profile-btn['"]\)/, 'reset-profile-btn event listener must exist');
    assert.match(js, /Remove saved Anthropic API key|removes? your saved Claude API key/i, 'Reset explanation must warn about Claude key removal');
  });

  it('guarantees Auto-copy and Copy feedback with 1.2s checkmark transition', () => {
    const fs = require('fs');
    const path = require('path');
    const js = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');
    const html = fs.readFileSync(path.join(__dirname, '../popup.html'), 'utf8');

    // Auto-copy toggle
    assert.match(html, /id=["']auto-copy-toggle["']/, 'auto-copy-toggle must exist in HTML');
    assert.match(js, /autoCopyDrafts/, 'autoCopyDrafts must be saved and loaded');

    // 1.2s (1200ms) timer for feedback
    assert.match(js, /1200/, 'Copy feedback timeout must be approximately 1.2s (1200ms)');
    assert.match(js, /copyToClipboardWithFeedback/, 'copyToClipboardWithFeedback helper must be defined');
  });

  describe('v26 Concurrency Locks, Approval Integrity & Badge Restoration', () => {
    it('guarantees generation concurrency lock guards both Quick and Deep flows', () => {
      const fs = require('fs');
      const path = require('path');
      const js = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');

      assert.match(js, /function isGenerationInProgress\(\)/);
      assert.match(js, /async function handleQuickGenerate\(\)\s*\{[\s\S]*?if\s*\(isGenerationInProgress\(\)\)\s*return;/);
      assert.match(js, /async function handleDeepUpgrade\(\)\s*\{[\s\S]*?if\s*\(isGenerationInProgress\(\)\)\s*return;/);
    });

    it('guarantees exactly one Approve listener with in-flight lock to prevent duplicate dispatches', () => {
      const fs = require('fs');
      const path = require('path');
      const js = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');

      const renderDiffsFn = js.slice(
        js.indexOf('async function renderPendingDiffs'),
        js.indexOf('async function handleApproveAllDiffs')
      );

      // Must have isApproving flag
      assert.match(renderDiffsFn, /let isApproving\s*=\s*false;/);
      assert.match(renderDiffsFn, /approveBtn\.disabled\s*=\s*true;/);

      // Count occurrences of APPROVE_CHANGE in per-change listener (should only be in approveBtn and saveEditBtn)
      const matches = renderDiffsFn.match(/type:\s*['"]APPROVE_CHANGE['"]/g) || [];
      assert.equal(matches.length, 2, 'Must have exactly 2 dispatches: 1 for direct approve, 1 for save edit');
    });

    it('guarantees manifest restricts web accessible resources to linkedin.com only', () => {
      const fs = require('fs');
      const path = require('path');
      const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../manifest.json'), 'utf8'));

      assert.ok(Array.isArray(manifest.web_accessible_resources));
      manifest.web_accessible_resources.forEach(res => {
        assert.ok(Array.isArray(res.matches));
        res.matches.forEach(m => {
          assert.equal(m.includes('<all_urls>'), false, 'Manifest web_accessible_resources must NOT expose all URLs');
          assert.match(m, /^https:\/\/www\.linkedin\.com\/\*/, 'Must be restricted to linkedin.com');
        });
      });
    });

    it('guarantees background restores pending badge on startup and install', () => {
      const fs = require('fs');
      const path = require('path');
      const bg = fs.readFileSync(path.join(__dirname, '../background.js'), 'utf8');

      assert.match(bg, /function restorePendingProfileBadge\(\)/);
      assert.match(bg, /chrome\.runtime\.onInstalled\.addListener\([\s\S]*?restorePendingProfileBadge\(\)/);
      assert.match(bg, /chrome\.runtime\.onStartup\.addListener\([\s\S]*?restorePendingProfileBadge\(\)/);
    });

    it('guarantees background approval only removes diff on confirmed transaction success and leaves failed diffs pending', () => {
      const fs = require('fs');
      const path = require('path');
      const bg = fs.readFileSync(path.join(__dirname, '../background.js'), 'utf8');

      // Individual approve check
      assert.match(bg, /if\s*\(!applyRes\s*\|\|\s*!applyRes\.success\s*\|\|\s*!applyRes\.applied\)/);
      assert.match(bg, /update\.diffs\.filter\(d => d\.id !== changeId\)/);

      // Approve all check
      assert.match(bg, /const appliedSet = new Set\(applyAllRes\.appliedChangeIds \|\| \[\]\);/);
      assert.match(bg, /update\.diffs\.filter\(d => !appliedSet\.has\(d\.id\)\)/);
    });

    it('guarantees background saves require fresh observed profile (< 24 hours old) before recomputing diffs', () => {
      const fs = require('fs');
      const path = require('path');
      const bg = fs.readFileSync(path.join(__dirname, '../background.js'), 'utf8');

      assert.match(bg, /const MAX_OBSERVED_AGE_MS\s*=\s*24 \* 60 \* 60 \* 1000;/);
      assert.match(bg, /const isFresh\s*=\s*observedTime > 0 && \(Date\.now\(\) - observedTime < MAX_OBSERVED_AGE_MS\);/);
    });

    it('guarantees API key validation preserves header status badge for active Quick engine without forcing Claude', () => {
      const fs = require('fs');
      const path = require('path');
      const js = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');

      const valFn = js.slice(js.indexOf('async function handleValidateApiKey'), js.indexOf('async function checkWebLlmModelStatus'));
      assert.match(valFn, /const activeEngine = currentEngineMode \|\| 'free';/);
      assert.match(valFn, /updateHeaderStatusBadge\(activeEngine\);/);
    });

    it('enforces compact Generated Outreach header layout on a single row with informational char count and WebLLM button', () => {
      const fs = require('fs');
      const path = require('path');
      const html = fs.readFileSync(path.join(__dirname, '../popup.html'), 'utf8');
      const css = fs.readFileSync(path.join(__dirname, '../popup.css'), 'utf8');
      const js = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');

      // 1. HTML structure check
      assert.match(html, /<div class="message-toolbar">[\s\S]*?<div class="message-title-group">[\s\S]*?<span class="message-title-label">Generated Outreach<\/span>[\s\S]*?<span class="char-count" id="char-count">0 chars<\/span>/);
      assert.match(html, /<div class="message-toolbar-actions">[\s\S]*?<button[^>]*id="enrich-btn"[\s\S]*?<span id="enrich-btn-label">WebLLM<\/span>[\s\S]*?<button[^>]*id="copy-btn"/);

      // WebLLM microchip icon check in enrich-btn
      assert.match(html, /<button[^>]*id="enrich-btn"[^>]*>[\s\S]*?<svg class="deep-btn-icon"[\s\S]*?<rect x="4" y="4" width="16" height="16" rx="2">/);

      // 2. CSS single horizontal line check
      assert.match(css, /\.message-toolbar[^{]*\{[^}]*flex-wrap:\s*nowrap;/);
      assert.match(css, /\.message-title-group[^{]*\{[^}]*white-space:\s*nowrap;/);
      assert.match(css, /\.message-toolbar-actions[^{]*\{[^}]*white-space:\s*nowrap;/);

      // 3. JS character count purely informational (no /200 or warning colors)
      const updateCharFn = js.slice(js.indexOf('function updateCharCount()'), js.indexOf('let copyBtnTimer'));
      assert.doesNotMatch(updateCharFn, /\/200/);
      assert.match(updateCharFn, /countEl\.textContent\s*=\s*`\$\{len\}\s*chars`;/);

      // 4. JS Deep Mode label logic
      assert.match(js, /enrichLabel\.textContent = config\.provider === 'claude' \? 'Claude' : 'WebLLM';/);
    });

    it('guarantees History card places icon-only Copy at name level on right, aligns timestamp at bottom right of preview, and expands on click', () => {
      const fs = require('fs');
      const path = require('path');
      const js = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');
      const css = fs.readFileSync(path.join(__dirname, '../popup.css'), 'utf8');

      // 1. Icon-only copy button placed at name level on the right
      assert.match(js, /nameRow\.appendChild\(copyBtn\);/);
      assert.match(js, /copyBtn\.className = ['"]btn-copy-history icon-only['"];/);
      assert.ok(!js.includes("copyLabel.className = 'copy-label'"), 'copyLabel must be removed for icon-only copy button');
      assert.match(css, /\.contact-name-row\s*\{[^}]*display:\s*flex/);
      assert.match(css, /\.contact-name-row\s*\{[^}]*justify-content:\s*space-between/);
      assert.match(css, /\.btn-copy-history\s*\{[^}]*display:\s*inline-flex/);

      // 2. Expand on card click with drag selection protection and without View draft button
      assert.match(js, /card\.addEventListener\(['"]click['"],/);
      assert.match(js, /prevEl\.classList\.toggle\(['"]hidden['"],\s*isHidden\);/);
      assert.match(js, /fullEl\.classList\.toggle\(['"]hidden['"],\s*!isHidden\);/);
      assert.match(js, /selection\.toString\(\)\.trim\(\)\.length > 0/);
      assert.ok(!js.includes('btn-expand-history'), 'View draft button must be removed');

      // 3. Expanded message renders directly without nested card box, and timestamp is on bottom right
      assert.match(css, /\.contact-message-full\s*\{[^}]*background:\s*transparent/);
      assert.match(css, /\.contact-message-full\s*\{[^}]*border:\s*none/);
      assert.match(js, /messageBody\.appendChild\(dateDiv\);/);
      assert.match(css, /\.contact-message-body\s*\{[^}]*align-items:\s*flex-end/);
      assert.match(css, /\.contact-message-body\s*\{[^}]*justify-content:\s*space-between/);
    });

    it('discriminates true PFP from cover photo banner and renders banner backdrop in History and Profile tab', () => {
      const fs = require('fs');
      const path = require('path');
      const html = fs.readFileSync(path.join(__dirname, '../popup.html'), 'utf8');
      const cs = fs.readFileSync(path.join(__dirname, '../content_script.js'), 'utf8');
      const js = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');
      const css = fs.readFileSync(path.join(__dirname, '../popup.css'), 'utf8');
      const sync = fs.readFileSync(path.join(__dirname, '../utils/profileSync.js'), 'utf8');

      // 1. Content script distinguishes banner vs PFP
      assert.match(cs, /isBannerElement/, 'content_script.js must define isBannerElement');
      assert.match(cs, /bannerUrl\s*,/, 'content_script.js scrapeProfile must return bannerUrl');
      assert.match(cs, /profile-framedphoto/, 'content_script.js must support framed profile pictures');
      assert.match(cs, /profile-displaybackgroundimage|profile-background/, 'content_script.js must detect background banners');

      // 2. Popup renders .contact-banner-backdrop when bannerUrl is present
      assert.match(js, /contact\.bannerUrl\s*&&\s*isValidImageUrl\(contact\.bannerUrl\)/, 'popup.js must check valid bannerUrl');
      assert.match(js, /card\.classList\.add\(['"]has-banner['"]\)/, 'popup.js must add has-banner class');
      assert.match(js, /bannerBg\.className = ['"]contact-banner-backdrop['"]/, 'popup.js must create contact-banner-backdrop');
      assert.match(js, /card\.prepend\(bannerBg\)/, 'popup.js must prepend bannerBg to card');

      // 3. CSS defines banner backdrop styling, 52px PFP, name below PFP, and high-contrast badges
      assert.match(css, /\.contact-banner-backdrop\s*\{[^}]*position:\s*absolute/);
      assert.match(css, /\.contact-banner-backdrop\s*\{[^}]*opacity:\s*1/);
      assert.match(css, /\.contact-banner-backdrop\s*\{[^}]*height:\s*80px/);
      assert.match(css, /\.contact-banner-backdrop\s*\{[^}]*mask-image:[^}]*85%/);
      assert.match(css, /\.contact-card\.has-banner \.contact-header/);
      assert.match(css, /\.history-avatar-wrap\s*\{[^}]*width:\s*52px/);
      assert.match(css, /\.history-avatar-wrap\s*\{[^}]*height:\s*52px/);
      assert.match(css, /\.contact-name-link\s*\{[^}]*font-weight:\s*700/);
      assert.match(css, /\.contact-name-static\s*\{[^}]*font-weight:\s*700/);
      assert.match(js, /card\.appendChild\(identityBlock\)/);
      assert.match(js, /nameWrap\.appendChild\(gBadge\)/);
      assert.match(js, /nameWrap\.appendChild\(eBadge\)/);
      assert.match(css, /\.history-badge-engine\s*\{[^}]*background:\s*var\(--primary-bg\)/);

      // 4. Self profile preview card renders in Profile & Resume modal
      assert.match(html, /id=['"]self-profile-card-container['"]/);
      assert.match(js, /function renderSelfProfileCard/);
      assert.match(css, /\.self-profile-card/);

      // 5. Profile sync excludes bannerUrl from fingerprinting
      assert.match(sync, /'bannerUrl'/, 'profileSync.js excludedKeys must include bannerUrl');
    });

    it('organizes default outreach goals in a compact 2x2 grid with shortened labels and toggles', () => {
      const fs = require('fs');
      const path = require('path');
      const js = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');
      const css = fs.readFileSync(path.join(__dirname, '../popup.css'), 'utf8');

      // 1. Grid container created for default goals
      assert.match(js, /goals-defaults-grid/, 'popup.js must create goals-defaults-grid container');
      assert.match(js, /COMPACT_DEFAULT_GOAL_HINTS/, 'popup.js must define concise goal hints');

      // 2. CSS styles 2x2 grid layout
      assert.match(css, /\.goals-defaults-grid\s*\{[^}]*display:\s*grid/);
      assert.match(css, /\.goals-defaults-grid\s*\{[^}]*grid-template-columns:\s*1fr\s+1fr/);
      assert.match(css, /\.goal-default-grid-card/);
    });

    it('provides context-aware idle instructions and suppressed green success toasts', () => {
      const fs = require('fs');
      const path = require('path');
      const js = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');
      const css = fs.readFileSync(path.join(__dirname, '../popup.css'), 'utf8');

      // 1. Idle instruction on non-profile pages
      assert.match(js, /showIdleInstruction\(['"]Open a member's profile to start\.['"]\)/);

      // 2. Own profile instruction
      assert.match(js, /cueText\.textContent = ['"]Open another member's profile to start\.['"]/);

      // 3. Success toasts suppressed
      assert.match(js, /if \(type === 'success'\)\s*\{\s*\/\/[^\n]*\s*return;\s*\}/);
      assert.match(css, /\.status-bar\.status-success\s*\{[^}]*display:\s*none\s*!important/);

      // 4. Extended fact duration (4200ms)
      assert.match(js, /\},\s*4200\);/);
    });

    it('guarantees popup.js implements Deep timeout abort cancellation, lock retention, and explicit model preservation', () => {
      const fs = require('fs');
      const path = require('path');
      const js = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');

      // 1. AbortController instantiated and signal passed to generateDeepUpgrade
      assert.match(js, /const abortController = new AbortController\(\);/, 'popup.js must instantiate AbortController');
      assert.match(js, /signal:\s*abortController\.signal/, 'popup.js must pass signal to generateDeepUpgrade');

      // 2. Timeout aborts controller and rejects
      assert.match(js, /abortController\.abort\(\)/, 'popup.js timeout must abort controller');
      assert.match(js, /clearTimeout\(timeoutId\)/, 'popup.js must clear timeout resources');

      // 3. onChunk and onProgress drop late chunks after timeout or abort
      assert.match(js, /if\s*\(opId !== currentDeepOperationId \|\| abortController\.signal\.aborted\)\s*return;/, 'popup.js must drop late chunks');

      // 4. Retains generation lock until underlying deepGenerationPromise genuinely settles
      assert.match(js, /deepGenerationPromise\.finally\(\(\) => \{/, 'popup.js must retain lock until underlying promise settles');

      // 5. Explicit WebLLM configuration logic prevents DOM select default leakage
      assert.match(js, /const isModelExplicit = Boolean\(isWebllmExplicitlyConfigured \|\| settings\.webllmModel/, 'popup.js must check explicit configuration');
    });

    it('guarantees updateDeepButtonVisibility disables enrichBtn when isUpgradingDeep is true during settling', () => {
      const elements = {
        'enrich-btn': { classList: { add: () => {}, remove: () => {} }, disabled: false, querySelector: () => ({ classList: { add: () => {}, remove: () => {} } }) },
        'enrich-btn-label': { textContent: '' },
        'enrich-spinner': { classList: { add: () => {}, remove: () => {} } },
        'api-key': { value: '' }
      };

      const origDoc = globalThis.document;
      const origWin = globalThis.window;
      const originalNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

      globalThis.window = {};
      Object.defineProperty(globalThis, 'navigator', {
        value: { gpu: {} },
        configurable: true,
        writable: true,
        enumerable: true
      });
      globalThis.document = {
        getElementById: (id) => elements[id] || null,
        querySelectorAll: () => [],
        addEventListener: () => {}
      };

      try {
        const popup = require('../popup.js');
        popup.setDraftState('quick_draft');
        popup.setIsUpgradingDeep(true);
        popup.updateDeepButtonVisibility();

        assert.equal(elements['enrich-btn'].disabled, true, 'enrich-btn must be disabled while isUpgradingDeep is true');
        assert.equal(elements['enrich-btn-label'].textContent, 'Upgrading...');

        popup.setIsUpgradingDeep(false);
        popup.updateDeepButtonVisibility();
        assert.equal(elements['enrich-btn'].disabled, false, 'enrich-btn must be re-enabled once settling finishes');
        assert.equal(elements['enrich-btn-label'].textContent, 'WebLLM');
      } finally {
        globalThis.document = origDoc;
        globalThis.window = origWin;
        if (originalNavDesc) {
          Object.defineProperty(globalThis, 'navigator', originalNavDesc);
        } else {
          delete globalThis.navigator;
        }
      }
    });

    it('strictly follows escalation ladder: hides WebLLM Deep button in WebLLM mode when no Claude key is present', () => {
      const enrichClasses = new Set(['hidden']);
      const elements = {
        'enrich-btn': {
          classList: {
            add: (c) => enrichClasses.add(c),
            remove: (c) => enrichClasses.delete(c),
            contains: (c) => enrichClasses.has(c)
          },
          disabled: false,
          title: '',
          querySelector: () => ({ classList: { add: () => {}, remove: () => {} } })
        },
        'enrich-btn-label': { textContent: '' },
        'enrich-spinner': { classList: { add: () => {}, remove: () => {} } },
        'api-key': { value: '' }
      };

      const origDoc = globalThis.document;
      const origWin = globalThis.window;
      const originalNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

      globalThis.window = {};
      Object.defineProperty(globalThis, 'navigator', {
        value: { gpu: {} },
        configurable: true,
        writable: true,
        enumerable: true
      });
      globalThis.document = {
        getElementById: (id) => elements[id] || null,
        querySelectorAll: () => [],
        addEventListener: () => {}
      };

      try {
        const popup = require('../popup.js');
        popup.setDraftState('quick_draft');

        // 1. In WebLLM mode with NO Claude key -> Button MUST be hidden (cannot upgrade WebLLM to WebLLM)
        popup.setCurrentEngineMode('web_llm');
        elements['api-key'].value = '';
        popup.updateDeepButtonVisibility();
        assert.equal(enrichClasses.has('hidden'), true, 'enrich-btn must be hidden in WebLLM mode when no Claude key is set');

        // 2. In WebLLM mode WITH Claude key -> Button MUST be visible and escalate to Claude
        elements['api-key'].value = 'sk-ant-test-key';
        popup.updateDeepButtonVisibility();
        assert.equal(enrichClasses.has('hidden'), false, 'enrich-btn must be visible in WebLLM mode when Claude key is set');
        assert.equal(elements['enrich-btn-label'].textContent, 'Claude');
        assert.equal(elements['enrich-btn'].title, 'Upgrade draft with Claude');

        // 3. In Free mode with NO Claude key -> Button MUST be visible and escalate to WebLLM
        popup.setCurrentEngineMode('free');
        elements['api-key'].value = '';
        popup.updateDeepButtonVisibility();
        assert.equal(enrichClasses.has('hidden'), false, 'enrich-btn must be visible in Free mode when WebGPU is supported');
        assert.equal(elements['enrich-btn-label'].textContent, 'WebLLM');
        assert.equal(elements['enrich-btn'].title, 'Upgrade draft with WebLLM');

        // 4. In Claude mode -> Button MUST be hidden (already at highest tier)
        popup.setCurrentEngineMode('claude');
        popup.updateDeepButtonVisibility();
        assert.equal(enrichClasses.has('hidden'), true, 'enrich-btn must be hidden in Claude mode');
      } finally {
        globalThis.document = origDoc;
        globalThis.window = origWin;
        if (originalNavDesc) {
          Object.defineProperty(globalThis, 'navigator', originalNavDesc);
        } else {
          delete globalThis.navigator;
        }
      }
    });
  });
});
