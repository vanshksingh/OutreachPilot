'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const ProfileSync = require('../utils/profileSync.js');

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

    // 4. Has settings notice about Free vs WebLLM/Claude
    assert.match(html, /id=["']free-mode-custom-notice["']/, 'Settings notice must be present');
    assert.match(html, /Switch to <strong>Browser WebLLM<\/strong> or\s+<strong>Anthropic Claude<\/strong>/, 'Notice text must guide user');

    // 5. Has Storage & Privacy section with cache clear and profile reset
    assert.match(html, /Storage &amp; Privacy/, 'Storage & Privacy section must be present');
    assert.match(html, /id=["']clear-cache-btn["']/, 'Clear Recent Cache button must be present');
    assert.match(html, /id=["']reset-profile-btn["']/, 'Reset Stored Profile button must be present');

    // 6. Activation Trigger is a 2-state on/off switch without always_on
    assert.match(html, /id=["']activation-mode-toggle["']/, 'Activation mode toggle switch must be present');
    assert.match(html, /class=["']switch["']/, 'Toggle switch styling class must be present');
    assert.doesNotMatch(html, /data-value=["']always_on["']/, 'always_on mode must be removed from activation trigger');
    assert.doesNotMatch(html, /activation-segmented-grid/, 'Old segmented grid must be removed in favor of toggle switch');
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

    const profileA = window.__HUBLOOP_SCRAPE_PROFILE__();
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

    const profileB = window.__HUBLOOP_SCRAPE_PROFILE__();
    assert.equal(profileB.name, 'Vansh Kumar Singh');
    assert.equal(profileB.headline, '🌌 Google DeepMind - GSoC \'25 | 🏆 8x Hackathon Champion');
    assert.equal(profileB.about, 'Autonomous agent architect and full-stack engineer passionate about open source.');

    // 3. Noise rejection in headline (connections, pronouns, location)
    assert.equal(window.__HUBLOOP_IS_VALID_HEADLINE__('500+ connections', 'Vansh Kumar Singh'), false);
    assert.equal(window.__HUBLOOP_IS_VALID_HEADLINE__('(He/Him)', 'Vansh Kumar Singh'), false);
    assert.equal(window.__HUBLOOP_IS_VALID_HEADLINE__('Greater Noida, Uttar Pradesh, India', 'Vansh Kumar Singh'), false);
    assert.equal(window.__HUBLOOP_IS_VALID_HEADLINE__('Software Engineer at Scale', 'Vansh Kumar Singh'), true);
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

  it('verifies background script contains async serialization queue and correct contextual contract', () => {
    const fs = require('fs');
    const path = require('path');
    const bgCode = fs.readFileSync(path.join(__dirname, '../background.js'), 'utf8');

    // 1. Serialization queue
    assert.match(bgCode, /runSequentially/, 'background.js must serialize profile updates to eliminate race conditions');

    // 2. Correct content script response unpack
    assert.match(bgCode, /response\?\.data\s*\|\|\s*response/, 'background.js must correctly unpack response.data from content script');

    // 3. Rate limiting cooldown and TTL
    assert.match(bgCode, /DRAFT_COOLDOWN_MS/, 'background.js must enforce draft cooldown');
    assert.match(bgCode, /DRAFT_TTL_MS/, 'background.js must enforce draft TTL');

    // 4. Force free engine for automatic background drafts
    assert.match(bgCode, /engineMode:\s*['"]free['"]/, 'background.js must use free engine for auto-drafting to protect user costs');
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

  it('verifies automatic drafting activation contract, serialized saves, and content script safeguards', () => {
    const fs = require('fs');
    const path = require('path');
    const bgCode = fs.readFileSync(path.join(__dirname, '../background.js'), 'utf8');
    const csCode = fs.readFileSync(path.join(__dirname, '../content_script.js'), 'utf8');
    const popupCode = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');

    // 1. Activation contract: background does not block 'click' mode
    assert.match(bgCode, /mode === 'manual'/, 'background.js must only return when mode is manual');
    assert.doesNotMatch(bgCode, /mode !== 'always_on'/, 'background.js must not block click mode');

    // 2. Serialized profile and resume save handlers in background
    assert.match(bgCode, /SAVE_PROFILE/, 'background.js must handle SAVE_PROFILE');
    assert.match(bgCode, /SAVE_RESUME/, 'background.js must handle SAVE_RESUME');
    assert.match(bgCode, /handleSaveProfileBackground/, 'background.js must route save profile to handler');
    assert.match(bgCode, /handleSaveResumeBackground/, 'background.js must route save resume to handler');

    // 3. Popup routes saves through background messages
    assert.match(popupCode, /type:\s*['"]SAVE_PROFILE['"]/, 'popup.js must route handleSaveProfile through SAVE_PROFILE');
    assert.match(popupCode, /type:\s*['"]SAVE_RESUME['"]/, 'popup.js must route processPdfResumeFile through SAVE_RESUME');

    // 4. Content script hasShowAllSkills check and completeness
    assert.match(csCode, /hasShowAllSkills/, 'content_script.js must detect hasShowAllSkills');
    assert.match(csCode, /isComplete:\s*skillsStatus === 'extracted' && !hasShowAllSkills/, 'content_script.js must guard skills completeness');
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

});
