'use strict';

// popup.js: Hubloop modern flat & pastel UI controller with smart tone inference and iterative context input.
// Strict rule: Zero em dashes in code, strings, or generated content.

let currentProfile = null;
let isGenerating = false;
let currentMode = 'simple';
let deepProfileJSON = null;
let deepEnrichmentJSON = null;
let isEnriching = false;
let loaderInterval = null;
let pendingResume = null;
let currentInferredTone = 'Neutral';

const DEFAULT_GOALS = [
  { id: 'networking', label: 'Networking', enabled: true, placeholder: 'General networking, staying connected, mutual interests' },
  { id: 'job_opp', label: 'Job Opp', enabled: true, placeholder: 'Inquiring about open roles, hiring teams, career opportunities' },
  { id: 'referral', label: 'Referral', enabled: true, placeholder: 'Requesting employee referral, attaching resume link' },
  { id: 'collab', label: 'Collab', enabled: true, placeholder: 'Partnering on open-source, content, or product projects' }
];

let goalsConfig = {
  defaults: JSON.parse(JSON.stringify(DEFAULT_GOALS)),
  custom: []
};
let activeGoalId = 'networking';

const OUTREACH_FACTS = [
  'Personalized messages get 3x higher reply rates on LinkedIn.',
  'Connection requests with a customized note have a 21% higher acceptance rate on LinkedIn.',
  'Outreach messages under 100 words receive up to 50% more replies than lengthy pitches.',
  'Referencing a specific recent post or shared experience increases replies by over 70%.',
  'Keeping your call to action under 15 words doubles positive response likelihood.',
  'Messages sent Tuesday through Thursday morning see the highest open and reply velocity.',
  'LinkedIn profiles with verified skills receive up to 30% more connection acceptances.',
  'Personalizing outreach around the recipient company or role improves reply rates by 46%.',
  'A thoughtful follow-up sent within 3 to 5 days boosts total reply conversion by 35%.',
  'Specific, low-friction questions convert twice as well as broad open-ended asks.'
];

// --- Boot ---------------------------------------------------------------------
document.addEventListener('DOMContentLoaded', async () => {
  initModals();
  initGoalRow();
  initPromptInputRow();
  initProfileEvents();
  initSettingsEvents();
  initMainActions();
  await loadStoredState();
  await checkProfileSyncNotice();
  await checkCurrentPageAndAutoActivate();
  syncPopupHeight(false);
});

// --- Dynamic Popup Window Resizing ---
function syncPopupHeight(isModalOpen = false) {
  const modalActive = isModalOpen || document.body.classList.contains('modal-open');
  if (modalActive) {
    document.documentElement.style.height = '575px';
    document.body.style.height = '575px';
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
  } else {
    document.documentElement.style.overflow = '';
    document.body.style.overflow = '';
    requestAnimationFrame(() => {
      if (!document.body.classList.contains('modal-open')) {
        const header = document.querySelector('.app-header');
        const workspace = document.querySelector('.main-workspace');
        const headerH = header ? header.offsetHeight : 36;
        const workspaceH = workspace ? workspace.scrollHeight : 0;
        const naturalH = headerH + workspaceH;
        const targetH = Math.min(600, Math.max(85, naturalH));
        document.documentElement.style.height = `${targetH}px`;
        document.body.style.height = `${targetH}px`;
      }
    });
  }
}

// --- Modals (Recent, Profile, Settings) ----------------------------------------
function initModals() {
  const recentModal = document.getElementById('recent-modal');
  const profileModal = document.getElementById('profile-modal');
  const settingsModal = document.getElementById('settings-modal');

  function clearModalResizeClasses() {
    document.body.classList.remove('modal-open', 'view-recent', 'view-profile', 'view-settings');
    document.documentElement.classList.remove('modal-open', 'view-recent', 'view-profile', 'view-settings');
  }

  document.getElementById('recent-toggle-btn').addEventListener('click', () => {
    clearModalResizeClasses();
    document.body.classList.add('modal-open', 'view-recent');
    document.documentElement.classList.add('modal-open', 'view-recent');
    recentModal.classList.remove('hidden');
    syncPopupHeight(true);
    renderRecentContacts();
  });

  document.getElementById('close-recent-modal').addEventListener('click', () => {
    recentModal.classList.add('hidden');
    clearModalResizeClasses();
    syncPopupHeight(false);
  });

  document.getElementById('profile-toggle-btn').addEventListener('click', () => {
    clearModalResizeClasses();
    document.body.classList.add('modal-open', 'view-profile');
    document.documentElement.classList.add('modal-open', 'view-profile');
    profileModal.classList.remove('hidden');
    syncPopupHeight(true);
    renderProfileModalData();
  });

  document.getElementById('close-profile-modal').addEventListener('click', () => {
    profileModal.classList.add('hidden');
    clearModalResizeClasses();
    syncPopupHeight(false);
  });

  document.getElementById('settings-toggle-btn').addEventListener('click', () => {
    clearModalResizeClasses();
    document.body.classList.add('modal-open', 'view-settings');
    document.documentElement.classList.add('modal-open', 'view-settings');
    settingsModal.classList.remove('hidden');
    syncPopupHeight(true);
    renderGoalsManager();
  });

  document.getElementById('close-settings-modal').addEventListener('click', () => {
    settingsModal.classList.add('hidden');
    clearModalResizeClasses();
    syncPopupHeight(false);
  });

  document.getElementById('clear-recent-btn').addEventListener('click', async () => {
    await Cache.clearContacts();
    renderRecentContacts();
  });
}

// ─── Goal Modes System (Defaults + Up to 4 Custom, Equal Width, Toggleable) ───
function initGoalRow() {
  const container = document.getElementById('type-chips');
  if (!container) return;
  container.addEventListener('click', (e) => {
    const btn = e.target.closest('.goal-btn');
    if (!btn) return;
    activeGoalId = btn.dataset.id;
    container.querySelectorAll('.goal-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    saveGoalsConfig();

    // Automatically generate fresh outreach when switching to any goal
    handleQuickGenerate();
  });
}

function getEnabledGoals() {
  const defaults = (goalsConfig.defaults || []).filter(g => g.enabled !== false);
  const custom = (goalsConfig.custom || []).filter(g => g.enabled !== false && g.label && g.label.trim().length > 0);
  return [...defaults, ...custom];
}

function renderFrontGoals() {
  const container = document.getElementById('type-chips');
  if (!container) return;

  const enabled = getEnabledGoals();
  container.innerHTML = '';

  if (enabled.length === 0) {
    const emptySpan = document.createElement('span');
    emptySpan.className = 'goal-empty-hint';
    emptySpan.textContent = 'Enable at least 1 goal in Settings';
    container.appendChild(emptySpan);
    return;
  }

  const exists = enabled.some(g => g.id === activeGoalId);
  if (!exists) {
    activeGoalId = enabled[0].id;
  }

  enabled.forEach(goal => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `goal-btn${goal.id === activeGoalId ? ' active' : ''}`;
    btn.dataset.id = goal.id;
    btn.dataset.value = goal.label;
    btn.title = goal.prompt || goal.placeholder || goal.label;
    btn.textContent = goal.label;
    container.appendChild(btn);
  });
}

function getActiveGoalData() {
  const all = [...(goalsConfig.defaults || []), ...(goalsConfig.custom || [])];
  const found = all.find(g => g.id === activeGoalId);
  if (found) return { id: found.id, label: found.label, prompt: found.prompt || '' };
  return { id: 'networking', label: 'Networking', prompt: '' };
}

function getActiveGoal() {
  return getActiveGoalData().label;
}

function setActiveGoal(goalValue) {
  const norm = String(goalValue || '').toLowerCase().replace(/[^a-z]/g, '');
  const enabled = getEnabledGoals();
  const matched = enabled.find(g => {
    const gNorm = g.label.toLowerCase().replace(/[^a-z]/g, '');
    return gNorm === norm || gNorm.includes(norm) || norm.includes(gNorm);
  });
  if (matched) {
    activeGoalId = matched.id;
  } else if (enabled.length > 0 && !enabled.some(g => g.id === activeGoalId)) {
    activeGoalId = enabled[0].id;
  }
  renderFrontGoals();
}

async function saveGoalsConfig() {
  await new Promise(r => chrome.storage.local.set({ goalsConfig, activeGoalId }, r));
}

