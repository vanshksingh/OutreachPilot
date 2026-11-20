'use strict';

/**
 * Hubloop Outreach AI - Popup Controller
 * Manages outreach generation, profile sync approval, resume review, and extension settings.
 */

let currentProfile = null;
let isGenerating = false;
let lastQuickInputs = null;
let currentQuickDraft = '';
let isUpgradingDeep = false;
let loaderInterval = null;
let selectedTone = 'Neutral';
let recommendedTone = 'Neutral';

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

// ─── Boot ─────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
  initModals();
  initGoalRow();
  initToneSelector();
  initPromptInputRow();
  initProfileEvents();
  initSettingsEvents();
  initMainActions();
  await loadStoredState();
  await checkProfileSyncNotice();
  await checkCurrentPageAndAutoActivate();
  syncPopupHeight(false);
});

// ─── Dynamic Window Height Resizing ───────────────────────────────────────────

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
        const targetH = Math.min(600, Math.max(90, naturalH));
        document.documentElement.style.height = `${targetH}px`;
        document.body.style.height = `${targetH}px`;
      }
    });
  }
}

// ─── Modals (Recent, Profile, Settings) ────────────────────────────────────────

function initModals() {
  const recentModal = document.getElementById('recent-modal');
  const profileModal = document.getElementById('profile-modal');
  const settingsModal = document.getElementById('settings-modal');

  function clearModalClasses() {
    document.body.classList.remove('modal-open', 'view-recent', 'view-profile', 'view-settings');
    document.documentElement.classList.remove('modal-open', 'view-recent', 'view-profile', 'view-settings');
  }

  document.getElementById('recent-toggle-btn')?.addEventListener('click', () => {
    clearModalClasses();
    document.body.classList.add('modal-open', 'view-recent');
    document.documentElement.classList.add('modal-open', 'view-recent');
    recentModal?.classList.remove('hidden');
    syncPopupHeight(true);
    renderRecentContacts();
  });

  document.getElementById('close-recent-modal')?.addEventListener('click', () => {
    recentModal?.classList.add('hidden');
    clearModalClasses();
    syncPopupHeight(false);
  });

  document.getElementById('profile-toggle-btn')?.addEventListener('click', () => {
    clearModalClasses();
    document.body.classList.add('modal-open', 'view-profile');
    document.documentElement.classList.add('modal-open', 'view-profile');
    profileModal?.classList.remove('hidden');
    syncPopupHeight(true);
    renderProfileModalData();
  });

  document.getElementById('close-profile-modal')?.addEventListener('click', () => {
    profileModal?.classList.add('hidden');
    clearModalClasses();
    syncPopupHeight(false);
  });

  document.getElementById('settings-toggle-btn')?.addEventListener('click', () => {
    clearModalClasses();
    document.body.classList.add('modal-open', 'view-settings');
    document.documentElement.classList.add('modal-open', 'view-settings');
    settingsModal?.classList.remove('hidden');
    syncPopupHeight(true);
    renderGoalsManager();
  });

  document.getElementById('close-settings-modal')?.addEventListener('click', () => {
    settingsModal?.classList.add('hidden');
    clearModalClasses();
    syncPopupHeight(false);
  });

  document.getElementById('clear-recent-btn')?.addEventListener('click', async () => {
    await Cache.clearContacts();
    renderRecentContacts();
  });
}

// ─── Goal Modes System ────────────────────────────────────────────────────────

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
    toggle?.addEventListener('change', () => {
      goal.enabled = toggle.checked;
      saveGoalsConfig();
      renderFrontGoals();
    });

    listEl.appendChild(card);
  });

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

    nameInput?.addEventListener('input', (e) => {
      const val = e.target.value.slice(0, 10);
      goal.label = val;
      if (charCounter) charCounter.textContent = `${val.length}/10`;
      saveGoalsConfig();
      renderFrontGoals();
    });

    promptInput?.addEventListener('input', (e) => {
      goal.prompt = e.target.value;
      saveGoalsConfig();
    });

    toggle?.addEventListener('change', () => {
      goal.enabled = toggle.checked;
      saveGoalsConfig();
      renderFrontGoals();
    });

    delBtn?.addEventListener('click', () => {
      goalsConfig.custom.splice(idx, 1);
      if (activeGoalId === goal.id) activeGoalId = 'networking';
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

// ─── Tone Management (Auto-inferred by active goal & context) ────────────────

function initToneSelector() {
  // Tone is auto-inferred by AI model / goal selection
}

function updateToneDisplay(recommended) {
  recommendedTone = recommended || 'Neutral';
  selectedTone = recommendedTone;
}

// ─── Prompt Input Row ─────────────────────────────────────────────────────────

function initPromptInputRow() {
  const startBtn = document.getElementById('start-btn');
  const contextInput = document.getElementById('extra-context-input');

  startBtn?.addEventListener('click', handleQuickGenerate);
  contextInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleQuickGenerate();
  });
}

function initMainActions() {
  document.getElementById('enrich-btn')?.addEventListener('click', handleDeepUpgrade);
  document.getElementById('copy-btn')?.addEventListener('click', handleCopy);
  const msgEl = document.getElementById('generated-message');
  msgEl?.addEventListener('input', updateCharCount);
}

// ─── Page Check & Profile Context Preparation ─────────────────────────────────

