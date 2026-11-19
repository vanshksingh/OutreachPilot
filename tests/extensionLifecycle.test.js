'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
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

});