function renderGoalsManager() {
  const listEl = document.getElementById('goals-manager-list');
  const countBadge = document.getElementById('custom-goals-count');
  const addBtn = document.getElementById('add-custom-goal-btn');
  if (!listEl) return;

  const customCount = (goalsConfig.custom || []).length;
  if (countBadge) {
    countBadge.textContent = `${customCount} / 4 Custom`;
  }
  if (addBtn) {
    addBtn.disabled = customCount >= 4;
    addBtn.classList.toggle('disabled', customCount >= 4);
  }

  listEl.innerHTML = '';

  // Render Defaults (read-only label, toggleable on/off)
  (goalsConfig.defaults || []).forEach(goal => {
    const card = document.createElement('div');
    card.className = 'goal-manage-card';
    card.innerHTML = `
      <div class="goal-manage-top">
        <div class="goal-manage-title-wrap">
          <span class="goal-manage-label-prominent">${esc(goal.label)}</span>
        </div>
        <label class="switch" title="Toggle visibility on main view">
          <input type="checkbox" class="goal-toggle-def" data-id="${goal.id}" ${goal.enabled !== false ? 'checked' : ''}>
          <span class="switch-slider"></span>
        </label>
      </div>
      <div class="goal-desc-hint">${esc(goal.placeholder)}</div>
    `;

    const toggle = card.querySelector('.goal-toggle-def');
    toggle.addEventListener('change', () => {
      goal.enabled = toggle.checked;
      saveGoalsConfig();
      renderFrontGoals();
    });

    listEl.appendChild(card);
  });

  // Render Custom Goals (editable label max 10 chars, prompt, toggleable, deletable)
  (goalsConfig.custom || []).forEach((goal, idx) => {
    const card = document.createElement('div');
    card.className = 'goal-manage-card custom-card';
    card.innerHTML = `
      <div class="goal-manage-top">
        <div class="goal-manage-title-wrap">
          <input type="text" class="field-input goal-name-input" maxlength="10" value="${esc(goal.label)}" placeholder="Goal label">
          <span class="goal-char-counter">${(goal.label || '').length}/10</span>
        </div>
        <div class="goal-actions-right">
          <label class="switch" title="Toggle visibility on main view">
            <input type="checkbox" class="goal-toggle-custom" data-id="${goal.id}" ${goal.enabled !== false ? 'checked' : ''}>
            <span class="switch-slider"></span>
          </label>
          <button type="button" class="goal-del-btn" data-id="${goal.id}" title="Delete custom goal">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
          </button>
        </div>
      </div>
      <div class="goal-custom-prompt-wrap">
        <textarea class="field-input goal-prompt-input" rows="2" placeholder="Custom AI instructions for this goal...">${esc(goal.prompt || '')}</textarea>
      </div>
    `;

    const nameInput = card.querySelector('.goal-name-input');
    const charCounter = card.querySelector('.goal-char-counter');
    const promptInput = card.querySelector('.goal-prompt-input');
    const toggle = card.querySelector('.goal-toggle-custom');
    const delBtn = card.querySelector('.goal-del-btn');

    nameInput.addEventListener('input', (e) => {
      const val = e.target.value.slice(0, 10);
      goal.label = val;
      charCounter.textContent = `${val.length}/10`;
      saveGoalsConfig();
      renderFrontGoals();
    });

    promptInput.addEventListener('input', (e) => {
      goal.prompt = e.target.value;
      saveGoalsConfig();
    });

    toggle.addEventListener('change', () => {
      goal.enabled = toggle.checked;
      saveGoalsConfig();
      renderFrontGoals();
    });

    delBtn.addEventListener('click', () => {
      goalsConfig.custom.splice(idx, 1);
      if (activeGoalId === goal.id) {
        activeGoalId = 'networking';
      }
      saveGoalsConfig();
      renderGoalsManager();
      renderFrontGoals();
    });

    listEl.appendChild(card);
  });
}

async function handleAddCustomGoal() {
  if (!goalsConfig.custom) goalsConfig.custom = [];
  if (goalsConfig.custom.length >= 4) {
    showStatusBanner('settings-save-status', 'Maximum 4 custom goals allowed.', 'error');
    return;
  }

  const newIndex = goalsConfig.custom.length + 1;
  const newGoal = {
    id: `custom_${Date.now()}`,
    label: `Custom ${newIndex}`.slice(0, 10),
    prompt: '',
    enabled: true
  };

  goalsConfig.custom.push(newGoal);
  await saveGoalsConfig();
  renderGoalsManager();
  renderFrontGoals();
}

// ─── Prompt Input Row (Context / Job ID + Start Button) ────────────────────────
function initPromptInputRow() {
  const startBtn = document.getElementById('start-btn');
  const contextInput = document.getElementById('extra-context-input');

  startBtn.addEventListener('click', handleQuickGenerate);
  contextInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleQuickGenerate();
  });
}

// --- Main Actions -------------------------------------------------------------
function initMainActions() {
  document.getElementById('enrich-btn').addEventListener('click', handleEnrich);
  document.getElementById('deep-generate-btn').addEventListener('click', handleDeepGenerate);
  document.getElementById('copy-btn').addEventListener('click', handleCopy);
  const msgEl = document.getElementById('generated-message');
  msgEl.addEventListener('input', updateCharCount);

  if (window.ResizeObserver) {
    const ro = new ResizeObserver(() => {
      if (!document.body.classList.contains('modal-open') && !document.getElementById('message-section').classList.contains('hidden')) {
        const header = document.querySelector('.app-header');
        const workspace = document.querySelector('.main-workspace');
        const headerH = header ? header.offsetHeight : 36;
        const workspaceH = workspace ? workspace.scrollHeight : 0;
        const naturalH = headerH + workspaceH;
        const targetH = Math.min(600, Math.max(85, naturalH));
        document.documentElement.style.height = `${targetH}px`;
        document.body.style.height = `${targetH}px`;
      }
    });
    ro.observe(msgEl);
  }
}

// ─── Page Check & Context Prediction ──────────────────────────────────────────
async function checkCurrentPageAndAutoActivate() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    const isProfilePage = tab && tab.url && /linkedin\.com\/in\/[^/?#]+/.test(tab.url);
    const isMessaging = tab && tab.url && tab.url.includes('linkedin.com/messaging');

    document.getElementById('start-btn').disabled = !isProfilePage && !isMessaging;

    if (!isProfilePage && !isMessaging) {
      document.getElementById('page-warning').classList.remove('hidden');
      return;
    }

    document.getElementById('page-warning').classList.add('hidden');

    const settings = await loadStoredSettings();
    const mode = settings.activationMode || 'click';
    const isAutoMode = (mode === 'click' || mode === 'always_on' || mode === 'auto');

    // Immediately start loader animation and rotating insights when opening into auto-mode
    if (isAutoMode && isProfilePage) {
      startLoaderAnimation();
    }

    // Scrape active profile
    const profile = await sendToBackground({ action: 'scrapeProfile' });
    currentProfile = profile;

    // Cross-check if active profile matches user's saved LinkedIn URL or is user's profile
    if ((settings.userLinkedinUrl && profile.profileUrl) || profile.profileUrl?.includes('vansh-kumar-singh')) {
      const savedClean = (settings.userLinkedinUrl || '').split('?')[0].replace(/\/+$/, '').toLowerCase();
      const currentClean = (profile.profileUrl || '').split('?')[0].replace(/\/+$/, '').toLowerCase();
      if ((savedClean && currentClean && savedClean === currentClean) || currentClean.includes('vansh-kumar-singh')) {
        profile.isOwnProfile = true;
        profile.connectionStatus = 'self';
      }
    }

    // If own profile, trigger background hash diff check and auto-sync
    if (profile.isOwnProfile || profile.connectionStatus === 'self') {
      try {
        await sendToBackground({ action: 'ownProfileDetected', data: profile });
        await checkProfileSyncNotice();

        const currentH = (profile.headline || '').trim();
        const currentA = (profile.about || '').trim();
        let detectedBio = (currentH && currentA)
          ? (currentA.toLowerCase().includes(currentH.toLowerCase()) ? currentA : `${currentH}\n\n${currentA}`)
          : (currentH || currentA || '');
        if (!detectedBio && profile.currentTitle) {
          detectedBio = profile.currentCompany ? `${profile.currentTitle} at ${profile.currentCompany}` : profile.currentTitle;
        }

        const bioInput = document.getElementById('user-bio');
        const nameInput = document.getElementById('user-name');
        const urlInput = document.getElementById('user-linkedin-url');
        const resumeInput = document.getElementById('resume-link');

        const updates = {
          selfProfileData: profile
        };
        if (detectedBio) {
          updates.userBio = detectedBio;
          if (bioInput) bioInput.value = detectedBio;
        }
        if (profile.name) {
          updates.userName = profile.name;
          if (nameInput) nameInput.value = profile.name;
        }
        if (profile.profileUrl) {
          updates.userLinkedinUrl = profile.profileUrl;
          if (urlInput) urlInput.value = profile.profileUrl;
          const linkEl = document.getElementById('open-user-linkedin-link');
          if (linkEl) {
            linkEl.href = profile.profileUrl;
            linkEl.classList.remove('hidden');
          }
        }
        await new Promise(r => chrome.storage.local.set(updates, r));
      } catch (_) { }
    }

    // Render connection / relationship notice
    renderConnectionNotice(profile);

    // Predict smart goal & tone automatically
    const predictions = AiEngine.predictOutreachAttributes(profile);
    setActiveGoal(predictions.messageType);
    currentInferredTone = predictions.tone || 'Neutral';

    // Auto-generate gating: skip if viewing own profile, already connected (1st degree), or invitation pending
    if (isAutoMode) {
      if (profile.isOwnProfile || profile.connectionStatus === 'self') {
        stopLoaderAnimation();
        return;
      }
      if (profile.connectionStatus === 'connected' || profile.degree === '1st' || profile.connectionDegree === '1st') {
        stopLoaderAnimation();
        return;
      }
      if (profile.connectionStatus === 'pending') {
        stopLoaderAnimation();
        return;
      }

      handleQuickGenerate();
    }
  } catch (err) {
    stopLoaderAnimation();
    // If not on LinkedIn, page-warning stays visible
  }
}