async function checkCurrentPageAndAutoActivate() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    const isProfilePage = Boolean(tab?.url && /linkedin\.com\/in\/[^/?#]+/.test(tab.url));
    const isMessaging = Boolean(tab?.url && tab.url.includes('linkedin.com/messaging'));

    const startBtn = document.getElementById('start-btn');
    if (startBtn) startBtn.disabled = !isProfilePage && !isMessaging;

    const pageWarning = document.getElementById('page-warning');
    if (!isProfilePage && !isMessaging) {
      pageWarning?.classList.remove('hidden');
      return;
    }
    pageWarning?.classList.add('hidden');

    const settings = await loadStoredSettings();

    let profile = null;
    try {
      profile = await sendToBackground({ action: 'scrapeProfile' });
    } catch (_) { }

    if (!profile) {
      return;
    }
    currentProfile = profile;

    // Cross-check if active profile matches user's saved LinkedIn profile URL
    if (settings.userLinkedinUrl && profile.profileUrl) {
      const savedClean = settings.userLinkedinUrl.split('?')[0].replace(/\/+$/, '').toLowerCase();
      const currentClean = profile.profileUrl.split('?')[0].replace(/\/+$/, '').toLowerCase();
      if (savedClean && currentClean && savedClean === currentClean) {
        profile.isOwnProfile = true;
        profile.connectionStatus = 'self';
      }
    }

    // If own profile, trigger background diff check
    if (profile.isOwnProfile || profile.connectionStatus === 'self') {
      try {
        await sendToBackground({ action: 'ownProfileDetected', data: profile });
        await checkProfileSyncNotice();
      } catch (_) { }
    }

    renderConnectionNotice(profile);

    // Predict outreach attributes & recommend tone/goal
    const predictions = AiEngine.predictOutreachAttributes(profile);
    if (predictions?.messageType) setActiveGoal(predictions.messageType);
    if (predictions?.tone) updateToneDisplay(predictions.tone);

  } catch (err) {
    // Graceful error handling
  }
}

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
    const tone = selectedTone || 'Neutral';
    let customPrompt = document.getElementById('custom-prompt')?.value.trim() || '';
    if (activeGoalData.prompt) {
      customPrompt = customPrompt
        ? `${customPrompt}. Goal instruction: ${activeGoalData.prompt}`
        : `Goal instruction: ${activeGoalData.prompt}`;
    }
    const extraContext = document.getElementById('extra-context-input')?.value.trim() || '';

    const engineMode = settings.engineMode || 'free';
    const apiKey = (settings.userApiKey || '').trim();
    let webllmModel = (document.getElementById('webllm-model-select')?.value || settings.webllmModel || AiEngine.DEFAULT_WEBLLM_MODEL).trim();
    if (webllmModel.includes('Llama-3.2')) {
      webllmModel = 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC';
    }

    // Preserve generation inputs in memory for subsequent Deep upgrade before clearing field
    lastQuickInputs = {
      prospect: currentProfile,
      user: settings,
      messageType,
      tone,
      customPrompt,
      extraContext,
      engineMode,
      webllmModel
    };

    // Clear context input field on generate
    const ctxInput = document.getElementById('extra-context-input');
    if (ctxInput) ctxInput.value = '';

    let startedStreaming = false;
    const section = document.getElementById('message-section');
    const textarea = document.getElementById('generated-message');
    const charCount = document.getElementById('char-count');

    const result = await AiEngine.streamMessage({
      engineMode,
      apiKey,
      webllmModel,
      prospect: currentProfile,
      user: settings,
      messageType,
      tone,
      customPrompt,
      extraContext,
      allowFallback: true,
      onProgress: (report) => {
        const cue = document.getElementById('loader-cue');
        if (cue && report?.text) {
          cue.textContent = report.text;
        }
      },
      onChunk: (token, accumulated) => {
        if (engineMode === 'free') return; // Smooth typewriter animation handled in renderMessage
        if (!startedStreaming) {
          startedStreaming = true;
          stopLoaderAnimation();
          if (section) {
            section.classList.remove('hidden');
            section.classList.remove('message-card-enter');
            void section.offsetWidth;
            section.classList.add('message-card-enter');
          }
          document.body.classList.add('has-message');
          document.documentElement.classList.add('has-message');
          syncPopupHeight(false);
          if (textarea) textarea.value = '';
        }
        if (textarea) {
          textarea.value = accumulated;
          textarea.scrollTop = textarea.scrollHeight;
        }
        if (charCount) charCount.textContent = `${accumulated.length} chars`;
      }
    });

    stopLoaderAnimation();
    let sanitizedResult = AiEngine.sanitizeOutreach(result.text || result, { prospect: currentProfile, user: settings, tone, messageType });

    // Validate that result is NOT half-baked; if it is, recover via Free Heuristic
    if (AiEngine.isHalfBakedOutput(sanitizedResult)) {
      console.warn('[Popup] Generation output was incomplete or half-baked, falling back to clean Free engine');
      sanitizedResult = AiEngine.generateLocalFree({ prospect: currentProfile, user: settings, messageType, tone, customPrompt, extraContext });
      result.wasFallback = true;
      result.fallbackReason = 'WebLLM output was incomplete or truncated';
    }

    if (result.wasFallback) {
      renderMessage(sanitizedResult, 'free');
      showCurrentStatus(`${result.fallbackReason || 'WebLLM unavailable'}. Switched to Free Local AI.`, 'info');
    } else if (!startedStreaming || engineMode === 'free') {
      renderMessage(sanitizedResult, result.engineUsed || engineMode);
    } else {
      if (section) section.classList.remove('hidden');
      document.body.classList.add('has-message');
      document.documentElement.classList.add('has-message');
      if (textarea) textarea.value = sanitizedResult;
      if (charCount) charCount.textContent = `${sanitizedResult.length} chars`;
      syncPopupHeight(false);
    }

    syncPopupHeight(false);

    await Cache.addContact({
      profileUrl: currentProfile.profileUrl || '',
      name: currentProfile.name || 'Unknown',
      headline: currentProfile.headline || '',
      company: currentProfile.currentCompany || '',
      message: sanitizedResult,
      timestamp: Date.now()
    });

    currentQuickDraft = sanitizedResult;
    updateDeepButtonVisibility();
  } catch (err) {
    stopLoaderAnimation();
    // Do NOT leave half-baked text in the textarea on error!
    if (textarea && startedStreaming) {
      textarea.value = '';
    }
    if (section && startedStreaming) {
      section.classList.add('hidden');
      document.body.classList.remove('has-message');
      document.documentElement.classList.remove('has-message');
    }
    showCurrentStatus(err.message, 'error');
  } finally {
    isGenerating = false;
    stopLoaderAnimation();
  }
}

// ─── Deep Neural Upgrade Flow ─────────────────────────────────────────────────

function getDeepProviderConfig(quickEngine, userApiKey) {
  const hasClaudeKey = Boolean(userApiKey && userApiKey.trim());
  if (quickEngine === 'free') {
    if (hasClaudeKey) {
      return { visible: true, provider: 'claude', label: 'Deep with Claude' };
    } else {
      return { visible: true, provider: 'web_llm', label: 'Deep with WebLLM' };
    }
  } else if (quickEngine === 'web_llm') {
    if (hasClaudeKey) {
      return { visible: true, provider: 'claude', label: 'Deep with Claude' };
    } else {
      return { visible: false, provider: null, label: '' };
    }
  } else {
    // 'claude'
    return { visible: false, provider: null, label: '' };
  }
}

function updateDeepButtonVisibility() {
  const enrichBtn = document.getElementById('enrich-btn');
  const enrichLabel = document.getElementById('enrich-btn-label');
  if (!enrichBtn) return;

  const section = document.getElementById('message-section');
  const msgEl = document.getElementById('generated-message');
  const hasDraft = Boolean(currentQuickDraft || (msgEl && msgEl.value.trim() && section && !section.classList.contains('hidden')));

  if (!hasDraft) {
    enrichBtn.classList.add('hidden');
    return;
  }

  const quickEngine = currentEngineMode || 'free';
  const apiKey = (document.getElementById('api-key')?.value || '').trim();
  const config = getDeepProviderConfig(quickEngine, apiKey);

  if (config.visible) {
    enrichBtn.classList.remove('hidden');
    if (enrichLabel) {
      enrichLabel.textContent = config.label;
    }
    enrichBtn.title = `Upgrade draft with ${config.provider === 'claude' ? 'Claude' : 'WebLLM'}`;
  } else {
    enrichBtn.classList.add('hidden');
  }
}