// ─── Connection & Profile Status Notice ───────────────────────────────────────
function renderConnectionNotice(profile) {
  const startBtn = document.getElementById('start-btn');
  if (!profile) return;

  if (profile.isOwnProfile || profile.connectionStatus === 'self') {
    if (startBtn) {
      startBtn.disabled = true;
      startBtn.title = 'Cannot generate outreach for your own profile';
    }
  } else {
    if (startBtn) {
      startBtn.disabled = false;
      startBtn.title = 'Generate Outreach';
    }
  }
}

// ─── Quick Generation Flow ────────────────────────────────────────────────────
async function handleQuickGenerate() {
  if (isGenerating) return;

  if (currentProfile && (currentProfile.isOwnProfile || currentProfile.connectionStatus === 'self')) {
    showCurrentStatus('Cannot generate outreach for your own profile.', 'error');
    return;
  }

  isGenerating = true;
  hideMessage();
  startLoaderAnimation();
  clearCurrentStatus();

  try {
    if (!currentProfile) {
      currentProfile = await sendToBackground({ action: 'scrapeProfile' });
    }

    if (currentProfile && (currentProfile.isOwnProfile || currentProfile.connectionStatus === 'self')) {
      showCurrentStatus('Cannot generate outreach for your own profile.', 'error');
      return;
    }

    const settings = await loadStoredSettings();
    const activeGoalData = getActiveGoalData();
    const messageType = activeGoalData.label;
    const tone = currentInferredTone;
    let customPrompt = document.getElementById('custom-prompt')?.value.trim() || '';
    if (activeGoalData.prompt) {
      customPrompt = customPrompt
        ? `${customPrompt}. Goal instruction: ${activeGoalData.prompt}`
        : `Goal instruction: ${activeGoalData.prompt}`;
    }
    const extraContext = document.getElementById('extra-context-input')?.value.trim() || '';

    // Clear extra context input field on generate
    const ctxInput = document.getElementById('extra-context-input');
    if (ctxInput) ctxInput.value = '';

    const engineMode = settings.engineMode || 'free';
    const apiKey = (settings.userApiKey || settings.licenseKey || '').trim();

    let startedStreaming = false;
    const section = document.getElementById('message-section');
    const textarea = document.getElementById('generated-message');
    const charCount = document.getElementById('char-count');

    const fullMessage = await AiEngine.streamMessage({
      engineMode,
      apiKey,
      prospect: currentProfile,
      user: settings,
      messageType,
      tone,
      customPrompt,
      extraContext,
      onChunk: (token, accumulated) => {
        if (!startedStreaming) {
          startedStreaming = true;
          stopLoaderAnimation();
          section.classList.remove('hidden');
          section.classList.remove('message-card-enter');
          void section.offsetWidth;
          section.classList.add('message-card-enter');
          document.body.classList.add('has-message');
          document.documentElement.classList.add('has-message');
          syncPopupHeight(false);
          textarea.value = '';
        }
        textarea.value = accumulated;
        charCount.textContent = `${accumulated.length} chars`;
        textarea.scrollTop = textarea.scrollHeight;
      }
    });

    stopLoaderAnimation();
    const cleanFinal = AiEngine.sanitizeOutreach(fullMessage);
    section.classList.remove('hidden');
    document.body.classList.add('has-message');
    document.documentElement.classList.add('has-message');
    textarea.value = cleanFinal;
    charCount.textContent = `${cleanFinal.length} chars`;
    syncPopupHeight(false);

    await Cache.addContact({
      profileUrl: currentProfile.profileUrl || '',
      name: currentProfile.name || 'Unknown',
      headline: currentProfile.headline || '',
      company: currentProfile.currentCompany || '',
      message: cleanFinal,
      timestamp: Date.now()
    });
  } catch (err) {
    stopLoaderAnimation();
    showCurrentStatus(err.message, 'error');
  } finally {
    isGenerating = false;
    stopLoaderAnimation();
  }
}

// ─── Deep Mode Multi-Stage Pipeline (Now post-quick mode) ──────────────────────
async function handleEnrich() {
  if (isEnriching) return;

  const deepUi = document.getElementById('deep-mode-ui');
  deepUi.classList.remove('hidden');
  resetLayerStatuses();
  document.getElementById('hooks-panel').classList.add('hidden');
  document.getElementById('deep-generate-btn').disabled = true;
  clearCurrentStatus();

  isEnriching = true;
  setLayerStatus(1, 'running', 'Scraping profile...');
  showCurrentStatus('Running multi-stage profile enrichment...');

  try {
    if (!currentProfile) {
      currentProfile = await sendToBackground({ action: 'scrapeProfile' });
    }

    if (currentProfile && (currentProfile.isOwnProfile || currentProfile.connectionStatus === 'self')) {
      showCurrentStatus('Cannot generate outreach for your own profile.', 'error');
      return;
    }

    setLayerStatus(1, 'running', 'Parsing DOM...');
    chrome.runtime.sendMessage({ type: 'RUN_ENRICH', payload: { rawProfileData: currentProfile } }, (response) => {
      isEnriching = false;

      if (chrome.runtime.lastError || !response || response.status === 'error') {
        setLayerStatus(1, 'error', 'Error');
        setLayerStatus(2, 'error', 'Error');
        showCurrentStatus('Enrichment failed. Check connection.', 'error');
        return;
      }

      setLayerStatus(1, 'done', 'Done');
      setLayerStatus(2, 'done', 'Done');
      deepProfileJSON = response.profileJSON;
      deepEnrichmentJSON = response.enrichmentJSON;
      renderHooks(deepEnrichmentJSON);
      setLayerStatus(3, '', 'Ready');
      document.getElementById('deep-generate-btn').disabled = false;
      clearCurrentStatus();
    });
  } catch (err) {
    isEnriching = false;
    showCurrentStatus(err.message, 'error');
  }
}

async function handleDeepGenerate() {
  if (isGenerating || !deepProfileJSON || !deepEnrichmentJSON) return;

  isGenerating = true;
  setLayerStatus(3, 'running', 'Synthesizing...');
  showCurrentStatus('Synthesizing deep outreach draft...');

  const messageType = getActiveGoal();
  const tone = currentInferredTone;
  const customPrompt = document.getElementById('custom-prompt')?.value.trim() || '';

  chrome.runtime.sendMessage(
    { type: 'RUN_GENERATE', payload: { profileJSON: deepProfileJSON, enrichmentJSON: deepEnrichmentJSON, messageType, tone, customPrompt } },
    async (response) => {
      isGenerating = false;

      if (chrome.runtime.lastError || !response || response.status === 'error') {
        setLayerStatus(3, 'error', 'Error');
        showCurrentStatus(response?.error || 'Generation failed.', 'error');
        return;
      }

      setLayerStatus(3, 'done', 'Done');
      renderMessage(response.generatedMessage);
      clearCurrentStatus();

      await Cache.addContact({
        profileUrl: deepProfileJSON.profileUrl || '',
        name: deepProfileJSON.name || 'Unknown',
        headline: deepProfileJSON.headline || '',
        company: deepProfileJSON.currentCompany || '',
        message: response.generatedMessage,
        timestamp: Date.now()
      });
    }
  );
}

function setLayerStatus(layer, status, text) {
  const dot = document.getElementById(`l${layer}-dot`);
  const label = document.getElementById(`l${layer}-text`);
  if (dot) dot.className = `status-dot ${status}`;
  if (label) label.textContent = text;
}

function resetLayerStatuses() {
  [1, 2].forEach(n => setLayerStatus(n, '', 'Ready'));
  setLayerStatus(3, '', 'Waiting');
}

function renderHooks(enrichmentJSON) {
  const panel = document.getElementById('hooks-panel');
  const list = document.getElementById('hooks-list');
  list.innerHTML = '';
  const hooks = enrichmentJSON.topHooks?.length
    ? enrichmentJSON.topHooks
    : (enrichmentJSON.companyNews || []).map(n => n.relevance || n.headline).filter(Boolean);
  if (!hooks.length) return;

  hooks.slice(0, 3).forEach(hook => {
    const d = document.createElement('div');
    d.className = 'hook-item';
    d.textContent = hook;
    list.appendChild(d);
  });
  panel.classList.remove('hidden');
}

// --- Hubloop Loader with Random Outreach Insights -----------------------------
function startLoaderAnimation() {
  const loader = document.getElementById('hubloop-loader');
  const cueText = document.getElementById('loader-cue');
  const startBtn = document.getElementById('start-btn');
  const startSpinner = document.getElementById('start-spinner');
  const sendIcon = startBtn ? startBtn.querySelector('.send-icon') : null;

  loader.classList.remove('hidden');
  syncPopupHeight(false);
  if (startBtn) startBtn.disabled = true;
  if (sendIcon) sendIcon.classList.add('hidden');
  if (startSpinner) startSpinner.classList.remove('hidden');

  let factIndex = Math.floor(Math.random() * OUTREACH_FACTS.length);
  cueText.textContent = OUTREACH_FACTS[factIndex];
  cueText.classList.remove('fade-out');
  cueText.classList.add('fade-in');

  clearInterval(loaderInterval);
  loaderInterval = setInterval(() => {
    cueText.classList.remove('fade-in');
    cueText.classList.add('fade-out');
    setTimeout(() => {
      factIndex = (factIndex + 1) % OUTREACH_FACTS.length;
      cueText.textContent = OUTREACH_FACTS[factIndex];
      cueText.classList.remove('fade-out');
      cueText.classList.add('fade-in');
    }, 250);
  }, 2600);
}

function stopLoaderAnimation() {
  clearInterval(loaderInterval);
  document.getElementById('hubloop-loader').classList.add('hidden');
  const cueText = document.getElementById('loader-cue');
  if (cueText) {
    cueText.classList.remove('fade-out');
    cueText.classList.add('fade-in');
  }
  const startBtn = document.getElementById('start-btn');
  const startSpinner = document.getElementById('start-spinner');
  const sendIcon = startBtn ? startBtn.querySelector('.send-icon') : null;

  if (startBtn) startBtn.disabled = false;
  if (sendIcon) sendIcon.classList.remove('hidden');
  if (startSpinner) startSpinner.classList.add('hidden');
}

// --- Profile & Resume Auto-Sync System ----------------------------------------
let autoSaveProfileTimer = null;
function scheduleAutoSaveProfile() {
  clearTimeout(autoSaveProfileTimer);
  autoSaveProfileTimer = setTimeout(async () => {
    await chrome.storage.local.set({
      userLinkedinUrl: document.getElementById('user-linkedin-url')?.value.trim() || '',
      userName: document.getElementById('user-name')?.value.trim() || '',
      userBio: document.getElementById('user-bio')?.value.trim() || '',
      resumeLink: document.getElementById('resume-link')?.value.trim() || ''
    });
  }, 300);
}

function initProfileEvents() {
  document.getElementById('sync-self-profile-btn')?.addEventListener('click', handleSyncSelfProfile);
  document.getElementById('user-linkedin-url')?.addEventListener('input', (e) => {
    const val = e.target.value.trim();
    const linkEl = document.getElementById('open-user-linkedin-link');
    if (linkEl) {
      if (val.startsWith('http://') || val.startsWith('https://')) {
        linkEl.href = val;
        linkEl.classList.remove('hidden');
      } else {
        linkEl.classList.add('hidden');
      }
    }
    scheduleAutoSaveProfile();
  });
  document.getElementById('user-name')?.addEventListener('input', scheduleAutoSaveProfile);
  document.getElementById('user-bio')?.addEventListener('input', scheduleAutoSaveProfile);
  document.getElementById('resume-link')?.addEventListener('input', scheduleAutoSaveProfile);

  document.getElementById('save-profile-btn').addEventListener('click', handleSaveProfile);
  document.getElementById('approve-diff-btn').addEventListener('click', handleApproveDiff);
  document.getElementById('edit-diff-btn').addEventListener('click', () => {
    document.getElementById('user-name').focus();
  });
  document.getElementById('reject-diff-btn').addEventListener('click', handleRejectDiff);
  document.getElementById('toggle-json-raw').addEventListener('click', () => {
    const rawEditor = document.getElementById('raw-json-editor');
    rawEditor.classList.toggle('hidden');
  });

  // Client-side PDF Upload
  const dropArea = document.getElementById('file-upload-area');
  const fileInput = document.getElementById('resume-upload');

  dropArea.addEventListener('click', () => fileInput.click());
  dropArea.addEventListener('dragover', (e) => { e.preventDefault(); dropArea.classList.add('drag-over'); });
  dropArea.addEventListener('dragleave', () => dropArea.classList.remove('drag-over'));
  dropArea.addEventListener('drop', (e) => {
    e.preventDefault();
    dropArea.classList.remove('drag-over');
    if (e.dataTransfer.files[0]) processPdfResumeFile(e.dataTransfer.files[0]);
  });
  fileInput.addEventListener('change', (e) => {
    if (e.target.files[0]) processPdfResumeFile(e.target.files[0]);
  });
}

async function handleSyncSelfProfile() {
  const syncBtn = document.getElementById('sync-self-profile-btn');
  const origHtml = syncBtn ? syncBtn.innerHTML : '';
  if (syncBtn) {
    syncBtn.disabled = true;
    syncBtn.innerHTML = '<span class="spinner" style="width:10px;height:10px;border-width:1.5px;margin-right:3px;"></span><span>Syncing...</span>';
  }

  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const currentTab = tabs[0];
    if (!currentTab?.url || !currentTab.url.includes('linkedin.com/in/')) {
      showStatusBanner('self-sync-status', 'Please open your own LinkedIn profile in Chrome and click Sync.', 'error');
      return;
    }

    const res = await sendToBackground({ action: 'scrapeProfile' });
    if (!res || (!res.name && !res.headline && !res.currentTitle)) {
      showStatusBanner('self-sync-status', 'Unable to read profile. Please refresh your LinkedIn profile tab.', 'error');
      return;
    }

    // Mark as user's own profile and link
    res.isOwnProfile = true;
    res.connectionStatus = 'self';

    // 1. Full Name
    if (res.name) {
      const nameInput = document.getElementById('user-name');
      if (nameInput) nameInput.value = res.name;
    }

    // 2. Professional Headline & Bio
    let fullBio = '';
    const h = (res.headline || '').trim();
    const a = (res.about || '').trim();
    if (h && a) {
      if (a.toLowerCase().includes(h.toLowerCase())) {
        fullBio = a;
      } else {
        fullBio = `${h}\n\n${a}`;
      }
    } else {
      fullBio = h || a || '';
    }
    if (!fullBio && res.currentTitle) {
      fullBio = res.currentCompany ? `${res.currentTitle} at ${res.currentCompany}` : res.currentTitle;
    }
    if (fullBio) {
      const bioInput = document.getElementById('user-bio');
      if (bioInput) bioInput.value = fullBio;
    }

    // 3. LinkedIn Profile URL
    const targetUrl = res.profileUrl || currentTab.url.split('?')[0];
    if (targetUrl) {
      const urlInput = document.getElementById('user-linkedin-url');
      if (urlInput) urlInput.value = targetUrl;
      const linkEl = document.getElementById('open-user-linkedin-link');
      if (linkEl) {
        linkEl.href = targetUrl;
        linkEl.classList.remove('hidden');
      }
    }

    // 4. Resume Link (from LinkedIn if present, else leave empty)
    const resumeInput = document.getElementById('resume-link');
    if (resumeInput) {
      if (res.resumeLink) {
        resumeInput.value = res.resumeLink;
      } else {
        resumeInput.value = '';
      }
    }

    await new Promise(r => chrome.storage.local.set({
      userName: document.getElementById('user-name')?.value.trim() || res.name || '',
      userBio: document.getElementById('user-bio')?.value.trim() || fullBio || '',
      userLinkedinUrl: document.getElementById('user-linkedin-url')?.value.trim() || targetUrl,
      resumeLink: document.getElementById('resume-link')?.value.trim() || '',
      selfProfileData: res
    }, r));

    showStatusBanner('self-sync-status', 'Profile, headline, and links synced from your LinkedIn profile!', 'success');
  } catch (err) {
    showStatusBanner('self-sync-status', err.message || 'Sync failed.', 'error');
  } finally {
    if (syncBtn) {
      syncBtn.disabled = false;
      syncBtn.innerHTML = origHtml;
    }
  }
}