async function handleDeepUpgrade() {
  if (isUpgradingDeep || isGenerating) return;

  const msgEl = document.getElementById('generated-message');
  const previousDraft = (msgEl ? msgEl.value : '') || currentQuickDraft;
  if (!previousDraft || !previousDraft.trim()) {
    showCurrentStatus('Generate a Quick draft first before upgrading.', 'error');
    return;
  }

  const quickEngine = currentEngineMode || 'free';
  const apiKey = (document.getElementById('api-key')?.value || '').trim();
  const config = getDeepProviderConfig(quickEngine, apiKey);

  if (!config.visible || !config.provider) {
    showCurrentStatus('No higher provider available for Deep upgrade.', 'info');
    return;
  }

  isUpgradingDeep = true;
  clearCurrentStatus();

  const enrichBtn = document.getElementById('enrich-btn');
  const enrichSpinner = document.getElementById('enrich-spinner');
  const enrichIcon = enrichBtn ? enrichBtn.querySelector('.deep-btn-icon') : null;
  const enrichLabel = document.getElementById('enrich-btn-label');
  const originalLabelText = enrichLabel ? enrichLabel.textContent : 'Deep Mode';

  if (enrichBtn) enrichBtn.disabled = true;
  if (enrichSpinner) enrichSpinner.classList.remove('hidden');
  if (enrichIcon) enrichIcon.classList.add('hidden');
  if (enrichLabel) enrichLabel.textContent = 'Upgrading...';

  const providerName = config.provider === 'claude' ? 'Claude' : 'WebLLM';
  showCurrentStatus(`Upgrading outreach with ${providerName}...`);

  try {
    const settings = await loadStoredSettings();
    const inputs = lastQuickInputs || {
      prospect: currentProfile,
      user: settings,
      messageType: getActiveGoal(),
      tone: selectedTone || 'Neutral',
      customPrompt: document.getElementById('custom-prompt')?.value.trim() || '',
      extraContext: document.getElementById('extra-context-input')?.value.trim() || '',
      engineMode: quickEngine,
      webllmModel: settings.webllmModel || AiEngine.DEFAULT_WEBLLM_MODEL
    };

    const result = await AiEngine.generateDeepUpgrade({
      provider: config.provider,
      apiKey: apiKey || settings.userApiKey || '',
      prospect: inputs.prospect || currentProfile,
      user: inputs.user || settings,
      messageType: inputs.messageType,
      tone: inputs.tone,
      customPrompt: inputs.customPrompt,
      extraContext: inputs.extraContext,
      quickDraft: previousDraft,
      onProgress: (report) => {
        if (report?.text) {
          showCurrentStatus(report.text);
        }
      },
      onChunk: (token, accumulated) => {
        if (msgEl) {
          msgEl.value = accumulated;
          msgEl.scrollTop = msgEl.scrollHeight;
        }
        const charCount = document.getElementById('char-count');
        if (charCount) charCount.textContent = `${accumulated.length} chars`;
      }
    });

    if (!result || !result.text || result.wasFallback || result.engineUsed === 'free' || AiEngine.isHalfBakedOutput(result.text)) {
      throw new Error(`${providerName} failed to produce a valid upgraded message.`);
    }

    if (msgEl) {
      msgEl.value = result.text;
    }
    const charCount = document.getElementById('char-count');
    if (charCount) charCount.textContent = `${result.text.length} chars`;

    const provTag = document.getElementById('engine-provenance-tag');
    if (provTag) {
      provTag.textContent = config.provider === 'claude' ? 'Claude 3.5 Haiku' : 'WebLLM Local';
    }

    currentQuickDraft = result.text;

    await Cache.addContact({
      profileUrl: (inputs.prospect && inputs.prospect.profileUrl) || (currentProfile && currentProfile.profileUrl) || '',
      name: (inputs.prospect && inputs.prospect.name) || (currentProfile && currentProfile.name) || 'Unknown',
      headline: (inputs.prospect && inputs.prospect.headline) || (currentProfile && currentProfile.headline) || '',
      company: (inputs.prospect && inputs.prospect.currentCompany) || (currentProfile && currentProfile.currentCompany) || '',
      message: result.text,
      timestamp: Date.now()
    });

    // Deep upgrade succeeded — hide Deep button since draft is now at highest tier
    if (enrichBtn) {
      enrichBtn.classList.add('hidden');
    }
    showCurrentStatus(`Upgraded with ${providerName}!`, 'success');
  } catch (err) {
    console.error('[Hubloop Deep Upgrade Error]:', err);
    // Restore original quick draft
    if (msgEl) {
      msgEl.value = previousDraft;
    }
    const charCount = document.getElementById('char-count');
    if (charCount) charCount.textContent = `${previousDraft.length} chars`;

    showCurrentStatus(`Deep upgrade failed: ${err.message}. Quick draft preserved.`, 'error');

    if (enrichBtn) enrichBtn.disabled = false;
    if (enrichLabel) enrichLabel.textContent = originalLabelText;
  } finally {
    isUpgradingDeep = false;
    if (enrichSpinner) enrichSpinner.classList.add('hidden');
    if (enrichIcon) enrichIcon.classList.remove('hidden');
    if (enrichBtn && !enrichBtn.classList.contains('hidden')) {
      enrichBtn.disabled = false;
      if (enrichLabel && enrichLabel.textContent === 'Upgrading...') {
        enrichLabel.textContent = originalLabelText;
      }
    }
  }
}

// ─── Loader Animation ─────────────────────────────────────────────────────────

function startLoaderAnimation() {
  const loader = document.getElementById('hubloop-loader');
  const cueText = document.getElementById('loader-cue');
  const startBtn = document.getElementById('start-btn');
  const startSpinner = document.getElementById('start-spinner');
  const sendIcon = startBtn ? startBtn.querySelector('.send-icon') : null;

  if (loader) loader.classList.remove('hidden');
  syncPopupHeight(false);
  if (startBtn) startBtn.disabled = true;
  if (sendIcon) sendIcon.classList.add('hidden');
  if (startSpinner) startSpinner.classList.remove('hidden');

  let factIndex = Math.floor(Math.random() * OUTREACH_FACTS.length);
  if (cueText) {
    cueText.textContent = OUTREACH_FACTS[factIndex];
    cueText.classList.remove('fade-out');
    cueText.classList.add('fade-in');
  }

  clearInterval(loaderInterval);
  loaderInterval = setInterval(() => {
    if (cueText) {
      cueText.classList.remove('fade-in');
      cueText.classList.add('fade-out');
    }
    setTimeout(() => {
      factIndex = (factIndex + 1) % OUTREACH_FACTS.length;
      if (cueText) {
        cueText.textContent = OUTREACH_FACTS[factIndex];
        cueText.classList.remove('fade-out');
        cueText.classList.add('fade-in');
      }
    }, 250);
  }, 2600);
}

function stopLoaderAnimation() {
  clearInterval(loaderInterval);
  const loader = document.getElementById('hubloop-loader');
  if (loader) loader.classList.add('hidden');
  const startBtn = document.getElementById('start-btn');
  const startSpinner = document.getElementById('start-spinner');
  const sendIcon = startBtn ? startBtn.querySelector('.send-icon') : null;

  if (startBtn) startBtn.disabled = false;
  if (sendIcon) sendIcon.classList.remove('hidden');
  if (startSpinner) startSpinner.classList.add('hidden');
}

// ─── Profile & Resume Management ──────────────────────────────────────────────

let pendingDiffEdits = {};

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
  });

  document.getElementById('save-profile-btn')?.addEventListener('click', handleSaveProfile);
  document.getElementById('approve-all-diffs-btn')?.addEventListener('click', handleApproveAllDiffs);
  document.getElementById('reject-all-diffs-btn')?.addEventListener('click', handleRejectAllDiffs);

  // Resume View Tabs
  document.getElementById('tab-fields-btn')?.addEventListener('click', () => switchResumeTab('fields'));
  document.getElementById('tab-rawtext-btn')?.addEventListener('click', () => switchResumeTab('rawtext'));
  document.getElementById('tab-json-btn')?.addEventListener('click', () => switchResumeTab('json'));

  // PDF Upload Area
  const dropArea = document.getElementById('file-upload-area');
  const fileInput = document.getElementById('resume-upload');

  dropArea?.addEventListener('click', () => fileInput?.click());
  dropArea?.addEventListener('dragover', (e) => { e.preventDefault(); dropArea?.classList.add('drag-over'); });
  dropArea?.addEventListener('dragleave', () => dropArea?.classList.remove('drag-over'));
  dropArea?.addEventListener('drop', (e) => {
    e.preventDefault();
    dropArea?.classList.remove('drag-over');
    if (e.dataTransfer?.files?.[0]) processPdfResumeFile(e.dataTransfer.files[0]);
  });
  fileInput?.addEventListener('change', (e) => {
    if (e.target?.files?.[0]) processPdfResumeFile(e.target.files[0]);
  });
}