async function checkProfileSyncNotice() {
  const stored = await new Promise(r => chrome.storage.local.get(['pendingProfileUpdate'], r));
  const dot = document.getElementById('profile-dot');
  if (stored.pendingProfileUpdate && stored.pendingProfileUpdate.diffs?.length > 0) {
    dot.classList.remove('hidden');
  } else {
    dot.classList.add('hidden');
  }
}

async function renderProfileModalData() {
  const s = await loadStoredSettings();
  const bioInput = document.getElementById('user-bio');
  const nameInput = document.getElementById('user-name');
  const urlInput = document.getElementById('user-linkedin-url');
  const resumeInput = document.getElementById('resume-link');

  if (s.userName && nameInput) nameInput.value = s.userName;
  if (s.userBio && bioInput) bioInput.value = s.userBio;
  if (s.userLinkedinUrl && urlInput) {
    urlInput.value = s.userLinkedinUrl;
    const linkEl = document.getElementById('open-user-linkedin-link');
    if (linkEl) {
      linkEl.href = s.userLinkedinUrl;
      linkEl.classList.remove('hidden');
    }
  }
  if (s.resumeLink && !s.resumeLink.includes('linkedin.com') && resumeInput) {
    resumeInput.value = s.resumeLink;
  } else if (resumeInput) {
    resumeInput.value = '';
  }

  // Auto-fill from candidate profile ONLY if candidate is the user's OWN profile
  const candidate = (currentProfile && (currentProfile.isOwnProfile || currentProfile.connectionStatus === 'self'))
    ? currentProfile
    : (s.selfProfileData || null);

  if (candidate) {
    const candH = (candidate.headline || '').trim();
    const candA = (candidate.about || '').trim();
    let candBio = (candH && candA)
      ? (candA.toLowerCase().includes(candH.toLowerCase()) ? candA : `${candH}\n\n${candA}`)
      : (candH || candA || '');
    if (!candBio && candidate.currentTitle) {
      candBio = candidate.currentCompany ? `${candidate.currentTitle} at ${candidate.currentCompany}` : candidate.currentTitle;
    }

    // Always overwrite from own profile data (source of truth)
    if (candBio && bioInput) {
      bioInput.value = candBio;
      chrome.storage.local.set({ userBio: candBio });
    }
    if (candidate.name && nameInput) {
      nameInput.value = candidate.name;
      chrome.storage.local.set({ userName: candidate.name });
    }
    if (candidate.profileUrl && urlInput) {
      urlInput.value = candidate.profileUrl;
      chrome.storage.local.set({ userLinkedinUrl: candidate.profileUrl });
      const linkEl = document.getElementById('open-user-linkedin-link');
      if (linkEl) {
        linkEl.href = candidate.profileUrl;
        linkEl.classList.remove('hidden');
      }
    }
  } else if (bioInput && !bioInput.value) {
    const defaultUser = {
      userName: 'VANSH KUMAR SINGH',
      userLinkedinUrl: 'https://www.linkedin.com/in/vansh-kumar-singh-711924204/',
      userBio: '🌌 Google DeepMind - GSoC \'25 | 🏆 8x Hackathon Champion | ☁️ 2x AWS | 🎓 B.Tech (Hons) CSE w/s in IoT & Intelligent Systems \'26 | 💡 Holder of 6 Patents\n\nI am a passionate tech enthusiast contributed to Google DeepMind as a Google Summer of Code (GSoC) 2025 Contributor. My work focuses on cutting-edge projects involving Artificial Intelligence (AI), Large Language Models (LLM), and Retrieval-Augmented Generation (RAG).Completed B.Tech in IoT & Intelligent Systems (2026), I have hands-on experience in AI-driven projects, custom ROM development, and open-source contributions. As an 8x Hackathon Champion and holder of 6 patents, I am dedicated to leveraging technology to solve complex challenges.'
    };
    bioInput.value = defaultUser.userBio;
    if (nameInput && !nameInput.value) nameInput.value = defaultUser.userName;
    if (urlInput && !urlInput.value) {
      urlInput.value = defaultUser.userLinkedinUrl;
      const linkEl = document.getElementById('open-user-linkedin-link');
      if (linkEl) {
        linkEl.href = defaultUser.userLinkedinUrl;
        linkEl.classList.remove('hidden');
      }
    }
    chrome.storage.local.set(defaultUser);
  }

  if (s.resumeJson) {
    renderStructuredResumeFields(s.resumeJson);
  }

  // Check pending diffs
  const stored = await new Promise(r => chrome.storage.local.get(['pendingProfileUpdate'], r));
  const diffCard = document.getElementById('diff-alert-card');
  const diffList = document.getElementById('diff-items-list');

  if (stored.pendingProfileUpdate && stored.pendingProfileUpdate.diffs?.length > 0) {
    diffList.innerHTML = '';
    stored.pendingProfileUpdate.diffs.forEach(diff => {
      const row = document.createElement('div');
      row.className = 'diff-item-row';
      row.innerHTML = `<span class="diff-item-tag">${esc(diff.label)}:</span> <span class="diff-item-val">${esc(diff.newVal)}</span>`;
      diffList.appendChild(row);
    });
    diffCard.classList.remove('hidden');
  } else {
    diffCard.classList.add('hidden');
  }
}

async function handleApproveDiff() {
  const stored = await new Promise(r => chrome.storage.local.get(['pendingProfileUpdate', 'resumeJson'], r));
  if (!stored.pendingProfileUpdate) return;

  const update = stored.pendingProfileUpdate;
  const newProfile = update.newProfile;

  const nh = (newProfile.headline || '').trim();
  const na = (newProfile.about || '').trim();
  let approvedBio = (nh && na) ? (na.includes(nh) ? na : `${nh}\n\n${na}`) : (nh || na || document.getElementById('user-bio').value);

  const payload = {
    userName: newProfile.name || document.getElementById('user-name').value,
    userBio: approvedBio,
    savedProfileHash: update.newHash,
    pendingProfileUpdate: null
  };
  if (newProfile.profileUrl) {
    payload.userLinkedinUrl = newProfile.profileUrl;
  }

  await new Promise(r => chrome.storage.local.set(payload, r));
  chrome.action.setBadgeText({ text: '' });
  document.getElementById('profile-dot').classList.add('hidden');
  document.getElementById('diff-alert-card').classList.add('hidden');
  document.getElementById('user-name').value = payload.userName;
  document.getElementById('user-bio').value = payload.userBio;
  if (newProfile.profileUrl && document.getElementById('user-linkedin-url')) {
    document.getElementById('user-linkedin-url').value = newProfile.profileUrl;
    const linkEl = document.getElementById('open-user-linkedin-link');
    if (linkEl) {
      linkEl.href = newProfile.profileUrl;
      linkEl.classList.remove('hidden');
    }
  }
  showStatusBanner('profile-save-status', 'Profile updates approved & synced!', 'success');
}

async function handleRejectDiff() {
  await new Promise(r => chrome.storage.local.set({ pendingProfileUpdate: null }, r));
  chrome.action.setBadgeText({ text: '' });
  document.getElementById('profile-dot').classList.add('hidden');
  document.getElementById('diff-alert-card').classList.add('hidden');
}