function switchResumeTab(tabName) {
  const fields = document.getElementById('parsed-fields');
  const rawText = document.getElementById('raw-extracted-text');
  const rawJson = document.getElementById('raw-json-editor');
  const tabFields = document.getElementById('tab-fields-btn');
  const tabRaw = document.getElementById('tab-rawtext-btn');
  const tabJson = document.getElementById('tab-json-btn');

  tabFields?.classList.toggle('active', tabName === 'fields');
  tabRaw?.classList.toggle('active', tabName === 'rawtext');
  tabJson?.classList.toggle('active', tabName === 'json');

  fields?.classList.toggle('hidden', tabName !== 'fields');
  rawText?.classList.toggle('hidden', tabName !== 'rawtext');
  rawJson?.classList.toggle('hidden', tabName !== 'json');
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
      showStatusBanner('self-sync-status', 'Please open your own LinkedIn profile tab and click Sync.', 'error');
      return;
    }

    const res = await sendToBackground({ action: 'scrapeProfile' });
    if (!res || (!res.name && !res.headline && !res.currentTitle)) {
      showStatusBanner('self-sync-status', 'Unable to read profile. Please refresh your LinkedIn profile tab.', 'error');
      return;
    }

    res.isOwnProfile = true;
    res.connectionStatus = 'self';

    // Store user LinkedIn URL if not already stored
    const scrapedUrl = safeString(res.profileUrl || currentTab.url || '').trim();
    if (scrapedUrl) {
      const urlInput = document.getElementById('user-linkedin-url');
      if (urlInput && !urlInput.value) urlInput.value = scrapedUrl;
      const stored = await new Promise(r => chrome.storage.local.get(['userLinkedinUrl'], r));
      if (!stored.userLinkedinUrl) {
        await new Promise(r => chrome.storage.local.set({ userLinkedinUrl: scrapedUrl }, r));
      }
    }

    // Pass observed profile to background ProfileSync diff engine.
    // Changes will appear as pending diffs for explicit user approval, preserving user control.
    await sendToBackground({ action: 'ownProfileDetected', data: res });
    await renderProfileModalData();
    await checkProfileSyncNotice();

    showStatusBanner('self-sync-status', 'Profile scanned. Review and approve changes below.', 'success');
  } catch (err) {
    showStatusBanner('self-sync-status', err.message || 'Sync failed.', 'error');
  } finally {
    if (syncBtn) {
      syncBtn.disabled = false;
      syncBtn.innerHTML = origHtml;
    }
  }
}

function safeString(val) {
  if (val == null) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'object') {
    if (typeof val.text === 'string') return val.text;
    if (typeof val.data === 'string') return val.data;
    if (typeof val.summary === 'string') return val.summary;
    if (typeof val.headline === 'string') return val.headline;
    if (typeof val.about === 'string') return val.about;
    try {
      return JSON.stringify(val);
    } catch {
      return '';
    }
  }
  return String(val);
}

function isFeedPostOrSpam(val) {
  const text = safeString(val);
  if (!text) return false;
  if (typeof ProfileSync !== 'undefined' && ProfileSync.isFeedPostOrSpam) {
    return ProfileSync.isFeedPostOrSpam(text);
  }
  return false;
}

async function checkProfileSyncNotice() {
  const stored = await new Promise(r => chrome.storage.local.get(['pendingProfileUpdate'], r));
  const dot = document.getElementById('profile-dot');
  const rawDiffs = stored.pendingProfileUpdate?.diffs || [];
  const diffs = typeof ProfileSync !== 'undefined' && ProfileSync.filterEligibleDiffs
    ? ProfileSync.filterEligibleDiffs(rawDiffs)
    : rawDiffs.filter(d => !isFeedPostOrSpam(d.fullNewVal || d.newVal));

  const count = diffs.length;
  if (count > 0) {
    dot?.classList.remove('hidden');
    if (dot) dot.textContent = count > 1 ? String(count) : '';
  } else {
    dot?.classList.add('hidden');
    if (dot) dot.textContent = '';
  }
}

async function renderProfileModalData() {
  const s = await loadStoredSettings();
  const bioInput = document.getElementById('user-bio');
  const nameInput = document.getElementById('user-name');
  const urlInput = document.getElementById('user-linkedin-url');
  const resumeInput = document.getElementById('resume-link');

  // Non-destructive: approved user information is never cleared by spam filters.
  // Fallbacks: if userName or userBio are not explicitly stored, fall back across approvedProfile, selfProfileData, observedProfile, or resumeJson
  const hasSavedProfile = s.userName !== undefined || s.approvedProfile !== undefined || s.userBio !== undefined;
  const effectiveName = safeString(s.userName !== undefined ? s.userName : (s.approvedProfile?.name || (hasSavedProfile ? '' : (s.selfProfileData?.name || s.observedProfile?.name || s.resumeJson?.name || ''))));
  let effectiveBio = safeString(s.userBio !== undefined ? s.userBio : (s.approvedProfile?.about || (hasSavedProfile ? '' : (s.resumeJson?.summary || ''))));
  if (!effectiveBio && !hasSavedProfile) {
    const candidateSource = s.selfProfileData || s.observedProfile || {};
    const bioParts = [];
    const h = safeString(candidateSource.headline).trim();
    const a = safeString(candidateSource.about).trim();
    if (h && !isFeedPostOrSpam(h)) bioParts.push(h);
    if (a && !isFeedPostOrSpam(a) && !h.toLowerCase().includes(a.toLowerCase()) && !a.toLowerCase().includes(h.toLowerCase())) {
      bioParts.push(a);
    }
    const combinedFallback = bioParts.join('\n\n').trim();
    effectiveBio = isFeedPostOrSpam(combinedFallback) ? '' : combinedFallback;
  }
  const effectiveUrl = safeString(s.userLinkedinUrl || s.selfProfileData?.profileUrl || s.observedProfile?.profileUrl || '');

  if (nameInput) nameInput.value = effectiveName;
  if (bioInput) bioInput.value = effectiveBio;
  if (urlInput) {
    urlInput.value = effectiveUrl;
    const linkEl = document.getElementById('open-user-linkedin-link');
    if (linkEl) {
      linkEl.href = effectiveUrl || '#';
      linkEl.classList.toggle('hidden', !effectiveUrl);
    }
  }
  if (resumeInput) {
    resumeInput.value = safeString(s.resumeLink || '');
  }

  // Restore uploaded resume file state
  if (s.resumeFileName) {
    const fileLabel = document.getElementById('file-label');
    const dropArea = document.getElementById('file-upload-area');
    if (fileLabel) fileLabel.textContent = s.resumeFileName;
    if (dropArea) dropArea.classList.add('has-file');
  }

  if (s.resumeJson) {
    renderStructuredResumeFields(s.resumeJson);
  }

  // Render Pending Diffs with Per-Change Approval and Inline Editing
  await renderPendingDiffs();
}