async function handleSaveProfile() {
  const userLinkedinUrl = (document.getElementById('user-linkedin-url')?.value || '').trim();
  const userName = document.getElementById('user-name').value.trim();
  const userBio = document.getElementById('user-bio').value.trim();
  const resumeLink = document.getElementById('resume-link').value.trim();
  const rawJsonText = document.getElementById('raw-json-editor').value.trim();

  let parsedJson = null;
  if (rawJsonText) {
    try { parsedJson = JSON.parse(rawJsonText); } catch (_) { }
  }

  const payload = { userLinkedinUrl, userName, userBio, resumeLink };
  if (parsedJson) payload.resumeJson = parsedJson;
  if (pendingResume) {
    payload.resumeBase64 = pendingResume.base64;
    payload.resumeFileName = pendingResume.fileName;
    pendingResume = null;
  }

  await new Promise(r => chrome.storage.local.set(payload, r));
  showStatusBanner('profile-save-status', 'Profile saved successfully.', 'success');
}

// ─── Client-side PDF Processing ───────────────────────────────────────────────
async function processPdfResumeFile(file) {
  const statusEl = document.getElementById('resume-status');
  const fileLabel = document.getElementById('file-label');
  const dropArea = document.getElementById('file-upload-area');

  if (file.type !== 'application/pdf') {
    statusEl.textContent = 'Please select a valid PDF file.';
    statusEl.className = 'resume-status error';
    statusEl.classList.remove('hidden');
    return;
  }

  statusEl.textContent = 'Extracting digital text into structured JSON...';
  statusEl.className = 'resume-status pending';
  statusEl.classList.remove('hidden');

  try {
    const arrayBuffer = await file.arrayBuffer();
    const resumeJson = await PdfResumeParser.parsePdf(arrayBuffer);

    if (resumeJson.name && !document.getElementById('user-name').value) {
      document.getElementById('user-name').value = resumeJson.name;
    }
    if (resumeJson.summary && !document.getElementById('user-bio').value) {
      document.getElementById('user-bio').value = resumeJson.summary;
    }

    renderStructuredResumeFields(resumeJson);

    // Also read base64 for complete compatibility with Ark Abroad standard
    const reader = new FileReader();
    reader.onload = (e) => {
      const base64 = e.target.result.split(',')[1];
      pendingResume = { base64, fileName: file.name };
      chrome.storage.local.set({ resumeBase64: base64, resumeFileName: file.name });
    };
    reader.readAsDataURL(file);

    await new Promise(r => chrome.storage.local.set({ resumeJson, resumeFileName: file.name }, r));

    fileLabel.textContent = file.name;
    dropArea.classList.add('has-file');
    statusEl.textContent = `Extracted ${resumeJson.experience.length} roles and ${resumeJson.skills.length} skills!`;
    statusEl.className = 'resume-status success';
  } catch (err) {
    statusEl.textContent = err.message || 'Error parsing PDF text.';
    statusEl.className = 'resume-status error';
  }
}

function renderStructuredResumeFields(resumeJson) {
  const section = document.getElementById('resume-json-section');
  const fields = document.getElementById('parsed-fields');
  const rawEditor = document.getElementById('raw-json-editor');

  fields.innerHTML = '';
  section.classList.remove('hidden');
  rawEditor.value = JSON.stringify(resumeJson, null, 2);

  if (resumeJson.experience?.length) {
    resumeJson.experience.slice(0, 3).forEach(exp => {
      const item = document.createElement('div');
      item.className = 'parsed-item';
      item.innerHTML = `<strong>${esc(exp.title || 'Role')}</strong>${exp.company ? ` at ${esc(exp.company)}` : ''} <span style="color:var(--text-3)">${esc(exp.duration || '')}</span>`;
      fields.appendChild(item);
    });
  }

  if (resumeJson.skills?.length) {
    const skillItem = document.createElement('div');
    skillItem.className = 'parsed-item';
    skillItem.innerHTML = `<strong>Skills:</strong> ${esc(resumeJson.skills.slice(0, 8).join(', '))}`;
    fields.appendChild(skillItem);
  }
}

// ─── Settings Modal & Theme Selection ─────────────────────────────────────────
let currentTheme = 'pastel';
let currentEngineMode = 'free';

function updateHeaderStatusBadge(engineMode) {
  const badge = document.getElementById('engine-status-badge');
  if (!badge) return;
  if (engineMode === 'claude') {
    badge.textContent = 'Claude AI';
    badge.className = 'engine-status-badge mode-claude';
  } else if (engineMode === 'web_llm') {
    badge.textContent = 'WebLLM';
    badge.className = 'engine-status-badge mode-free';
  } else {
    badge.textContent = 'Free AI';
    badge.className = 'engine-status-badge mode-free';
  }
}

function updateEngineSettingsVisibility(engineMode) {
  const isNeuralEngine = (engineMode === 'web_llm' || engineMode === 'claude');
  const promptInputWrap = document.getElementById('persona-input-wrap');
  const freeNotice = document.getElementById('free-mode-custom-notice');
  const claudeBox = document.getElementById('claude-config-box');
  const addCustomGoalBtn = document.getElementById('add-custom-goal-btn');
  const promptRow = document.getElementById('prompt-input-row');

  // In Free Local AI: hide front prompt input row (generation is triggered instantly by goal buttons)
  if (promptRow) {
    promptRow.classList.toggle('hidden', !isNeuralEngine);
    syncPopupHeight(false);
  }

  if (claudeBox) claudeBox.classList.toggle('hidden', engineMode !== 'claude');
  if (promptInputWrap) promptInputWrap.classList.toggle('hidden', !isNeuralEngine);
  if (freeNotice) freeNotice.classList.toggle('hidden', isNeuralEngine);
  if (addCustomGoalBtn) addCustomGoalBtn.classList.toggle('hidden', !isNeuralEngine);
}

let autoSaveTimer = null;
function scheduleAutoSave() {
  clearTimeout(autoSaveTimer);
  autoSaveTimer = setTimeout(() => {
    autoSaveSettings();
  }, 350);
}

async function autoSaveSettings() {
  const engineMode = currentEngineMode || 'free';
  const appTheme = currentTheme || 'pastel';

  const activationMode = document.getElementById('activation-mode')?.value || 'click';
  const customPrompt = (document.getElementById('custom-prompt')?.value || '').trim();
  const userApiKey = (document.getElementById('api-key')?.value || '').trim();

  applyTheme(appTheme);
  updateHeaderStatusBadge(engineMode);
  updateEngineSettingsVisibility(engineMode);

  await new Promise(r => chrome.storage.local.set({
    engineMode,
    appTheme,
    activationMode,
    customPrompt,
    userApiKey,
    goalsConfig,
    activeGoalId
  }, r));

  renderFrontGoals();
}

function initSettingsEvents() {
  document.getElementById('validate-btn')?.addEventListener('click', handleValidateApiKey);
  document.getElementById('api-key')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleValidateApiKey();
  });
  document.getElementById('api-key')?.addEventListener('input', scheduleAutoSave);
  document.getElementById('custom-prompt')?.addEventListener('input', scheduleAutoSave);
  document.getElementById('activation-mode')?.addEventListener('change', autoSaveSettings);

  // Activation mode segmented group
  const activationGroup = document.getElementById('activation-mode-group');
  if (activationGroup) {
    activationGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('.activation-card-btn');
      if (!btn) return;
      activationGroup.querySelectorAll('.activation-card-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const val = btn.dataset.value || btn.dataset.mode;
      const hiddenInput = document.getElementById('activation-mode');
      if (hiddenInput && val) {
        hiddenInput.value = val;
      }
      autoSaveSettings();
    });
  }

  const addCustomGoalBtn = document.getElementById('add-custom-goal-btn');
  if (addCustomGoalBtn) {
    addCustomGoalBtn.addEventListener('click', handleAddCustomGoal);
  }

  // Theme button group
  const themeGroup = document.getElementById('theme-btn-group');
  if (themeGroup) {
    themeGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('.theme-btn');
      if (!btn) return;
      themeGroup.querySelectorAll('.theme-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentTheme = btn.dataset.theme;
      applyTheme(currentTheme);
      autoSaveSettings();
    });
  }

  // Engine card buttons
  const engineGroup = document.getElementById('engine-btn-group');
  if (engineGroup) {
    engineGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('.engine-card-btn');
      if (!btn) return;
      engineGroup.querySelectorAll('.engine-card-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentEngineMode = btn.dataset.engine;
      updateEngineSettingsVisibility(currentEngineMode);
      updateHeaderStatusBadge(currentEngineMode);
      autoSaveSettings();
    });
  }

  // SaaS Auth demo buttons
  document.getElementById('sign-in-linkedin-btn')?.addEventListener('click', () => {
    const email = 'linkedin-user@hubloop.ai';
    document.getElementById('demo-user-name').textContent = email;
    chrome.storage.local.set({ demoUserName: email });
    showStatusBanner('settings-save-status', 'Connected via LinkedIn auth.', 'success');
  });

  document.getElementById('sign-in-google-btn')?.addEventListener('click', () => {
    const email = 'google-user@hubloop.ai';
    document.getElementById('demo-user-name').textContent = email;
    chrome.storage.local.set({ demoUserName: email });
    showStatusBanner('settings-save-status', 'Connected via Google auth.', 'success');
  });

  document.getElementById('logout-btn')?.addEventListener('click', () => {
    const email = 'guest@hubloop.ai';
    document.getElementById('demo-user-name').textContent = email;
    chrome.storage.local.set({ demoUserName: email });
    showStatusBanner('settings-save-status', 'Logged out.', 'success');
  });
}

function applyTheme(themeName) {
  document.documentElement.setAttribute('data-theme', themeName);
  chrome.storage.local.set({ appTheme: themeName });
}

async function handleValidateApiKey() {
  const apiKey = (document.getElementById('api-key')?.value || '').trim();
  const el = document.getElementById('key-validation-status');
  if (!apiKey) {
    el.textContent = 'Please enter an Anthropic API key to test.';
    el.className = 'key-validation-status invalid';
    el.classList.remove('hidden');
    return;
  }

  const btn = document.getElementById('validate-btn');
  btn.textContent = 'Testing...';
  btn.disabled = true;

  const result = await new Promise(resolve => {
    chrome.runtime.sendMessage({ type: 'TEST_API_KEY', payload: { apiKey } }, resolve);
  });

  btn.textContent = 'Test Key';
  btn.disabled = false;
  el.classList.remove('hidden');

  if (result && result.valid) {
    el.textContent = 'Key verified. Claude AI connected!';
    el.className = 'key-validation-status valid';
    await new Promise(r => chrome.storage.local.set({ userApiKey: apiKey }, r));
    updateHeaderStatusBadge('claude');
  } else {
    el.textContent = `Invalid: ${result?.reason || 'Key did not work'}`;
    el.className = 'key-validation-status invalid';
  }
}

// ─── Recent Contacts Rendering ────────────────────────────────────────────────
async function renderRecentContacts() {
  const contacts = await Cache.getContacts();
  const listEl = document.getElementById('recent-list');
  const emptyEl = document.getElementById('no-recent');
  listEl.innerHTML = '';

  if (contacts.length === 0) {
    emptyEl.classList.remove('hidden');
    return;
  }

  emptyEl.classList.add('hidden');
  contacts.forEach((c, i) => listEl.appendChild(buildContactCard(c, i)));
}

function buildContactCard(contact, idx) {
  const card = document.createElement('div');
  card.className = 'contact-card';
  const date = contact.timestamp ? new Date(contact.timestamp).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'Recently';
  const preview = (contact.message || '').substring(0, 110) + ((contact.message || '').length > 110 ? '...' : '');

  card.innerHTML = `
    <div class="contact-header">
      <div class="contact-info">
        <div class="contact-name">${esc(contact.name || 'Unknown')}</div>
        <div class="contact-meta">${esc(contact.headline || contact.company || '')}</div>
      </div>
      <div class="contact-date">${esc(date)}</div>
    </div>
    <div class="contact-message-preview" id="prev-${idx}">${esc(preview)}</div>
    <div class="contact-message-full hidden" id="full-${idx}">${esc(contact.message || '')}</div>
    <div class="contact-actions">
      <button class="btn-link" id="expand-${idx}">Show full message</button>
      <button class="btn-copy-history" id="copy-c-${idx}" title="Copy to clipboard" aria-label="Copy to clipboard">
        <svg class="copy-svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
        <svg class="check-svg hidden" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg>
        <span class="copy-label">Copy</span>
      </button>
    </div>`;

  card.querySelector(`#expand-${idx}`).addEventListener('click', () => {
    const isHidden = card.querySelector(`#full-${idx}`).classList.contains('hidden');
    card.querySelector(`#prev-${idx}`).classList.toggle('hidden', isHidden);
    card.querySelector(`#full-${idx}`).classList.toggle('hidden', !isHidden);
    card.querySelector(`#expand-${idx}`).textContent = isHidden ? 'Show less' : 'Show full message';
  });

  card.querySelector(`#copy-c-${idx}`).addEventListener('click', async () => {
    await navigator.clipboard.writeText(contact.message || '').catch(() => { });
    const btn = card.querySelector(`#copy-c-${idx}`);
    const copySvg = btn.querySelector('.copy-svg');
    const checkSvg = btn.querySelector('.check-svg');
    const label = btn.querySelector('.copy-label');

    btn.classList.add('copied');
    if (copySvg) copySvg.classList.add('hidden');
    if (checkSvg) checkSvg.classList.remove('hidden');
    if (label) label.textContent = 'Copied!';

    setTimeout(() => {
      btn.classList.remove('copied');
      if (copySvg) copySvg.classList.remove('hidden');
      if (checkSvg) checkSvg.classList.add('hidden');
      if (label) label.textContent = 'Copy';
    }, 1800);
  });

  return card;
}

// ─── UI Helpers & Stream Writing Animation ──────────────────────────────────
let streamInterval = null;

function renderMessage(text) {
  const section = document.getElementById('message-section');
  const textarea = document.getElementById('generated-message');
  const charCount = document.getElementById('char-count');
  const cleanText = AiEngine.sanitizeOutreach(text);

  // Clear any existing stream timer
  if (streamInterval) {
    clearInterval(streamInterval);
    streamInterval = null;
  }

  // Ensure loader is completely stopped and hidden before showing message section
  stopLoaderAnimation();

  section.classList.remove('hidden');
  section.classList.remove('message-card-enter');
  // Trigger DOM reflow so enter animation fires reliably
  void section.offsetWidth;
  section.classList.add('message-card-enter');
  document.body.classList.add('has-message');
  document.documentElement.classList.add('has-message');
  syncPopupHeight(false);

  // Animated streaming typewriter effect for all modes
  textarea.value = '';
  charCount.textContent = '0 chars';

  const totalLength = cleanText.length;
  let currentIndex = 0;

  // Dynamically calculate chunk size so total typing animation runs smoothly in ~450ms-650ms
  const stepMs = 16;
  const targetDuration = Math.min(650, Math.max(380, totalLength * 2.2));
  const totalSteps = Math.max(1, Math.floor(targetDuration / stepMs));
  const charsPerStep = Math.max(1, Math.ceil(totalLength / totalSteps));

  streamInterval = setInterval(() => {
    currentIndex = Math.min(totalLength, currentIndex + charsPerStep);
    textarea.value = cleanText.slice(0, currentIndex);
    charCount.textContent = `${currentIndex} chars`;
    textarea.scrollTop = textarea.scrollHeight;

    if (currentIndex >= totalLength) {
      clearInterval(streamInterval);
      streamInterval = null;
      textarea.value = cleanText;
      charCount.textContent = `${totalLength} chars`;
    }
  }, stepMs);

  // If user focuses or types into the textarea or clicks copy, instantly complete stream
  const finishInstantly = () => {
    if (streamInterval) {
      clearInterval(streamInterval);
      streamInterval = null;
      textarea.value = cleanText;
      charCount.textContent = `${totalLength} chars`;
    }
  };

  textarea.addEventListener('focus', finishInstantly, { once: true });
  textarea.addEventListener('keydown', finishInstantly, { once: true });
}

function hideMessage() {
  if (streamInterval) {
    clearInterval(streamInterval);
    streamInterval = null;
  }
  const section = document.getElementById('message-section');
  section.classList.add('hidden');
  section.classList.remove('message-card-enter');
  document.body.classList.remove('has-message');
  document.documentElement.classList.remove('has-message');
  syncPopupHeight(false);
}

function updateCharCount() {
  const len = document.getElementById('generated-message').value.length;
  document.getElementById('char-count').textContent = `${len} chars`;
}