async function renderPendingDiffs() {
  const stored = await new Promise(r => chrome.storage.local.get(['pendingProfileUpdate'], r));
  const diffCard = document.getElementById('diff-alert-card');
  const diffList = document.getElementById('diff-items-list');
  const countBadge = document.getElementById('diff-count-badge');

  if (!diffCard || !diffList) return;

  const rawDiffs = stored?.pendingProfileUpdate?.diffs || [];
  const diffs = typeof ProfileSync !== 'undefined' && ProfileSync.filterEligibleDiffs
    ? ProfileSync.filterEligibleDiffs(rawDiffs)
    : rawDiffs.filter(d => !isFeedPostOrSpam(d.fullNewVal || d.newVal));
  if (diffs.length === 0) {
    diffCard.classList.add('hidden');
    return;
  }

  diffCard.classList.remove('hidden');
  if (countBadge) countBadge.textContent = `${diffs.length} Change${diffs.length > 1 ? 's' : ''} Detected`;
  diffList.innerHTML = '';

  diffs.forEach(diff => {
    const row = document.createElement('div');
    row.className = 'diff-item-row';
    row.dataset.id = diff.id;

    row.innerHTML = `
      <div class="diff-item-main">
        <div class="diff-item-details">
          <span class="diff-item-tag">${esc(diff.label)}:</span>
          <span class="diff-item-val">${esc(diff.newVal)}</span>
        </div>
        <div class="diff-item-actions">
          <button type="button" class="btn-diff-action approve" data-id="${esc(diff.id)}">Approve</button>
          <button type="button" class="btn-diff-action edit" data-id="${esc(diff.id)}">Edit</button>
          <button type="button" class="btn-diff-action reject" data-id="${esc(diff.id)}">Dismiss</button>
        </div>
      </div>
      <div class="diff-edit-wrap hidden">
        <input type="text" class="diff-edit-input" value="${esc(diff.fullNewVal || diff.newVal)}" />
        <button type="button" class="btn-diff-action approve btn-save-edit">Apply</button>
      </div>
    `;

    const valEl = row.querySelector('.diff-item-val');
    const editWrap = row.querySelector('.diff-edit-wrap');
    const editInput = row.querySelector('.diff-edit-input');
    const approveBtn = row.querySelector('.btn-diff-action.approve');
    const editBtn = row.querySelector('.btn-diff-action.edit');
    const rejectBtn = row.querySelector('.btn-diff-action.reject');
    const saveEditBtn = row.querySelector('.btn-save-edit');

    // Per-change Approve
    approveBtn?.addEventListener('click', async () => {
      const customVal = pendingDiffEdits[diff.id] || null;
      await new Promise(resolve => {
        chrome.runtime.sendMessage({
          type: 'APPROVE_CHANGE',
          payload: { changeId: diff.id, customNewVal: customVal }
        }, resolve);
      });
      await renderProfileModalData();
      await checkProfileSyncNotice();
    });

    // Per-change Approve
    approveBtn?.addEventListener('click', async () => {
      const customVal = pendingDiffEdits[diff.id] || null;
      const res = await new Promise(resolve => {
        chrome.runtime.sendMessage({
          type: 'APPROVE_CHANGE',
          payload: { changeId: diff.id, customNewVal: customVal }
        }, resolve);
      });
      if (res && res.success) {
        await renderProfileModalData();
        await checkProfileSyncNotice();
      } else {
        showStatusBanner('profile-save-status', res?.error || 'Failed to approve change.', 'error');
      }
    });

    // Per-change Edit
    editBtn?.addEventListener('click', () => {
      if (!editWrap) return;
      editWrap.classList.toggle('hidden');
      if (!editWrap.classList.contains('hidden') && editInput) {
        editInput.focus();
      }
    });

    // Apply edited value
    saveEditBtn?.addEventListener('click', async () => {
      if (!editInput) return;
      const editedVal = editInput.value.trim();
      pendingDiffEdits[diff.id] = editedVal;
      if (valEl) valEl.textContent = editedVal;
      editWrap?.classList.add('hidden');

      const res = await new Promise(resolve => {
        chrome.runtime.sendMessage({
          type: 'APPROVE_CHANGE',
          payload: { changeId: diff.id, customNewVal: editedVal }
        }, resolve);
      });
      if (res && res.success) {
        await renderProfileModalData();
        await checkProfileSyncNotice();
      } else {
        showStatusBanner('profile-save-status', res?.error || 'Failed to approve edited change.', 'error');
      }
    });

    // Per-change Dismiss
    rejectBtn?.addEventListener('click', async () => {
      const res = await new Promise(resolve => {
        chrome.runtime.sendMessage({
          type: 'REJECT_CHANGE',
          payload: { changeId: diff.id }
        }, resolve);
      });
      if (res && res.success) {
        await renderProfileModalData();
        await checkProfileSyncNotice();
      } else {
        showStatusBanner('profile-save-status', res?.error || 'Failed to dismiss change.', 'error');
      }
    });

    diffList.appendChild(row);
  });
}

async function handleApproveAllDiffs() {
  const res = await new Promise(resolve => {
    chrome.runtime.sendMessage({
      type: 'APPROVE_ALL_CHANGES',
      payload: { edits: pendingDiffEdits }
    }, resolve);
  });
  if (res && res.success) {
    pendingDiffEdits = {};
    await renderProfileModalData();
    await checkProfileSyncNotice();
    showStatusBanner('profile-save-status', 'All changes approved and synced!', 'success');
  } else {
    showStatusBanner('profile-save-status', res?.error || 'Failed to approve changes.', 'error');
  }
}

async function handleRejectAllDiffs() {
  const stored = await new Promise(r => chrome.storage.local.get(['pendingProfileUpdate'], r));
  const diffs = stored?.pendingProfileUpdate?.diffs || [];
  for (const diff of diffs) {
    await new Promise(resolve => {
      chrome.runtime.sendMessage({
        type: 'REJECT_CHANGE',
        payload: { changeId: diff.id }
      }, resolve);
    });
  }
  pendingDiffEdits = {};
  await renderProfileModalData();
  await checkProfileSyncNotice();
}

async function handleSaveProfile() {
  const userLinkedinUrl = safeString(document.getElementById('user-linkedin-url')?.value).trim();
  const nameInput = document.getElementById('user-name');
  const bioInput = document.getElementById('user-bio');
  const userName = safeString(nameInput?.value).trim();
  const userBio = safeString(bioInput?.value).trim();
  const resumeLink = safeString(document.getElementById('resume-link')?.value).trim();
  const rawJsonText = safeString(document.getElementById('raw-json-editor')?.value).trim();
  const errorBanner = document.getElementById('json-error-banner');

  let parsedJson = null;
  if (rawJsonText) {
    try {
      parsedJson = JSON.parse(rawJsonText);
      errorBanner?.classList.add('hidden');
    } catch (jsonErr) {
      if (errorBanner) {
        errorBanner.textContent = `Invalid JSON syntax: ${jsonErr.message}`;
        errorBanner.classList.remove('hidden');
      }
      return;
    }
  }

  const payload = { userLinkedinUrl, resumeLink };
  if (parsedJson) payload.resumeJson = parsedJson;

  const stored = await new Promise(r => chrome.storage.local.get(['approvedProfile'], r));
  const approvedProfile = stored.approvedProfile || {};

  // Support intentional clearing: if input element is present, persist the exact user value
  if (nameInput) {
    approvedProfile.name = userName;
    approvedProfile.userName = userName;
    payload.userName = userName;
  }
  if (bioInput) {
    approvedProfile.about = userBio;
    approvedProfile.userBio = userBio;
    payload.userBio = userBio;
  }

  if (payload.resumeJson?.experience) approvedProfile.experienceEntries = payload.resumeJson.experience;
  if (payload.resumeJson?.education) approvedProfile.educationEntries = payload.resumeJson.education;
  if (payload.resumeJson?.skills) approvedProfile.skills = payload.resumeJson.skills;
  payload.approvedProfile = approvedProfile;

  // Serialize profile save through background queue to avoid race conditions
  let bgResponse = null;
  try {
    bgResponse = await new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({
        type: 'SAVE_PROFILE',
        payload
      }, res => {
        if (chrome.runtime.lastError) {
          reject(new Error('Background service unreachable. Please retry.'));
        } else if (!res) {
          reject(new Error('No response from background service. Please retry.'));
        } else {
          resolve(res);
        }
      });
    });
  } catch (err) {
    showStatusBanner('profile-save-status', err.message || 'Background service unavailable. Please retry.', 'error');
    return;
  }

  if (bgResponse) {
    if (bgResponse.success) {
      showStatusBanner('profile-save-status', 'Profile & resume saved successfully.', 'success');
    } else {
      showStatusBanner('profile-save-status', bgResponse.error || 'Failed to save profile.', 'error');
    }
    return;
  }
}

// ─── PDF Resume Processing ────────────────────────────────────────────────────

async function processPdfResumeFile(file) {
  const statusEl = document.getElementById('resume-status');
  const fileLabel = document.getElementById('file-label');
  const dropArea = document.getElementById('file-upload-area');

  if (file.type !== 'application/pdf') {
    if (statusEl) {
      statusEl.textContent = 'Please select a valid PDF file.';
      statusEl.className = 'resume-status error';
      statusEl.classList.remove('hidden');
    }
    return;
  }

  if (statusEl) {
    statusEl.textContent = 'Extracting digital text into structured JSON...';
    statusEl.className = 'resume-status pending';
    statusEl.classList.remove('hidden');
  }

  try {
    const arrayBuffer = await file.arrayBuffer();
    const resumeJson = await PdfResumeParser.parsePdf(arrayBuffer);

    const nameInput = document.getElementById('user-name');
    const bioInput = document.getElementById('user-bio');

    if (resumeJson.name && nameInput && (!nameInput.value || !nameInput.value.trim())) {
      nameInput.value = resumeJson.name;
    }
    if (resumeJson.summary && bioInput && (!bioInput.value || !bioInput.value.trim())) {
      bioInput.value = resumeJson.summary;
    }

    renderStructuredResumeFields(resumeJson);

    // Save structured resume, filename, user name/bio, and synchronize approvedProfile
    const toStore = {
      resumeJson,
      resumeFileName: file.name
    };
    if (nameInput?.value.trim()) toStore.userName = nameInput.value.trim();
    if (bioInput?.value.trim()) toStore.userBio = bioInput.value.trim();

    const stored = await new Promise(r => chrome.storage.local.get(['approvedProfile'], r));
    const approvedProfile = stored.approvedProfile || {};
    if (nameInput?.value.trim()) approvedProfile.name = nameInput.value.trim();
    if (bioInput?.value.trim()) approvedProfile.about = bioInput.value.trim();
    if (resumeJson.experience) approvedProfile.experienceEntries = resumeJson.experience;
    if (resumeJson.education) approvedProfile.educationEntries = resumeJson.education;
    if (resumeJson.skills) approvedProfile.skills = resumeJson.skills;
    toStore.approvedProfile = approvedProfile;

    // Serialize resume save through background queue to avoid race conditions
    let bgResponse = null;
    try {
      bgResponse = await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({
          type: 'SAVE_RESUME',
          payload: toStore
        }, res => {
          if (chrome.runtime.lastError) {
            reject(new Error('Background service unreachable. Please retry.'));
          } else if (!res) {
            reject(new Error('No response from background service. Please retry.'));
          } else {
            resolve(res);
          }
        });
      });
    } catch (err) {
      if (statusEl) {
        statusEl.textContent = err.message || 'Background service unavailable. Please retry.';
        statusEl.className = 'resume-status error';
      }
      return;
    }

    if (bgResponse) {
      if (bgResponse.success) {
        if (fileLabel) fileLabel.textContent = file.name;
        if (dropArea) dropArea.classList.add('has-file');
        if (statusEl) {
          statusEl.textContent = `Extracted ${(resumeJson.experience || []).length} roles, ${(resumeJson.education || []).length} schools, and ${(resumeJson.skills || []).length} skills!`;
          statusEl.className = 'resume-status success';
        }
      } else {
        if (statusEl) {
          statusEl.textContent = bgResponse.error || 'Failed to save parsed resume.';
          statusEl.className = 'resume-status error';
        }
      }
      return;
    }
  } catch (err) {
    if (statusEl) {
      statusEl.textContent = err.message || 'Error parsing PDF text.';
      statusEl.className = 'resume-status error';
    }
  }
}

function renderStructuredResumeFields(resumeJson) {
  if (!resumeJson) return;
  const section = document.getElementById('resume-json-section');
  const fields = document.getElementById('parsed-fields');
  const rawText = document.getElementById('raw-extracted-text');
  const rawEditor = document.getElementById('raw-json-editor');

  if (fields) fields.innerHTML = '';
  if (section) section.classList.remove('hidden');

  if (rawText && resumeJson.rawExtractedText) {
    rawText.value = resumeJson.rawExtractedText;
  }
  if (rawEditor) {
    rawEditor.value = JSON.stringify(resumeJson, null, 2);
  }

  if (fields && resumeJson.experience?.length) {
    resumeJson.experience.forEach(exp => {
      const item = document.createElement('div');
      item.className = 'parsed-item';
      const cleanTitle = (exp.title || 'Role').replace(/\.pdf\b/gi, '').trim();
      const cleanCompany = (exp.company || '').replace(/\.pdf\b/gi, '').trim();
      item.innerHTML = `<strong>${esc(cleanTitle)}</strong>${cleanCompany ? ` at ${esc(cleanCompany)}` : ''} <span style="color:var(--text-3)">${esc(exp.duration || '')}</span>`;
      fields.appendChild(item);
    });
  }

  if (fields && resumeJson.skills?.length) {
    const skillItem = document.createElement('div');
    skillItem.className = 'parsed-item';
    skillItem.innerHTML = `<strong>Skills:</strong> ${esc(resumeJson.skills.join(', '))}`;
    fields.appendChild(skillItem);
  }
}

// ─── Settings Modal & Themes ──────────────────────────────────────────────────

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
    badge.className = 'engine-status-badge mode-webllm';
  } else {
    badge.textContent = 'Free AI';
    badge.className = 'engine-status-badge mode-free';
  }
}