async function handleCopy() {
  const textarea = document.getElementById('generated-message');
  if (streamInterval) {
    clearInterval(streamInterval);
    streamInterval = null;
  }
  const text = textarea ? textarea.value : '';
  if (!text) return;

  try {
    await navigator.clipboard.writeText(text);
  } catch (_) {
    textarea.select();
    document.execCommand('copy');
  }

  const btn = document.getElementById('copy-btn');
  if (btn) {
    const copySvg = btn.querySelector('.copy-svg');
    const checkSvg = btn.querySelector('.check-svg');
    const textSpan = btn.querySelector('#copy-btn-text');
    const tooltip = btn.querySelector('.copy-tooltip');

    btn.classList.add('copied');
    btn.title = 'Copied!';
    if (copySvg) copySvg.classList.add('hidden');
    if (checkSvg) checkSvg.classList.remove('hidden');
    if (textSpan) textSpan.textContent = 'Copied!';
    if (tooltip) tooltip.textContent = 'Copied!';

    setTimeout(() => {
      btn.classList.remove('copied');
      btn.title = 'Copy to clipboard';
      if (copySvg) copySvg.classList.remove('hidden');
      if (checkSvg) checkSvg.classList.add('hidden');
      if (textSpan) textSpan.textContent = 'Copy';
      if (tooltip) tooltip.textContent = 'Copy to clipboard';
    }, 1800);
  }
}

function showCurrentStatus(msg, type = '') {
  const el = document.getElementById('status-message');
  el.textContent = msg;
  el.className = `status-bar${type ? ' status-' + type : ''}`;
  el.classList.remove('hidden');
}

function clearCurrentStatus() {
  const el = document.getElementById('status-message');
  el.classList.add('hidden');
  el.textContent = '';
}

function showStatusBanner(elementId, msg, type = '') {
  const el = document.getElementById(elementId);
  el.textContent = msg;
  el.className = `status-bar${type ? ' status-' + type : ''}`;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 2800);
}

function sendToBackground(msg) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(msg, (response) => {
      if (chrome.runtime.lastError) { reject(new Error(chrome.runtime.lastError.message)); return; }
      if (!response) { reject(new Error('No response from background service.')); return; }
      if (!response.success && response.error) { reject(new Error(response.error)); return; }
      if (response.data !== undefined) { resolve(response.data); return; }
      if (response.generatedMessage !== undefined) { resolve(response.generatedMessage); return; }
      resolve(response);
    });
  });
}

async function loadStoredState() {
  const s = await loadStoredSettings();
  if (s.appTheme) {
    currentTheme = s.appTheme;
    applyTheme(s.appTheme);
    document.querySelectorAll('.theme-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.theme === s.appTheme);
    });
  }

  currentEngineMode = s.engineMode || 'free';
  updateHeaderStatusBadge(currentEngineMode);
  updateEngineSettingsVisibility(currentEngineMode);

  document.querySelectorAll('.engine-card-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.engine === currentEngineMode);
  });

  if (s.userApiKey && document.getElementById('api-key')) {
    document.getElementById('api-key').value = s.userApiKey;
  }
  const activationMode = s.activationMode || 'click';
  if (document.getElementById('activation-mode')) {
    document.getElementById('activation-mode').value = activationMode;
  }
  document.querySelectorAll('#activation-mode-group .activation-card-btn').forEach(b => {
    const val = b.dataset.value || b.dataset.mode;
    b.classList.toggle('active', val === activationMode);
  });
  if (s.customPrompt) document.getElementById('custom-prompt').value = s.customPrompt;
  if (s.userName) document.getElementById('user-name').value = s.userName;
  if (s.userBio) document.getElementById('user-bio').value = s.userBio;
  if (!s.userBio && s.selfProfileData) {
    const candH = (s.selfProfileData.headline || '').trim();
    const candA = (s.selfProfileData.about || '').trim();
    let candBio = (candH && candA)
      ? (candA.toLowerCase().includes(candH.toLowerCase()) ? candA : `${candH}\n\n${candA}`)
      : (candH || candA || '');
    if (!candBio && s.selfProfileData.currentTitle) {
      candBio = s.selfProfileData.currentCompany ? `${s.selfProfileData.currentTitle} at ${s.selfProfileData.currentCompany}` : s.selfProfileData.currentTitle;
    }
    if (candBio && document.getElementById('user-bio')) {
      document.getElementById('user-bio').value = candBio;
      chrome.storage.local.set({ userBio: candBio });
    }
  } else if (!s.userBio && !s.selfProfileData) {
    const defaultUser = {
      userName: 'VANSH KUMAR SINGH',
      userLinkedinUrl: 'https://www.linkedin.com/in/vansh-kumar-singh-711924204/',
      userBio: '🌌 Google DeepMind - GSoC \'25 | 🏆 8x Hackathon Champion | ☁️ 2x AWS | 🎓 B.Tech (Hons) CSE w/s in IoT & Intelligent Systems \'26 | 💡 Holder of 6 Patents\n\nI am a passionate tech enthusiast contributed to Google DeepMind as a Google Summer of Code (GSoC) 2025 Contributor. My work focuses on cutting-edge projects involving Artificial Intelligence (AI), Large Language Models (LLM), and Retrieval-Augmented Generation (RAG).Completed B.Tech in IoT & Intelligent Systems (2026), I have hands-on experience in AI-driven projects, custom ROM development, and open-source contributions. As an 8x Hackathon Champion and holder of 6 patents, I am dedicated to leveraging technology to solve complex challenges.'
    };
    if (document.getElementById('user-bio')) {
      document.getElementById('user-bio').value = defaultUser.userBio;
    }
    if (!s.userName && document.getElementById('user-name')) {
      document.getElementById('user-name').value = defaultUser.userName;
    }
    if (!s.userLinkedinUrl) {
      const urlInput = document.getElementById('user-linkedin-url');
      if (urlInput) urlInput.value = defaultUser.userLinkedinUrl;
      const linkEl = document.getElementById('open-user-linkedin-link');
      if (linkEl) {
        linkEl.href = defaultUser.userLinkedinUrl;
        linkEl.classList.remove('hidden');
      }
    }
    chrome.storage.local.set(defaultUser);
  }
  if (!s.userName && s.selfProfileData?.name && document.getElementById('user-name')) {
    document.getElementById('user-name').value = s.selfProfileData.name;
    chrome.storage.local.set({ userName: s.selfProfileData.name });
  }
  if (s.userLinkedinUrl) {
    const urlInput = document.getElementById('user-linkedin-url');
    if (urlInput) urlInput.value = s.userLinkedinUrl;
    const linkEl = document.getElementById('open-user-linkedin-link');
    if (linkEl) {
      linkEl.href = s.userLinkedinUrl;
      linkEl.classList.remove('hidden');
    }
  } else if (s.selfProfileData?.profileUrl) {
    const urlInput = document.getElementById('user-linkedin-url');
    if (urlInput) urlInput.value = s.selfProfileData.profileUrl;
    const linkEl = document.getElementById('open-user-linkedin-link');
    if (linkEl) {
      linkEl.href = s.selfProfileData.profileUrl;
      linkEl.classList.remove('hidden');
    }
    chrome.storage.local.set({ userLinkedinUrl: s.selfProfileData.profileUrl });
  }
  if (s.resumeLink && !s.resumeLink.includes('linkedin.com')) {
    if (document.getElementById('resume-link')) document.getElementById('resume-link').value = s.resumeLink;
  } else {
    chrome.storage.local.remove('resumeLink');
    if (document.getElementById('resume-link')) document.getElementById('resume-link').value = '';
  }

  if (s.demoUserName && document.getElementById('demo-user-name')) {
    document.getElementById('demo-user-name').textContent = s.demoUserName;
  }

  const storedGoals = await new Promise(r => chrome.storage.local.get(['goalsConfig', 'activeGoalId'], r));
  if (storedGoals.goalsConfig && Array.isArray(storedGoals.goalsConfig.defaults)) {
    // Preserve default goal objects while restoring enabled states
    DEFAULT_GOALS.forEach(defGoal => {
      const match = storedGoals.goalsConfig.defaults.find(g => g.id === defGoal.id);
      if (match) {
        defGoal.enabled = match.enabled !== false;
      }
    });
    goalsConfig.defaults = JSON.parse(JSON.stringify(DEFAULT_GOALS));
    goalsConfig.custom = Array.isArray(storedGoals.goalsConfig.custom) ? storedGoals.goalsConfig.custom : [];
  }
  if (storedGoals.activeGoalId) {
    activeGoalId = storedGoals.activeGoalId;
  }

  renderFrontGoals();
  renderGoalsManager();
}

function loadStoredSettings() {
  return new Promise(resolve => {
    chrome.storage.local.get([
      'appTheme', 'engineMode', 'activationMode', 'customPrompt',
      'userApiKey', 'licenseKey', 'userLinkedinUrl', 'userName', 'userBio', 'resumeLink', 'resumeJson', 'resumeBase64', 'resumeFileName',
      'savedProfileHash', 'selfProfileData', 'demoUserName'
    ], resolve);
  });
}

function esc(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