function updateEngineSettingsVisibility(engineMode) {
  const isNeuralEngine = (engineMode === 'web_llm' || engineMode === 'claude');
  const claudeBox = document.getElementById('claude-config-box');
  const webllmBox = document.getElementById('webllm-config-box');
  const promptInputWrap = document.getElementById('persona-input-wrap');
  const freeNotice = document.getElementById('free-mode-custom-notice');
  const promptRow = document.getElementById('prompt-input-row');

  // Only show the text input and send button in webllm and claude versions
  if (promptRow) {
    promptRow.classList.toggle('hidden', !isNeuralEngine);
    syncPopupHeight(false);
  }

  if (claudeBox) claudeBox.classList.toggle('hidden', engineMode !== 'claude');
  if (webllmBox) {
    webllmBox.classList.toggle('hidden', engineMode !== 'web_llm');
    if (engineMode === 'web_llm') {
      checkWebLlmModelStatus();
    }
  }
  if (promptInputWrap) promptInputWrap.classList.toggle('hidden', !isNeuralEngine);
  if (freeNotice) freeNotice.classList.toggle('hidden', isNeuralEngine);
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

  const customPrompt = (document.getElementById('custom-prompt')?.value || '').trim();
  const userApiKey = (document.getElementById('api-key')?.value || '').trim();
  const webllmModel = (document.getElementById('webllm-model-select')?.value || AiEngine.DEFAULT_WEBLLM_MODEL).trim();

  applyTheme(appTheme);
  updateHeaderStatusBadge(engineMode);
  updateEngineSettingsVisibility(engineMode);
  updateDeepButtonVisibility();

  await new Promise(r => chrome.storage.local.set({
    engineMode,
    appTheme,
    customPrompt,
    userApiKey,
    webllmModel,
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

  // WebLLM Model selection & Download events
  document.getElementById('webllm-model-select')?.addEventListener('change', () => {
    checkWebLlmModelStatus();
    scheduleAutoSave();
  });
  document.getElementById('webllm-download-btn')?.addEventListener('click', handleDownloadWebLlmModel);
  document.getElementById('webllm-clear-btn')?.addEventListener('click', handleClearWebLlmCache);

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

  // Storage management
  document.getElementById('clear-cache-btn')?.addEventListener('click', async () => {
    await Cache.clearContacts();
    showStatusBanner('settings-save-status', 'Recent contacts cache cleared.', 'success');
  });

  document.getElementById('reset-profile-btn')?.addEventListener('click', async () => {
    if (confirm('Are you sure you want to reset your saved profile and resume context?')) {
      const res = await new Promise(resolve => {
        chrome.runtime.sendMessage({ type: 'RESET_PROFILE' }, resolve);
      });
      if (!res?.success) {
        showStatusBanner('settings-save-status', res?.error || 'Failed to reset profile.', 'error');
        return;
      }
      const nameInput = document.getElementById('user-name');
      const bioInput = document.getElementById('user-bio');
      const urlInput = document.getElementById('user-linkedin-url');
      const resumeInput = document.getElementById('resume-link');
      const jsonSection = document.getElementById('resume-json-section');
      const diffCard = document.getElementById('diff-alert-card');
      const diffList = document.getElementById('diff-items-list');
      const parsedFields = document.getElementById('parsed-fields');
      const rawText = document.getElementById('raw-extracted-text');
      const rawEditor = document.getElementById('raw-json-editor');
      const fileLabel = document.getElementById('file-label');
      const dropArea = document.getElementById('file-upload-area');
      const linkEl = document.getElementById('open-user-linkedin-link');

      if (nameInput) nameInput.value = '';
      if (bioInput) bioInput.value = '';
      if (urlInput) urlInput.value = '';
      if (resumeInput) resumeInput.value = '';
      if (fileLabel) fileLabel.textContent = 'Choose PDF Resume or Drag Here';
      if (dropArea) dropArea.classList.remove('has-file');
      if (parsedFields) parsedFields.innerHTML = '';
      if (rawText) rawText.value = '';
      if (rawEditor) rawEditor.value = '';
      if (diffList) diffList.innerHTML = '';
      if (jsonSection) jsonSection.classList.add('hidden');
      if (diffCard) diffCard.classList.add('hidden');
      if (linkEl) linkEl.classList.add('hidden');

      chrome.action?.setBadgeText?.({ text: '' });
      showStatusBanner('settings-save-status', 'Stored profile and resume context reset.', 'success');
    }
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
    el.textContent = 'Key verified. Claude connected!';
    el.className = 'key-validation-status valid';
    await new Promise(r => chrome.storage.local.set({ userApiKey: apiKey }, r));
    updateHeaderStatusBadge('claude');
  } else {
    el.textContent = `Invalid: ${result?.reason || 'Key did not work'}`;
    el.className = 'key-validation-status invalid';
  }
}

async function checkWebLlmModelStatus() {
  const select = document.getElementById('webllm-model-select');
  const badge = document.getElementById('webllm-cache-badge');
  const text = document.getElementById('webllm-progress-text');
  const downloadBtn = document.getElementById('webllm-download-btn');
  if (!select || !badge) return;

  const modelId = select.value || (typeof AiEngine !== 'undefined' ? AiEngine.DEFAULT_WEBLLM_MODEL : 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC');

  if (typeof AiEngine === 'undefined' || !AiEngine.isWebGpuSupported()) {
    badge.textContent = 'WebGPU Unavailable';
    badge.style.color = '#ef4444';
    if (text) text.textContent = 'WebGPU is not enabled or supported in this browser. Please use Chrome with hardware acceleration.';
    if (downloadBtn) downloadBtn.disabled = true;
    return;
  }

  badge.textContent = 'Checking...';
  badge.style.color = 'var(--text-2)';

  try {
    const isCached = await AiEngine.checkModelInCache(modelId);
    if (isCached) {
      badge.textContent = 'Cached & Ready';
      badge.style.color = '#10b981';
      if (text) text.textContent = `Model ${modelId.split('-')[0]} is cached in your browser. Inference will execute instantly with zero download delay.`;
      if (downloadBtn) {
        downloadBtn.textContent = 'Re-Load / Verify Model';
        downloadBtn.disabled = false;
      }
    } else {
      badge.textContent = 'Not Downloaded';
      badge.style.color = 'var(--text-3)';
      if (text) text.textContent = 'Ready. This model will auto-download on first generation or can be pre-downloaded below.';
      if (downloadBtn) {
        downloadBtn.textContent = 'Download / Load Model';
        downloadBtn.disabled = false;
      }
    }
  } catch (err) {
    badge.textContent = 'Ready';
    badge.style.color = 'var(--text-2)';
  }
}

async function handleDownloadWebLlmModel() {
  const select = document.getElementById('webllm-model-select');
  const badge = document.getElementById('webllm-cache-badge');
  const text = document.getElementById('webllm-progress-text');
  const barWrap = document.getElementById('webllm-progress-bar-wrap');
  const bar = document.getElementById('webllm-progress-bar');
  const btn = document.getElementById('webllm-download-btn');
  if (!select) return;

  const modelId = select.value || (typeof AiEngine !== 'undefined' ? AiEngine.DEFAULT_WEBLLM_MODEL : 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC');
  const isRetry = btn && (btn.textContent.includes('Retry') || btn.textContent.includes('Clear Cache'));

  if (barWrap) barWrap.classList.remove('hidden');
  if (btn) {
    btn.disabled = true;
    btn.textContent = isRetry ? 'Busting Cache & Re-downloading...' : 'Downloading...';
  }
  if (badge) {
    badge.textContent = 'Downloading';
    badge.style.color = '#f59e0b';
  }

  const progressCb = (report) => {
    if (report && text) {
      text.textContent = report.text || 'Loading model weights...';
    }
    if (report && typeof report.progress === 'number' && bar) {
      const pct = Math.round(report.progress * 100);
      bar.style.width = `${pct}%`;
    }
  };

  try {
    if (isRetry) {
      await AiEngine.bustAndReloadModelCache(modelId, progressCb);
    } else {
      await AiEngine.getOrInitWebLlmEngine(modelId, progressCb);
    }

    if (badge) {
      badge.textContent = 'Cached & Ready';
      badge.style.color = '#10b981';
    }
    if (text) {
      text.textContent = `Model ${modelId.split('-')[0]} successfully loaded and ready for in-browser inference!`;
    }
    if (btn) {
      btn.textContent = 'Model Loaded & Active';
      btn.disabled = false;
    }
    setTimeout(() => {
      if (barWrap) barWrap.classList.add('hidden');
    }, 2000);
  } catch (err) {
    if (badge) {
      badge.textContent = 'Download Failed';
      badge.style.color = '#ef4444';
    }
    if (text) {
      text.textContent = `Error loading model: ${err.message || err}. Click below to clear cache and retry fresh.`;
    }
    if (btn) {
      btn.textContent = 'Clear Cache & Retry Download';
      btn.disabled = false;
    }
  }
}

async function handleClearWebLlmCache() {
  const select = document.getElementById('webllm-model-select');
  const modelId = select?.value || (typeof AiEngine !== 'undefined' ? AiEngine.DEFAULT_WEBLLM_MODEL : 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC');
  const text = document.getElementById('webllm-progress-text');

  if (confirm(`Remove cached model weights for ${modelId} from browser storage?`)) {
    try {
      await AiEngine.deleteModelCache(modelId);
      if (text) text.textContent = 'Model cache deleted successfully.';
      await checkWebLlmModelStatus();
    } catch (err) {
      if (text) text.textContent = `Error clearing cache: ${err.message}`;
    }
  }
}

// ─── Recent Contacts Rendering ────────────────────────────────────────────────

async function renderRecentContacts() {
  const contacts = await Cache.getContacts();
  const listEl = document.getElementById('recent-list');
  const emptyEl = document.getElementById('no-recent');
  if (!listEl) return;
  listEl.innerHTML = '';

  if (!contacts || contacts.length === 0) {
    if (emptyEl) emptyEl.classList.remove('hidden');
    return;
  }

  if (emptyEl) emptyEl.classList.add('hidden');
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

  card.querySelector(`#expand-${idx}`)?.addEventListener('click', () => {
    const isHidden = card.querySelector(`#full-${idx}`)?.classList.contains('hidden');
    card.querySelector(`#prev-${idx}`)?.classList.toggle('hidden', isHidden);
    card.querySelector(`#full-${idx}`)?.classList.toggle('hidden', !isHidden);
    const expBtn = card.querySelector(`#expand-${idx}`);
    if (expBtn) expBtn.textContent = isHidden ? 'Show less' : 'Show full message';
  });

  card.querySelector(`#copy-c-${idx}`)?.addEventListener('click', async () => {
    await navigator.clipboard.writeText(contact.message || '').catch(() => { });
    const btn = card.querySelector(`#copy-c-${idx}`);
    if (!btn) return;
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

function renderMessage(text, engineUsed = 'free') {
  const section = document.getElementById('message-section');
  const textarea = document.getElementById('generated-message');
  const charCount = document.getElementById('char-count');
  const provTag = document.getElementById('engine-provenance-tag');
  const cleanText = AiEngine.sanitizeOutreach(text, { prospect: currentProfile, tone: selectedTone || recommendedTone });

  if (streamInterval) {
    clearInterval(streamInterval);
    streamInterval = null;
  }

  stopLoaderAnimation();

  if (section) {
    section.classList.remove('hidden');
    section.classList.remove('message-card-enter');
    void section.offsetWidth;
    section.classList.add('message-card-enter');
  }
  document.body.classList.add('has-message');
  document.documentElement.classList.add('has-message');
  syncPopupHeight(false);

  // Animated streaming typewriter effect for all modes
  if (textarea) textarea.value = '';
  if (charCount) charCount.textContent = '0 chars';

  const totalLength = cleanText.length;
  let currentIndex = 0;

  // Dynamically calculate chunk size so total typing animation runs smoothly in ~380ms-650ms
  const stepMs = 16;
  const targetDuration = Math.min(650, Math.max(380, totalLength * 2.2));
  const totalSteps = Math.max(1, Math.floor(targetDuration / stepMs));
  const charsPerStep = Math.max(1, Math.ceil(totalLength / totalSteps));

  streamInterval = setInterval(() => {
    currentIndex = Math.min(totalLength, currentIndex + charsPerStep);
    if (textarea) {
      textarea.value = cleanText.slice(0, currentIndex);
      textarea.scrollTop = textarea.scrollHeight;
    }
    if (charCount) charCount.textContent = `${currentIndex} chars`;

    if (currentIndex >= totalLength) {
      clearInterval(streamInterval);
      streamInterval = null;
      if (textarea) textarea.value = cleanText;
      if (charCount) charCount.textContent = `${totalLength} chars`;
      syncPopupHeight(false);
    }
  }, stepMs);

  currentQuickDraft = cleanText;
  updateDeepButtonVisibility();

  if (provTag) {
    provTag.textContent = engineUsed === 'claude' ? 'Claude 3.5 Haiku' : (engineUsed === 'web_llm' ? 'WebLLM Local' : 'Free Heuristic');
  }
}

function cleanFinal(text) {
  return AiEngine.sanitizeOutreach(text);
}

function hideMessage() {
  if (streamInterval) {
    clearInterval(streamInterval);
    streamInterval = null;
  }
  const section = document.getElementById('message-section');
  if (section) section.classList.add('hidden');
  document.body.classList.remove('has-message');
  document.documentElement.classList.remove('has-message');
  currentQuickDraft = '';
  updateDeepButtonVisibility();
  syncPopupHeight(false);
}

function updateCharCount() {
  const msgEl = document.getElementById('generated-message');
  const countEl = document.getElementById('char-count');
  const len = msgEl ? msgEl.value.length : 0;
  if (countEl) countEl.textContent = `${len} chars`;
}

async function handleCopy() {
  const textarea = document.getElementById('generated-message');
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

    btn.classList.add('copied');
    btn.title = 'Copied!';
    if (copySvg) copySvg.classList.add('hidden');
    if (checkSvg) checkSvg.classList.remove('hidden');
    if (textSpan) textSpan.textContent = 'Copied!';

    setTimeout(() => {
      btn.classList.remove('copied');
      btn.title = 'Copy to clipboard';
      if (copySvg) copySvg.classList.remove('hidden');
      if (checkSvg) checkSvg.classList.add('hidden');
      if (textSpan) textSpan.textContent = 'Copy';
    }, 1800);
  }
}

function showCurrentStatus(msg, type = '') {
  const el = document.getElementById('status-message');
  if (!el) return;
  el.textContent = msg;
  el.className = `status-bar${type ? ' status-' + type : ''}`;
  el.classList.remove('hidden');
}

function clearCurrentStatus() {
  const el = document.getElementById('status-message');
  if (!el) return;
  el.classList.add('hidden');
  el.textContent = '';
}

function showStatusBanner(elementId, msg, type = '') {
  const el = document.getElementById(elementId);
  if (!el) return;
  el.textContent = msg;
  el.className = `status-bar${type ? ' status-' + type : ''}`;
  el.classList.remove('hidden');
  setTimeout(() => el?.classList.add('hidden'), 2800);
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
  if (s.webllmModel && document.getElementById('webllm-model-select')) {
    if (s.webllmModel.includes('Llama-3.2')) {
      s.webllmModel = 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC';
      chrome.storage.local.set({ webllmModel: s.webllmModel });
    }
    document.getElementById('webllm-model-select').value = s.webllmModel;
  }
  checkWebLlmModelStatus();

  const customPromptEl = document.getElementById('custom-prompt');
  if (s.customPrompt && customPromptEl) customPromptEl.value = s.customPrompt;
  const userNameEl = document.getElementById('user-name');
  if (s.userName && userNameEl) userNameEl.value = s.userName;
  const userBioEl = document.getElementById('user-bio');
  if (s.userBio && userBioEl) userBioEl.value = s.userBio;
  if (s.userLinkedinUrl) {
    const urlInput = document.getElementById('user-linkedin-url');
    if (urlInput) urlInput.value = s.userLinkedinUrl;
    const linkEl = document.getElementById('open-user-linkedin-link');
    if (linkEl) {
      linkEl.href = s.userLinkedinUrl;
      linkEl.classList.remove('hidden');
    }
  }
  const resumeLinkEl = document.getElementById('resume-link');
  if (s.resumeLink && resumeLinkEl) {
    resumeLinkEl.value = s.resumeLink;
  }

  const storedGoals = await new Promise(r => chrome.storage.local.get(['goalsConfig', 'activeGoalId'], r));
  if (storedGoals.goalsConfig && Array.isArray(storedGoals.goalsConfig.defaults)) {
    DEFAULT_GOALS.forEach(defGoal => {
      const match = storedGoals.goalsConfig.defaults.find(g => g.id === defGoal.id);
      if (match) defGoal.enabled = match.enabled !== false;
    });
    goalsConfig.defaults = JSON.parse(JSON.stringify(DEFAULT_GOALS));
    goalsConfig.custom = Array.isArray(storedGoals.goalsConfig.custom) ? storedGoals.goalsConfig.custom : [];
  }
  if (storedGoals.activeGoalId) {
    activeGoalId = storedGoals.activeGoalId;
  }

  renderFrontGoals();
  renderGoalsManager();
  updateDeepButtonVisibility();
}

function loadStoredSettings() {
  return new Promise(resolve => {
    chrome.storage.local.get([
      'appTheme', 'engineMode', 'customPrompt',
      'userApiKey', 'webllmModel',
      'userLinkedinUrl', 'userName', 'userBio', 'resumeLink', 'resumeJson', 'resumeFileName',
      'savedProfileHash', 'selfProfileData', 'approvedProfile', 'observedProfile', 'pendingProfileUpdate', 'dismissedChanges'
    ], (res) => resolve(res || {}));
  });
}

function esc(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
