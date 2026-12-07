'use strict';

/**
 * OutreachPilot Multi-Engine AI Outreach Generator
 * 
 * Supports:
 * 1. Free Local Mode: Fast, deterministic heuristic slot synthesis running 100% locally with zero server dependency.
 * 2. WebLLM Local WebGPU: Real on-device neural model inference via WebGPU with streaming.
 * 3. Anthropic Claude: Direct browser integration using user's personal Anthropic API key (BYOK).
 *
 * Strict guardrails: Zero em dashes and authentic, human-written tone.
 */

const AiEngine = (() => {

  const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
  const ANTHROPIC_MODEL = 'claude-haiku-4-5-20251001';
  const ANTHROPIC_MODEL_LABEL = 'Claude Haiku 4.5';

  /**
   * Predict optimal message type and tone from prospect profile
   * Returns recommendation, never locks user in.
   */
  function predictOutreachAttributes(profile) {
    if (!profile) return { messageType: 'Networking', tone: 'Neutral', isHighValue: false, recommendDeep: false };

    const headline = String(profile.headline || '').toLowerCase();
    const currentTitle = String(profile.currentTitle || '').toLowerCase();
    const about = String(profile.about || '').toLowerCase();
    const fullText = `${headline} ${currentTitle} ${about}`;

    // High-value connection check (Founders, C-level, Directors, Partners)
    const isHighValue = /\b(founder|co-founder|ceo|cto|cpo|cro|cmo|vp|vice president|director|head of|managing director|partner|principal)\b/i.test(fullText);

    let messageType = 'Networking';
    let tone = 'Neutral';

    if (/\b(recruiter|talent|talent acquisition|hiring|staffing|people operations|hr|people partner)\b/i.test(fullText)) {
      messageType = 'Job';
      tone = 'Neutral';
    } else if (isHighValue) {
      messageType = 'Networking';
      tone = 'Formal';
    } else if (/\b(software|engineer|developer|architect|designer|builder|maker)\b/i.test(fullText)) {
      messageType = 'Collaboration';
      tone = 'Casual';
    } else if (/\b(alumni|graduate|fellow|student|intern)\b/i.test(fullText)) {
      messageType = 'Referral';
      tone = 'Casual';
    }

    return {
      messageType,
      tone,
      isHighValue,
      recommendDeep: isHighValue // Suggests Deep Mode without forcing it
    };
  }

  /**
   * Detect whether an AI model generated a refusal message (e.g. safety classifier trigger)
   */
  function isSafetyRefusal(text) {
    if (!text || typeof text !== 'string') return false;
    const s = text.trim().toLowerCase();
    const refusalPrefix = /^(i (cannot|can't|am unable to|am sorry|apologize)|as an ai|i'm sorry|sorry, but|i am not able)/i;
    const refusalTrigger = /(cannot|can't|unable|sorry|scam|policy|guidelines|violat|unethical|safety|harmful)/i;
    return refusalPrefix.test(s) && refusalTrigger.test(s);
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

    // 5. Post engagement calls and sponsored / promoted markers
    if (/like\s+and\s+comment|repost\s+this|view\s+full\s+post|comment\s+below/i.test(s)) return true;
    if (/\b(promoted\s+post|sponsored\s+post)\b/i.test(s) || /promoted\s*·/i.test(s) || /sponsored\s*·/i.test(s)) return true;
    if (/\bagree\??\b/i.test(s) && (s.includes('comment') || s.includes('share') || s.includes('thoughts') || s.includes('below'))) return true;

    return false;
  }

  /**
   * Authoritatively resolve whether outreach target is a connection note or normal DM.
   * Explicit parameter is strictly authoritative when boolean.
   * Prospect connection properties are only inspected when explicitValue is genuinely absent.
   */
  function resolveIsConnectionNote(explicitValue, prospect) {
    if (typeof explicitValue === 'boolean') {
      return explicitValue;
    }
    if (prospect && typeof prospect.isConnectionNote === 'boolean') {
      return prospect.isConnectionNote;
    }
    if (prospect) {
      if (prospect.connectionStatus === 'connected' || prospect.connectionStatus === '1st' || prospect.is1stDegree === true) {
        return false;
      }
      if (prospect.hasConnectButton === true || prospect.connectionStatus === 'not_connected' || prospect.connectionStatus === '2nd' || prospect.connectionStatus === '3rd') {
        return true;
      }
    }
    return false;
  }

  function hasRemoveLinkRequest(text = '') {
    if (!text || typeof text !== 'string') return false;
    return /\b(?:remove|no|without|don['’]?t\s+include|do\s+not\s+include|omit|exclude|skip|delete|hide|leave\s+out)\b.*?\b(?:links?|urls?|resume|resumes|cv|site|website|portfolio|github)\b/i.test(text)
      || /\b(?:links?|urls?|resume|resumes|cv|site|website|portfolio|github)\b.*?\b(?:removed?|excluded?|omitted?|off|out)\b/i.test(text)
      || /\b(?:no\s+links?|no\s+resume|no\s+cv|no\s+site|no\s+website|no\s+portfolio|no\s+url)\b/i.test(text)
      || /\b(?:remove\s+link|remove\s+resume|remove\s+site|remove\s+url|remove\s+portfolio)\b/i.test(text);
  }

  function hasAddLinkRequest(text = '') {
    if (!text || typeof text !== 'string') return false;
    if (hasRemoveLinkRequest(text)) return false;
    return /\b(?:add|include|attach|share|with|send|provide|link|mention|drop|put)\b.*?\b(?:links?|urls?|resume|resumes|cv|site|website|portfolio|github)\b/i.test(text)
      || /\b(?:with\s+resume|with\s+link|with\s+portfolio|with\s+site)\b/i.test(text)
      || /\b(?:resume\s+link|portfolio\s+link|website\s+link|site\s+link)\b/i.test(text);
  }

  function extractCustomUrl(text = '') {
    if (!text || typeof text !== 'string') return '';
    const match = text.match(/https?:\/\/[^\s),]+/i);
    return match ? match[0] : '';
  }

  function extractJobId(text = '') {
    if (!text || typeof text !== 'string') return '';
    const m = text.match(/(?:job\s*(?:id|req|opening|code)?[:\s#]*|req[:\s#]*|#)\s*([A-Za-z0-9_-]+)/i);
    return m ? m[1] : '';
  }

  function hasResumeRequest(text = '') {
    return hasAddLinkRequest(text);
  }

  function stripLinkDirectives(text = '') {
    if (!text || typeof text !== 'string') return '';
    let cleaned = text;

    // Strip full URLs if present
    cleaned = cleaned.replace(/https?:\/\/[^\s),]+/gi, '');

    // Strip directive phrases like "add link", "please add resume", "include link", "remove link", "no link", "with resume"
    cleaned = cleaned.replace(/\b(?:please\s+)?(?:add|include|attach|share|with|send|provide|mention|drop|put|remove|omit|exclude|delete|skip|hide)\s+(?:my\s+|the\s+|a\s+)?(?:resume|resumes|cv|site|website|portfolio|links?|urls?)(?:\s+link)?\b/gi, '');
    cleaned = cleaned.replace(/\b(?:resume|portfolio|website|site|links?|urls?)\s+(?:links?|urls?|removed?|excluded?|omitted?|off|out)\b/gi, '');
    cleaned = cleaned.replace(/\b(?:no\s+(?:links?|resume|site|website|portfolio|cv|url))\b/gi, '');
    cleaned = cleaned.replace(/\b(?:and|also|with|plus)\s*$/gi, '');
    cleaned = cleaned.replace(/^\s*(?:and|also|with|plus)\s*/gi, '');

    // Clean trailing punctuation and spaces
    cleaned = cleaned.replace(/^[:\s,-]+|[:\s,-]+$/g, '').trim();
    return cleaned;
  }

  function resolveOutreachLink({ user = {}, extraContext = '', customPrompt = '', messageType = '', resumeLink = '' } = {}) {
    const userWantsRemoval = hasRemoveLinkRequest(extraContext) || hasRemoveLinkRequest(customPrompt);
    const userWantsAddition = hasAddLinkRequest(extraContext) || hasAddLinkRequest(customPrompt);
    const mType = (messageType || '').toLowerCase();
    const isJobOrRef = mType.includes('job') || mType.includes('referral');

    const wantsLink = !userWantsRemoval && (userWantsAddition || isJobOrRef);
    const customUrl = extractCustomUrl(extraContext) || extractCustomUrl(customPrompt);
    const effectiveUrl = (customUrl || resumeLink || user?.resumeLink || '').trim();
    const isValidUrl = Boolean(effectiveUrl && /^https?:\/\/[^\s.]+\.\S+/i.test(effectiveUrl));

    return {
      userWantsRemoval,
      userWantsAddition,
      wantsLink,
      effectiveUrl: isValidUrl ? effectiveUrl : '',
      isValidUrl
    };
  }

  /**
   * Dynamic prompt generator directly grounded in authentic LinkedIn outreach.
   * Differentiates strictly between:
   *   - Connection request note: VERY SHORT NOTE, <= 700 characters TOTAL hard cap.
   *   - Normal LinkedIn DM: concise and natural, maximum 700 chars and 150 words total.
   */
  function buildSystemPrompt({ prospect = {}, user = {}, messageType = 'Networking', tone = 'Neutral', customPrompt = '', resumeLink = '', isConnectionNote = undefined, extraContext = '' } = {}) {
    const p = normalizeProfile(prospect);
    const isConn = resolveIsConnectionNote(isConnectionNote, prospect);
    const pFirstName = p.firstName || 'there';
    const pTitle = (p.currentTitle && !isDateString(p.currentTitle)) ? p.currentTitle.trim() : (p.headline || '');
    const pCompany = (p.currentCompany && !isDateString(p.currentCompany)) ? p.currentCompany.trim() : '';
    const uName = formatSenderName((user.userName || '').trim()) || '';

    const mType = (messageType || '').toLowerCase();
    const isJob = mType.includes('job');
    const isRef = mType.includes('referral');
    const isCollab = mType.includes('collab');

    const linkMeta = resolveOutreachLink({ user, extraContext, customPrompt, messageType, resumeLink });
    const wantsResume = linkMeta.wantsLink;
    const isValidResumeUrl = linkMeta.isValidUrl;
    const cleanExtra = stripLinkDirectives(extraContext);
    const uResume = linkMeta.effectiveUrl;

    let roleStr = '';
    if (pTitle && pCompany) {
      roleStr = pTitle.toLowerCase().includes(pCompany.toLowerCase()) ? pTitle : `${pTitle} at ${pCompany}`;
    } else if (pTitle) {
      roleStr = pTitle;
    } else if (pCompany) {
      roleStr = `the team at ${pCompany}`;
    } else {
      roleStr = 'the team';
    }

    let workIntro = '';
    if (pTitle && pCompany) {
      const titleWithCo = pTitle.toLowerCase().includes(pCompany.toLowerCase()) ? pTitle : `${pTitle} at ${pCompany}`;
      workIntro = `I noticed your work as ${titleWithCo}.`;
    } else if (pTitle) {
      workIntro = `I noticed your work as ${pTitle}.`;
    } else if (pCompany) {
      workIntro = `I have been following what you and the team are building at ${pCompany}.`;
    } else {
      workIntro = `I came across your profile and wanted to reach out.`;
    }

    const firstPost = (p.recentPosts && p.recentPosts.length) ? p.recentPosts[0] : '';
    const hasRealPost = !isJob && !isRef && firstPost && isRealPost(firstPost, p.headline);

    let sentence1Guide = '';
    if (hasRealPost) {
      sentence1Guide = `Sentence 1: Start directly with "I saw your recent post regarding \\"${truncate(firstPost, 75)}\\" and found your thoughts really interesting."`;
    } else {
      sentence1Guide = `Sentence 1: Start directly with "${workIntro}"`;
    }

    const co = pCompany || 'your company';
    const jobId = extractJobId(cleanExtra || customPrompt);
    const isOnlyJobId = /^(?:(?:please\s+)?(?:add|include|mention|put|use|focus\s+on)\s+)?(?:job\s*(?:id|req)?[:\s#]*|req[:\s#]*|#)\s*[A-Za-z0-9_-]+$/i.test(cleanExtra.trim());

    let goalSpec = '';
    let resumeInstruction = '';
    if (isJob) {
      if (jobId && isOnlyJobId) {
        goalSpec = `Sentence 2: Start directly with "I am interested in exploring the opening (Job ID: ${jobId}) at ${co} and would love to have a brief conversation regarding potential openings."`;
      } else {
        goalSpec = `Sentence 2: Start directly with "I am interested in exploring relevant opportunities at ${co} and would love to have a brief conversation regarding potential openings."`;
      }
    } else if (isRef) {
      if (jobId && isOnlyJobId) {
        goalSpec = `Sentence 2: Start directly with "I would be grateful for your advice on team opportunities (Job ID: ${jobId}) at ${co} or to be considered for a referral."`;
      } else {
        goalSpec = `Sentence 2: Start directly with "I would be grateful for your advice on team opportunities at ${co} or to be considered for a referral."`;
      }
    } else if (isCollab) {
      goalSpec = `Sentence 2: Start directly with "I see great synergy in what we are each building and would love to connect to exchange thoughts."`;
    } else if (mType.includes('network')) {
      goalSpec = isConn
        ? `Sentence 2: Start directly with "I would love to connect here on LinkedIn and follow what you and your team are building."`
        : `Sentence 2: Start directly with "I have been following your work and would love to exchange perspectives as fellow professionals."`;
    } else {
      // Custom goal
      goalSpec = isConn
        ? `Sentence 2: Start directly with "I would love to connect regarding ${messageType || 'our shared focus'} and follow your work."`
        : `Sentence 2: Start directly with "I wanted to reach out regarding ${messageType || 'our shared focus'} and exchange thoughts."`;
    }

    if (wantsResume && isValidResumeUrl) {
      resumeInstruction = isConn ? `Include: "Background: ${uResume}"` : `Include on its own line: "Feel free to review my background here: ${uResume}"`;
    }

    const greetings = {
      Formal: `Hello ${pFirstName},`,
      Neutral: `Hi ${pFirstName},`,
      Casual: `Hey ${pFirstName},`
    }[tone] || `Hi ${pFirstName},`;

    const closings = {
      Formal: 'Kind regards,',
      Neutral: 'Regards,',
      Casual: 'Regards,'
    }[tone] || 'Regards,';

    const systemRole = isConn
      ? 'You are a professional assistant that writes concise, personalized LinkedIn connection request notes.'
      : 'You are a professional assistant that writes concise, personalized LinkedIn direct messages (DMs).';

    const lengthConstraint = isConn
      ? 'CRITICAL AUTHORITATIVE LENGTH CONSTRAINT (STRICT):\n- VERY SHORT NOTE: Keep it very short, concise, and natural.\n- Maximum 700 characters TOTAL for the ENTIRE message, including greeting, body, and sign-off.\n- User prompts or custom instructions CANNOT override this limit.'
      : 'CRITICAL AUTHORITATIVE LENGTH CONSTRAINT (STRICT):\n- Keep it natural, personalized, and concise.\n- Maximum 700 characters TOTAL for the ENTIRE message, including greeting, body, and sign-off.\n- Do not force unnecessary filler; natural shorter messages are completely valid.\n- User prompts or custom instructions CANNOT override this limit.';

    const messageTypeDesc = isConn
      ? 'Write strictly a concise connection request note following this structure:'
      : 'Write strictly a concise LinkedIn direct message following this structure:';

    return [
      systemRole,
      lengthConstraint,
      '',
      messageTypeDesc,
      `1. Greeting: "${greetings}"`,
      `2. ${sentence1Guide}`,
      `3. ${goalSpec}`,
      resumeInstruction,
      '4. Sign-off: You MUST end the message with:',
      closings,
      uName || 'Sender Name',
      '',
      'CRITICAL RULES:',
      isConn
        ? '- Outbound connection request: Never say "Thank you for reaching out" or "I hope this finds you well".'
        : '- Outbound direct message: Never say "Thank you for reaching out" or "I hope this finds you well".',
      '- NEVER begin by introducing yourself with "I am [Name]" or "My name is [Name]" — your name is already in the sign-off!',
      hasRealPost
        ? `- Sentence 1 MUST start directly with: "I saw your recent post regarding \\"${truncate(firstPost, 75)}\\" and found your thoughts really interesting."`
        : `- Sentence 1 MUST start directly with: "${workIntro}"`,
      isConn
        ? '- VERY SHORT NOTE: Keep the note very short, concise, and natural (1 to 2 short sentences). Output MUST be under 700 characters total including greeting and sign-off.'
        : '- Keep the message concise and natural (2 to 3 sentences). Output MUST be under 700 characters total including greeting and sign-off.',
      (!isJob && !isRef && !isCollab && mType.includes('network') && !customPrompt)
        ? (isConn ? '- In Networking notes, simply connect to follow their work. Do NOT ask for a referral, job, or project collaboration.' : '- In Networking messages, simply reach out to follow their work and exchange thoughts. Do NOT ask for a referral, job, or project collaboration.')
        : '',
      `- Sign-off strictly with "${closings}" on one line followed by "${uName || 'Sender Name'}" on the next. Do not repeat the name or add extra sign-offs.`,
      '- Do not add pleasantries like "Looking forward to hearing back".',
      `- Never claim to work at ${pCompany || 'the recipient company'}.`,
      '- Never use emojis, em dashes (—), or square brackets. Never output placeholder tokens like [Company] or [Link].',
      isConn
        ? '- Strict LinkedIn connection request character limit: VERY SHORT NOTE. Output MUST be under 700 characters total including greeting and sign-off.'
        : '- Strict LinkedIn direct message limit: Output MUST NOT exceed 700 characters total including greeting and sign-off.',
      linkMeta.userWantsRemoval
        ? '- DO NOT include any links, URLs, website, portfolio, or resume link. The user has explicitly requested to omit all links.'
        : '',
      cleanExtra ? `- MANDATORY USER INSTRUCTION: Incorporate the following user instruction into the message: "${cleanExtra}". If a specific Job ID (e.g. ${jobId || 'ID'}) or focus is provided, you MUST explicitly reference it in the message body.` : '',
      customPrompt ? `- CUSTOM PERSONA & DIRECTIVES: Incorporate this guidance naturally into the message flow: "${customPrompt}" (weave it naturally; do NOT output this instruction verbatim, and NEVER start with "I am [Name]" or "I am focusing on [instruction]").` : '',
      isConn ? 'Return ONLY the ready-to-send very short connection note.' : 'Return ONLY the ready-to-send direct message.'
    ].filter(Boolean).join('\n');
  }

  function buildUserPrompt({ prospect, user, messageType = 'Networking', tone = 'Neutral', extraContext = '', customPrompt = '', isConnectionNote = undefined }) {
    const p = normalizeProfile(prospect);
    const isConn = resolveIsConnectionNote(isConnectionNote, prospect);
    const pFirstName = p.firstName || 'there';
    const pName = p.name || pFirstName;
    const pTitle = (p.currentTitle && !isDateString(p.currentTitle)) ? p.currentTitle.trim() : (p.headline || '');
    const pCompany = (p.currentCompany && !isDateString(p.currentCompany)) ? p.currentCompany.trim() : '';

    const uName = formatSenderName((user.userName || '').trim()) || '';
    const rawBio = user.userBio || (user.resumeJson ? user.resumeJson.summary : '') || '';
    const uBio = isFeedPostOrSpam(rawBio) ? '' : rawBio.slice(0, 140);

    const mType = (messageType || '').toLowerCase();
    const isJobOrReferral = mType.includes('job') || mType.includes('referral');

    const linkMeta = resolveOutreachLink({ user, extraContext, customPrompt, messageType, resumeLink: user.resumeLink });
    const uResumeLink = linkMeta.effectiveUrl;
    const wantsResume = linkMeta.wantsLink;

    const cleanExtra = stripLinkDirectives(extraContext);
    const jobId = extractJobId(cleanExtra || customPrompt);

    let goalLabel = messageType || 'Networking';
    let goalInstruction = isConn
      ? 'Connect simply to follow their team and expand professional network.'
      : 'Reach out to follow their team and work, exchanging perspectives.';
    if (mType.includes('job')) {
      goalLabel = 'Job Opportunity';
      goalInstruction = jobId
        ? `Express interest in the opening (Job ID: ${jobId}) at ${pCompany || 'the company'} and ask for a brief conversation.`
        : `Express interest in potential openings at ${pCompany || 'the company'} and ask for a brief conversation.`;
    } else if (mType.includes('referral')) {
      goalLabel = 'Referral';
      goalInstruction = jobId
        ? `Inquire about advice on team opportunities (Job ID: ${jobId}) at ${pCompany || 'the company'} or a referral consideration.`
        : `Inquire about advice on team opportunities at ${pCompany || 'the company'} or a referral consideration.`;
    } else if (mType.includes('collab')) {
      goalLabel = 'Collab';
      goalInstruction = `Highlight synergy in what you are each building and propose connecting to exchange thoughts.`;
    } else if (!mType.includes('network') && messageType) {
      goalLabel = messageType;
      goalInstruction = `Reach out regarding ${messageType} and explore mutual synergies.`;
    }

    const pRoleCompany = pTitle && pCompany
      ? (pTitle.toLowerCase().includes(pCompany.toLowerCase()) ? pTitle : `${pTitle} at ${pCompany}`)
      : (pTitle || pCompany || 'Professional');

    let postLine = '';
    if (!isJobOrReferral && p.recentPosts && p.recentPosts.length && isRealPost(p.recentPosts[0], p.headline)) {
      postLine = `Recent Professional Post: "${truncate(p.recentPosts[0], 75)}"`;
    }

    let extraLine = '';
    if (cleanExtra && !cleanExtra.startsWith('Role:') && !cleanExtra.startsWith('Organization:')) {
      extraLine = /job|role|opening|position|req|id|#\d+/i.test(cleanExtra)
        ? `User Target Role / Job ID (MUST be mentioned): ${cleanExtra}`
        : `User Context / Instruction (MUST be incorporated): ${cleanExtra}`;
    }

    const taskInstruction = isConn
      ? `Write a VERY SHORT LinkedIn connection request note to ${pFirstName} now (VERY SHORT NOTE, maximum 700 characters total). Start with the greeting to ${pFirstName}, then sentence 1 about ${pFirstName}'s work, then sentence 2 to connect${jobId ? ` (mentioning Job ID: ${jobId})` : ''}, followed by sign-off. Return ONLY the final ready-to-send note directly to ${pFirstName}. Do NOT mention instructions or goals.`
      : `Write the LinkedIn direct message (DM) to ${pFirstName} now (keep it concise and natural, maximum 700 characters total). Start with the greeting to ${pFirstName}, then sentence 1 about ${pFirstName}'s work, then relevant background or synergy${jobId ? ` (mentioning Job ID: ${jobId})` : ''}, followed by the ask and sign-off. Return ONLY the final ready-to-send message. Do NOT mention instructions or goals.`;

    return [
      `Recipient: ${pName} (${pRoleCompany})`,
      pCompany ? `Company: ${pCompany}` : '',
      postLine,
      `Sender: ${uName}`,
      uBio ? `Sender Focus (shared interest only, NEVER start with "I am [Name]"): ${uBio}` : '',
      linkMeta.userWantsRemoval ? 'Link Directive: Do NOT include any links, URLs, portfolio, or resume.' : ((wantsResume && uResumeLink) ? `Resume Link: ${uResumeLink}` : ''),
      extraLine,
      `Goal: ${goalLabel} (${goalInstruction})`,
      customPrompt ? `Custom Persona / Directives: ${customPrompt}` : '',
      taskInstruction
    ].filter(Boolean).join('\n');
  }

  /**
   * Build prompts for on-device Small Language Models (WebLLM)
   */
  function buildWebLlmPrompts({ prospect, user, messageType = 'Networking', tone = 'Neutral', customPrompt = '', extraContext = '', isConnectionNote = undefined }) {
    const isConn = resolveIsConnectionNote(isConnectionNote, prospect);
    const systemPrompt = buildSystemPrompt({ prospect, user, messageType, tone, customPrompt, extraContext, resumeLink: user?.resumeLink, isConnectionNote: isConn });
    const userPrompt = buildUserPrompt({ prospect, user, messageType, tone, extraContext, customPrompt, isConnectionNote: isConn });
    return { systemPrompt, userPrompt };
  }

  const CLOSING_PHRASES = [
    'Kind regards',
    'Best regards',
    'Warm regards',
    'Thank you',
    'Sincerely',
    'Regards',
    'Thanks',
    'Cheers',
    'Best'
  ];

  function canonicalizeClosing(str, defaultClosing = 'Regards') {
    if (!str) return defaultClosing;
    const clean = str.trim().replace(/[,:]+$/, '').trim();
    for (const c of CLOSING_PHRASES) {
      if (clean.toLowerCase() === c.toLowerCase()) return c;
    }
    return defaultClosing;
  }

  function isLikelyName(str, senderVal) {
    if (!str) return false;
    const s = str.trim();
    if (/[.!?]$/.test(s)) return false;
    if (senderVal && (
      s.toLowerCase() === senderVal.toLowerCase() ||
      senderVal.toLowerCase().includes(s.toLowerCase()) ||
      s.toLowerCase().includes(senderVal.toLowerCase())
    )) {
      return true;
    }
    const words = s.split(/\s+/);
    if (words.length === 0 || words.length > 4) return false;
    const stopWords = new Set(['for', 'to', 'with', 'and', 'the', 'a', 'an', 'in', 'on', 'at', 'your', 'my', 'this', 'that', 'from', 'as', 'is', 'it', 'me', 'you', 'connecting', 'sharing', 'reaching', 'considering']);
    for (const w of words) {
      if (stopWords.has(w.toLowerCase())) return false;
      if (!/^[A-Za-z][a-zA-Z'-]*$/.test(w)) return false;
    }
    return true;
  }

  /**
   * Centralized sign-off and closing normalization.
   * Guarantees exactly one closing and exactly one sender name in proper two-line format.
   */
  function normalizeSignOff(text, context = {}) {
    if (!text || typeof text !== 'string') return '';
    const user = context.user || {};
    const senderVal = (user.userName || '').trim();
    const defaultClosing = context.closing || (context.tone === 'Formal' ? 'Kind regards' : 'Regards');

    const closingRegexStr = '(?:Kind\\s+regards|Best\\s+regards|Warm\\s+regards|Thank\\s+you|Sincerely|Regards|Thanks|Cheers|Best)';

    let working = text.trim();

    // 1. Check if there is an inline sign-off at the very end of the text on the final sentence:
    // e.g. '...would love to connect. Thanks, Vansh' or '...would love to connect. Regards, Vansh'
    const inlineSignoffRegex = new RegExp('([.!?])\\s*(' + closingRegexStr + ')(?:[,:]?\\s+([^\n.!?]+))?\\s*$', 'i');
    const inlineMatch = working.match(inlineSignoffRegex);
    if (inlineMatch) {
      const closing = inlineMatch[2];
      const candidateName = (inlineMatch[3] || '').trim();
      if (!candidateName || isLikelyName(candidateName, senderVal)) {
        const before = working.slice(0, inlineMatch.index + 1);
        working = before + '\n\n' + closing + (candidateName ? ',\n' + candidateName : '');
      }
    }

    // 2. Parse from the end of the text backwards to collect all trailing sign-off items (closings and sender names)
    const lines = working.split('\n');
    const trailingSignoffs = [];
    const bodyLines = [...lines];

    const singleClosingRegex = new RegExp('^\\s*(' + closingRegexStr + ')[,:]?\\s*$', 'i');
    const closingWithNameRegex = new RegExp('^\\s*(' + closingRegexStr + ')[,:]?\\s+([^\n]+)\\s*$', 'i');

    while (bodyLines.length > 0) {
      const lastLine = bodyLines[bodyLines.length - 1].trim();
      if (!lastLine) {
        bodyLines.pop();
        continue;
      }

      // Strip stray single-character/short trailing artifacts generated after signoff (e.g. 'd', '.', '-')
      if (lastLine.length <= 2 && bodyLines.length > 1) {
        let prevNonEmpty = '';
        for (let k = bodyLines.length - 2; k >= 0; k--) {
          const prev = bodyLines[k].trim();
          if (prev) { prevNonEmpty = prev; break; }
        }
        if (prevNonEmpty && (isLikelyName(prevNonEmpty, senderVal) || singleClosingRegex.test(prevNonEmpty))) {
          bodyLines.pop();
          continue;
        }
      }

      // A. Check if lastLine is a closing alone (e.g. 'Thanks,' or 'Regards')
      const matchSingle = lastLine.match(singleClosingRegex);
      if (matchSingle) {
        trailingSignoffs.unshift({ type: 'closing', value: matchSingle[1] });
        bodyLines.pop();
        continue;
      }

      // B. Check if lastLine is closing with name (e.g. 'Thanks, Vansh' or 'Regards Vansh')
      const matchClosingName = lastLine.match(closingWithNameRegex);
      if (matchClosingName && isLikelyName(matchClosingName[2], senderVal)) {
        trailingSignoffs.unshift({ type: 'name', value: matchClosingName[2] });
        trailingSignoffs.unshift({ type: 'closing', value: matchClosingName[1] });
        bodyLines.pop();
        continue;
      }

      // C. Check if lastLine is just the sender name
      if (isLikelyName(lastLine, senderVal)) {
        const isSender = Boolean(senderVal && (
          lastLine.toLowerCase() === senderVal.toLowerCase() ||
          senderVal.toLowerCase().includes(lastLine.toLowerCase()) ||
          lastLine.toLowerCase().includes(senderVal.toLowerCase())
        ));

        // Check if preceding non-empty line is a closing phrase (e.g. 'Warm regards,\nVANSH')
        let hasPrecedingClosing = false;
        for (let j = bodyLines.length - 2; j >= 0; j--) {
          const prev = bodyLines[j].trim();
          if (!prev) continue;
          if (prev.match(singleClosingRegex)) {
            hasPrecedingClosing = true;
          }
          break;
        }

        if (isSender || trailingSignoffs.length > 0 || hasPrecedingClosing) {
          trailingSignoffs.unshift({ type: 'name', value: lastLine });
          bodyLines.pop();
          continue;
        }
      }

      // If neither closing nor name, we have reached the end of the message body!
      break;
    }

    // Determine the chosen closing: preserve the FIRST valid closing in the trailing block
    let chosenClosing = '';
    let chosenName = '';

    for (const item of trailingSignoffs) {
      if (item.type === 'closing' && !chosenClosing) {
        chosenClosing = canonicalizeClosing(item.value, defaultClosing);
      } else if (item.type === 'name' && !chosenName) {
        chosenName = item.value.trim();
      }
    }

    if (!chosenClosing) {
      chosenClosing = defaultClosing;
    }

    // Determine final sender name
    let finalSender = senderVal || chosenName;
    if (senderVal && chosenName) {
      if (senderVal.toLowerCase().includes(chosenName.toLowerCase()) || chosenName.toLowerCase().includes(senderVal.toLowerCase())) {
        finalSender = senderVal;
      }
    }

    const cleanBody = bodyLines.join('\n').trim();

    if (finalSender) {
      return cleanBody + '\n\n' + chosenClosing + ',\n' + finalSender;
    } else {
      return cleanBody + '\n\n' + chosenClosing + ',';
    }
  }

  function countWords(str) {
    if (!str || typeof str !== 'string') return 0;
    const matches = str.trim().match(/\S+/g);
    return matches ? matches.length : 0;
  }

  function validateMessageLength(text, { isConnectionNote = false } = {}) {
    if (!text || typeof text !== 'string') {
      return {
        valid: false,
        charCount: 0,
        wordCount: 0,
        exceedsCharLimit: false,
        exceedsWordLimit: false,
        hardCharLimit: 700,
        hardWordLimit: 150
      };
    }
    const charCount = text.length;
    const wordCount = countWords(text);
    const hardCharLimit = 700;
    const hardWordLimit = 150;

    const exceedsCharLimit = charCount > hardCharLimit;
    const exceedsWordLimit = hardWordLimit !== null ? wordCount > hardWordLimit : false;
    const valid = !exceedsCharLimit && !exceedsWordLimit;

    return {
      valid,
      charCount,
      wordCount,
      exceedsCharLimit,
      exceedsWordLimit,
      hardCharLimit,
      hardWordLimit
    };
  }

  function splitIntoSentences(text) {
    if (!text || typeof text !== 'string') return [];
    const clean = text.trim();
    if (!clean) return [];
    // Match complete sentences ending in . ! or ? or trailing text
    const matches = clean.match(/[^.!?]+[.!?]+(?:\s+|$)|[^.!?]+$/g);
    if (!matches) return [clean];
    return matches.map(s => s.trim()).filter(Boolean);
  }

  function isSignOffBlock(block, senderName = '') {
    if (!block || typeof block !== 'string') return false;
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    if (lines.length === 0 || lines.length > 3) return false;
    const firstLine = lines[0];
    const closingRegexStr = '^(?:Kind\\s+regards|Best\\s+regards|Warm\\s+regards|Thank\\s+you|Sincerely|Regards|Thanks|Cheers|Best)[,:]?\\s*(.*)$';
    return new RegExp(closingRegexStr, 'i').test(firstLine);
  }

  function parseMessageComponents(text, senderName = '') {
    let greeting = '';
    let signoff = '';
    let body = '';

    let trimmed = text.trim();
    // Normalize greeting separator so greeting is always isolated by double newline
    trimmed = trimmed.replace(/^(\s*(?:Hi|Hello|Hey|Dear)[^\n,]*[,!:])\s*\n(?!\n)/i, '$1\n\n');

    const parts = trimmed.split('\n\n');

    if (parts.length >= 3) {
      const first = parts[0].trim();
      const last = parts[parts.length - 1].trim();

      if (/^(?:Hi|Hello|Hey|Dear)\b/i.test(first) && first.length < 80) {
        greeting = first;
      }
      if (isSignOffBlock(last, senderName)) {
        signoff = last;
      }

      const startIdx = greeting ? 1 : 0;
      const endIdx = signoff ? parts.length - 1 : parts.length;
      body = parts.slice(startIdx, endIdx).join('\n\n').trim();
    } else if (parts.length === 2) {
      const first = parts[0].trim();
      const second = parts[1].trim();

      const firstIsGreeting = /^(?:Hi|Hello|Hey|Dear)\b/i.test(first) && first.length < 80;
      const secondIsSignoff = isSignOffBlock(second, senderName);

      if (firstIsGreeting && secondIsSignoff) {
        greeting = first;
        signoff = second;
        body = '';
      } else if (firstIsGreeting) {
        greeting = first;
        body = second;
      } else if (secondIsSignoff) {
        body = first;
        signoff = second;
      } else {
        body = trimmed;
      }
    } else {
      const lines = trimmed.split('\n').map(l => l.trim()).filter(Boolean);
      if (lines.length >= 3 && /^(?:Hi|Hello|Hey|Dear)\b/i.test(lines[0]) && lines[0].length < 80) {
        greeting = lines[0];
        const lastLine = lines[lines.length - 1];
        const prevLine = lines[lines.length - 2];
        if (isSignOffBlock(prevLine + '\n' + lastLine, senderName)) {
          signoff = prevLine + '\n' + lastLine;
          body = lines.slice(1, lines.length - 2).join(' ').trim();
        } else if (isSignOffBlock(lastLine, senderName)) {
          signoff = lastLine;
          body = lines.slice(1, lines.length - 1).join(' ').trim();
        } else {
          body = lines.slice(1).join(' ').trim();
        }
      } else {
        body = trimmed;
      }
    }

    return { greeting, body, signoff };
  }

  /**
   * Centralized final-output length enforcement function.
   * Hard limits:
   *  - Connection request note: VERY SHORT NOTE, 700 characters max
   *  - Normal DM: 700 characters max, 150 words max
   *
   * Preserves greeting, sign-off, and complete sentences without dangling punctuation.
   */
  function enforceFinalLength(text, options = {}) {
    if (!text || typeof text !== 'string') return '';
    const isConn = resolveIsConnectionNote(options.isConnectionNote, options.prospect);
    const maxChars = options.maxChars || 700;
    const maxWords = options.maxWords || 150;

    const cleanText = text.trim();
    if (cleanText.length <= maxChars && countWords(cleanText) <= maxWords) {
      return cleanText;
    }

    const prospect = options.prospect || {};
    const user = options.user || {};
    const senderName = formatSenderName((user.userName || '').trim());
    const companyVal = (prospect.currentCompany && !isDateString(prospect.currentCompany)) ? prospect.currentCompany.trim() : '';

    // Step 1: Parse message components (greeting, body, sign-off)
    let { greeting, body, signoff } = parseMessageComponents(cleanText, senderName);

    // Split body into sentences
    let sentences = splitIntoSentences(body);

    // Assemble message from parts
    function assemble(sArr, gStr, soStr) {
      const parts = [];
      if (gStr) parts.push(gStr);
      const bText = sArr.join(' ').trim();
      if (bText) parts.push(bText);
      if (soStr) parts.push(soStr);
      return parts.join('\n\n').trim();
    }

    // Try full sentences backwards from all sentences down to 1
    for (let count = sentences.length; count >= 1; count--) {
      const candidateSentences = sentences.slice(0, count);
      const candidate = assemble(candidateSentences, greeting, signoff);
      if (candidate.length <= maxChars && countWords(candidate) <= maxWords) {
        return candidate;
      }
    }

    // If even s[0] with greeting + sign-off exceeds maxChars or maxWords:
    // Try with a compacted sign-off (e.g. "Kind regards,\nChristopher Montgomery" -> "Regards,\nChristopher")
    let compactSignoff = signoff;
    if (signoff) {
      const soLines = signoff.split('\n').map(l => l.trim()).filter(Boolean);
      const closeWord = soLines[0] ? soLines[0].replace(/[,:]*$/, '') : 'Regards';
      const nameWord = senderName ? senderName.split(/\s+/)[0] : (soLines[1] ? soLines[1].split(/\s+/)[0] : '');
      const candidateSo = nameWord ? `${closeWord},\n${nameWord}` : `${closeWord},`;

      for (let count = sentences.length; count >= 1; count--) {
        const candidateSentences = sentences.slice(0, count);
        const candidate = assemble(candidateSentences, greeting, candidateSo);
        if (candidate.length <= maxChars && countWords(candidate) <= maxWords) {
          return candidate;
        }
      }
      compactSignoff = candidateSo;
    }

    // If still exceeds, try clause-splitting on the first sentence
    if (sentences.length > 0) {
      const firstSentence = sentences[0];
      const clauseDelims = /([,;]\s+(?:and|but|while|so|to)\s+|[,;]\s+)/i;
      const rawTokens = firstSentence.split(clauseDelims);
      if (rawTokens.length > 1) {
        let progressive = '';
        const clauseCandidates = [];
        for (let i = 0; i < rawTokens.length; i++) {
          if (clauseDelims.test(rawTokens[i])) continue;
          progressive += (progressive ? ' ' : '') + rawTokens[i].trim();
          const cleanClause = progressive.replace(/[,\s;:—-]+$/, '') + '.';
          clauseCandidates.push(cleanClause);
        }

        for (let j = clauseCandidates.length - 1; j >= 0; j--) {
          const candidateClause = clauseCandidates[j];
          const candidate = assemble([candidateClause], greeting, compactSignoff);
          if (candidate.length <= maxChars && countWords(candidate) <= maxWords) {
            return candidate;
          }
          const candidateMinSo = assemble([candidateClause], greeting, 'Regards,');
          if (candidateMinSo.length <= maxChars && countWords(candidateMinSo) <= maxWords) {
            return candidateMinSo;
          }
        }
      }
    }

    // Fallback: If no complete sentence fits, provide a natural, concise, meaningful sentence
    const fallbackSentence = companyVal
      ? `I noticed your work at ${companyVal} and wanted to connect.`
      : 'I noticed your work and wanted to connect.';

    const fallbackCandidate = assemble([fallbackSentence], greeting, compactSignoff);
    if (fallbackCandidate.length <= maxChars && countWords(fallbackCandidate) <= maxWords) {
      return fallbackCandidate;
    }

    const minFallback = assemble([fallbackSentence], greeting, 'Regards,');
    if (minFallback.length <= maxChars && countWords(minFallback) <= maxWords) {
      return minFallback;
    }

    const bareCandidate = `${greeting}\n\n${fallbackSentence}`;
    if (bareCandidate.length <= maxChars) {
      return bareCandidate;
    }

    return fallbackSentence.slice(0, maxChars);
  }

  function trimForConnectionNote(text, maxChars = 700) {
    return enforceFinalLength(text, { isConnectionNote: true, maxChars });
  }

  function escapeRegExp(string) {
    return String(string || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /**
   * Strictly sanitize generated outreach to ensure no em dashes, ugly unicode artifacts,
   * meta-talk, inbound confusion, reprompt leakage, or emojis survive.
   */
  function sanitizeOutreach(text, context = {}) {
    if (!text || typeof text !== 'string') return '';
    let cleaned = text
      .replace(/[\u2014\u2013]/g, '-') // Replace em dash and en dash with standard hyphen
      .replace(/--+/g, '-')            // Collapse multiple hyphens
      .replace(/\s+-\s+/g, ' - ')      // Clean spacing around hyphens
      .replace(/["“”]/g, '"')          // Standardize quotes
      .replace(/…/g, '...')            // Replace unicode ellipsis
      .trim();

    // Strip ALL emojis completely
    cleaned = cleaned.replace(/\p{Extended_Pictographic}/gu, '');
    cleaned = cleaned.replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '');

    // Resolve any leaked bracket placeholders like [Company], [FirstName], [My Name], etc.
    const prospect = context.prospect || {};
    const user = context.user || {};

    const companyVal = prospect.currentCompany ? prospect.currentCompany.trim() : 'your team';
    const recipientVal = prospect.firstName || 'there';
    const senderVal = (user.userName || '').trim();
    const titleVal = (prospect.currentTitle || '').trim();
    const resumeVal = (user.resumeLink || '').trim();

    cleaned = cleaned
      .replace(/\[(?:Company|company|Organization|organization)\]/g, companyVal)
      .replace(/\[(?:FirstName|First Name|Recipient|recipient|Name|prospect)\]/g, recipientVal)
      .replace(/\[(?:Title|title|Role|role)\]/g, titleVal || 'your team')
      .replace(/\[(?:My Name|Your Name|Sender|sender|User|user)\]/g, senderVal)
      .replace(/\[(?:Resume Link|Resume link|Link|link)\]/g, resumeVal);

    // Strip any remaining unreplaced bracket placeholders like [Something]
    cleaned = cleaned.replace(/\[[A-Za-z\s_-]+\]/g, '');

    // Normalize markdown links [label](https://...) or [https://...](https://...) to plain URL
    cleaned = cleaned.replace(/\[[^\]]*\]\((https?:\/\/[^\s)]+)\)/gi, '$1');

    // Strip leading code fences & preambles (e.g., "Here is a message:", "Sure! Here is...", "Subject: ...")
    cleaned = cleaned.replace(/^```(?:markdown|text)?\s*/i, '');
    cleaned = cleaned.replace(/^(?:Here (?:is|are)[^:\n]*:?\s*)+/i, '');
    cleaned = cleaned.replace(/^(?:Sure(?: thing)?!|Certainly!|Of course!)[^\n]*\n+/i, '');
    cleaned = cleaned.replace(/^(?:Subject:[^\n]+\n+)+/i, '');
    cleaned = cleaned.replace(/^Draft:\s*/i, '');
    cleaned = cleaned.replace(/\s*```$/g, '');

    // Role-reversal & perspective correction:
    const senderFirst = senderVal ? senderVal.split(/\s+/)[0] : '';
    const recipientFirst = recipientVal ? recipientVal.split(/\s+/)[0] : '';

    // 1. Inverted greeting: If greeting addresses sender instead of recipient (e.g. "Hello Vansh," or "Hi there, Kumar Singh,")
    const recipientName = (recipientFirst && recipientFirst.toLowerCase() !== 'there')
      ? recipientFirst
      : (prospect.name && prospect.name.trim() && prospect.name.trim().toLowerCase() !== 'there'
        ? prospect.name.trim().split(/\s+/)[0]
        : 'there');

    if (senderVal) {
      const senderTokens = senderVal.toLowerCase().split(/\s+/).filter(t => t.length >= 3);
      const greetingMatch = cleaned.match(/^(\s*(?:Hi|Hello|Hey|Dear)(?:\s+there)?\s*,?\s*)([^,\n!:]+)([,!:]*)/i);
      if (greetingMatch) {
        const greetedName = greetingMatch[2].trim().toLowerCase();
        const matchesSender = greetedName === senderVal.toLowerCase() ||
          senderTokens.some(t => greetedName.includes(t) || t.includes(greetedName));
        if (matchesSender && greetedName !== recipientName.toLowerCase()) {
          cleaned = cleaned.replace(greetingMatch[0], `Hi ${recipientName},`);
        }
      }
    }

    // 2. Self-introduction claiming to be the prospect: e.g. "I'm Neelima, the Emulation Power Estimation..."
    if (recipientFirst && recipientFirst !== 'there') {
      const prospectNamePattern = prospect.name ? `(?:${escapeRegExp(recipientFirst)}|${escapeRegExp(prospect.name)})` : escapeRegExp(recipientFirst);
      const introProspectRegex = new RegExp(`(?:^|\\n|[.!?]\\s+)(?:I(?:'m| am)|My name is)\\s+${prospectNamePattern}\\b[^.!?\\n]*[.!?]?`, 'gi');
      if (introProspectRegex.test(cleaned)) {
        const replacement = (titleVal && companyVal && companyVal !== 'your team')
          ? `I noticed your work as ${titleVal} at ${companyVal} and wanted to connect.`
          : (companyVal && companyVal !== 'your team')
            ? `I came across your work at ${companyVal} and wanted to reach out.`
            : 'I came across your profile and wanted to connect.';
        cleaned = cleaned.replace(introProspectRegex, (match) => {
          const prefix = /^\n/.test(match) ? '\n' : (/^[.!?]\s+/.test(match) ? ' ' : '');
          return prefix + replacement;
        });
      }
    }

    // 3. Redundant self-introduction by sender: e.g. "I am Vansh Kumar Singh, a tech enthusiast who..."
    if (senderVal) {
      const senderTokens = senderVal.split(/\s+/).filter(t => t.length >= 2);
      const namePattern = senderTokens.map(escapeRegExp).join('|');
      const introSelfRegex = new RegExp(`(?:^|\\n)\\s*(?:I(?:'m| am)|My name is)\\s+(?:(?:${namePattern})\\s*)+(?:[,\\s-]+[^.\\n]+)?[.!?]?\\s*`, 'i');
      if (introSelfRegex.test(cleaned)) {
        const stripped = cleaned.replace(introSelfRegex, '\n\n');
        const strippedLines = stripped.split('\n').map(l => l.trim()).filter(Boolean);
        const hasBodyContent = strippedLines.some(l => {
          if (l.length <= 25) return false;
          const lower = l.toLowerCase();
          if (CLOSING_PHRASES.some(c => lower.startsWith(c.toLowerCase()))) return false;
          if (/^(?:hi|hello|hey|dear)\b/i.test(l)) return false;
          if (isLikelyName(l, senderVal)) return false;
          return true;
        });
        if (hasBodyContent) {
          cleaned = stripped;
        } else {
          const replacement = (titleVal && companyVal && companyVal !== 'your team')
            ? `I noticed your work as ${titleVal} at ${companyVal} and would love to connect and follow what your team is building.`
            : (companyVal && companyVal !== 'your team')
              ? `I came across your work at ${companyVal} and would love to connect here on LinkedIn.`
              : 'I came across your profile and would love to connect here on LinkedIn.';
          cleaned = cleaned.replace(introSelfRegex, '\n\n' + replacement + '\n\n');
        }
      }
    }

    // Strip glitch sentences (inbound confusion, prompt regurgitation, meta-commentary, pleasantry cliches)
    cleaned = cleaned.replace(/(?:^|\n)\s*(?:Thank you|Thanks) for reaching out(?: to us)?[.!?,]?\s*/gim, '\n');
    cleaned = cleaned.replace(/(?:^|\n)\s*(?:Thank you|Thanks) for contacting (?:me|us)[.!?,]?\s*/gim, '\n');
    cleaned = cleaned.replace(/(?:^|\n)\s*(?:Thank you|Thanks) for considering this opportunity[.!?,]?\s*/gim, '\n');
    cleaned = cleaned.replace(/(?:^|\n)\s*[^.!?\n]*(?:provide a personalized|provide a concise|provide a genuine)[^.!?\n]*message[^.!?\n]*[.!?]?\s*/gim, '\n');
    cleaned = cleaned.replace(/[.!?]\s+(?:Thank you|Thanks) for reaching out(?: to us)?[.!?,]?/gim, '.');
    cleaned = cleaned.replace(/[.!?]\s+(?:Thank you|Thanks) for contacting (?:me|us)[.!?,]?/gim, '.');
    cleaned = cleaned.replace(/[.!?]\s+(?:Thank you|Thanks) for considering this opportunity[.!?,]?/gim, '.');
    cleaned = cleaned.replace(/[.!?]\s+[^.!?\n]*(?:provide a personalized|provide a concise|provide a genuine)[^.!?\n]*message[^.!?\n]*[.!?]?/gim, '.');
    cleaned = cleaned.replace(/,\s*and we can discuss how to best assist you/gi, '');
    cleaned = cleaned.replace(/(?:and )?we can discuss how to best assist you[.!?]?/gi, '');
    cleaned = cleaned.replace(/(?:^|\n)[ \t]*I hope (?:this (?:email|message|note)?\s*)?finds you well[.!?,]?[ \t]*/gim, '\n');
    cleaned = cleaned.replace(/[.!?][ \t]+I hope (?:this (?:email|message|note)?\s*)?finds you well[.!?,]?/gim, '.');
    cleaned = cleaned.replace(/(?:^|\n)[ \t]*I hope you('re| are) doing well[.!?,]?[ \t]*/gim, '\n');
    cleaned = cleaned.replace(/(?:^|\n)[ \t]*Looking forward to (?:hearing|connecting|speaking|meeting)[^\n.!?]*[.!?]?[ \t]*/gim, '\n');
    cleaned = cleaned.replace(/[.!?][ \t]+Looking forward to (?:hearing|connecting|speaking|meeting)[^\n.!?]*[.!?]?/gim, '.');

    // Strip common reprompt headers if model regurgitated prompt rules
    cleaned = cleaned.replace(/(?:\n|^)\s*(?:CRITICAL\s+RULES|RULES|Rules|Instructions):[\s\S]*$/i, '');
    cleaned = cleaned.replace(/(?:\n|^)\s*(?:-\s*(?:Outbound|Strictly|Never|Return)[\s\S]*)$/i, '');

    // Strip recruitment feed flyer artifacts if leaked
    cleaned = cleaned.replace(/[^\n]*\b(kick-start\s+your\s+career|we['’]re\s+hiring|eligible\s+batches|who\s+can\s+apply|stipend\s*:)[^\n]*/gi, '');

    // Strip empty / broken background link artifacts (e.g. "Background:.", "Background: [Link]", or "Background:" with no URL)
    cleaned = cleaned.replace(/(?:^|\n|[.!?]\s+)Background:\s*(?:\[[^\]]*\]|\.)?(?=[.!?,]|\n|$)/gim, '. ');

    // Strip prompt leakage, meta-talk echoing goals, instructions, or negative prompts across all variants
    cleaned = cleaned.replace(/(?:^|\n|[.!?]\s+)(?:Our|My|The)\s+goal\s+is\s+to\s+[^.!?\n]+[.!?]?/gim, '. ');
    cleaned = cleaned.replace(/(?:^|\n|[.!?]\s+)(?:Do|Please\s+do)\s+not\s+(?:pitch|ask\s+for|solicit)[^.!?\n]+[.!?]?/gim, '. ');
    cleaned = cleaned.replace(/(?:^|\n|[.!?]\s+)(?:Goal|Task|Instruction|Directive):\s*[^.!?\n]+[.!?]?/gim, '. ');
    cleaned = cleaned.replace(/(?:^|\n|[.!?]\s+)(?:In\s+Networking\s+(?:notes|messages),?\s*)?simply\s+connect\s+to\s+follow[^.!?\n]*[.!?]?/gim, '. ');

    // Strip imperative prompt instruction leakage across all 4 variants and custom prompts
    cleaned = cleaned.replace(/(?:^|\n|[.!?]\s+)Express\s+interest\s+in\s+exploring\s+relevant\s+opportunities[^.!?\n]*[.!?]?/gim, '. ');
    cleaned = cleaned.replace(/(?:^|\n|[.!?]\s+)(?:Inquire|Ask)\s+(?:about|if\s+they\s+would\s+be\s+open\s+to\s+sharing)\s+advice[^.!?\n]*[.!?]?/gim, '. ');
    cleaned = cleaned.replace(/(?:^|\n|[.!?]\s+)Highlight\s+synergy\s+in\s+what\s+(?:you|we)\s+are\s+each\s+building[^.!?\n]*[.!?]?/gim, '. ');
    cleaned = cleaned.replace(/(?:^|\n|[.!?]\s+)State\s+directly\s+that\s+you\s+would\s+love\s+to\s+connect[^.!?\n]*[.!?]?/gim, '. ');
    cleaned = cleaned.replace(/(?:^|\n|[.!?]\s+)Incorporate\s+this\s+focus:\s*[^.!?\n]*[.!?]?/gim, '. ');
    cleaned = cleaned.replace(/(?:^|\n|[.!?]\s+)Sentence\s+\d+:\s*[^.!?\n]*[.!?]?/gim, '. ');
    cleaned = cleaned.replace(/(?:^|\n|[.!?]\s+)Start\s+directly\s+with\s*[^.!?\n]*[.!?]?/gim, '. ');

    // Strip leaked "Add link: https://..." or "Link: https://..." artifacts and convert cleanly
    cleaned = cleaned.replace(/(?:^|\n|[.!?]\s+)(?:Add\s+(?:link|resume|site|portfolio|url)|Include\s+(?:link|resume|site|portfolio)|Link|Resume|Portfolio|Site|Url):\s*(https?:\/\/\S+)/gi, (match, url) => {
      const isConn = resolveIsConnectionNote(context.isConnectionNote, context.prospect);
      return isConn ? `\n\nBackground: ${url}` : `\n\nFeel free to review my background here: ${url}`;
    });

    // Strip ungrammatical 'work as your team' artifacts
    cleaned = cleaned.replace(/(?:^|\n|[.!?]\s+)I noticed your work as your team[.!?,]?\s*/gim, '. ');

    // If message already has a post reference ("I saw your recent post..."), strip any immediately following "I noticed your work as..." or "I have been following..."
    if (/I saw your recent post regarding/i.test(cleaned)) {
      cleaned = cleaned.replace(/(I saw your recent post regarding [^.!?\n]+[.!?])\s*(?:I noticed your work as [^.!?\n]+[.!?]|I have been following what you and the team are building at [^.!?\n]+[.!?])/gi, '$1');
    }

    // Networking intent fixes: clean 0.5B conflation of referral/collaboration in networking notes
    const mType = (context.messageType || '').toLowerCase();
    if (mType.includes('network')) {
      cleaned = cleaned.replace(/Could we (?:potentially )?collaborate on a (?:referral|team development|project)[^\n.!?]*[.!?]?/gi, 'I would love to connect here on LinkedIn and follow what you and your team are building.');
      cleaned = cleaned.replace(/Could we potentially collaborate on a referral[^\n.!?]*[.!?]?/gi, 'I would love to connect here on LinkedIn and follow what you and your team are building.');
      cleaned = cleaned.replace(/This would be an excellent chance for us to learn from each other[^\n.!?]*[.!?]?/gi, '');
      cleaned = cleaned.replace(/I am excited about the opportunity to share some insights with you[.!?]?/gi, '');
      cleaned = cleaned.replace(/This would be an excellent chance for us[^\n.!?]*[.!?]?/gi, '');
    }

    // Clean multiple spaces, stray dots, and orphan punctuation
    cleaned = cleaned.replace(/[ \t]+([,.:;!?])/g, '$1');
    cleaned = cleaned.replace(/[ \t]{2,}/g, ' ');
    cleaned = cleaned.replace(/\s*\.\s*\./g, '.');
    cleaned = cleaned.replace(/\n\s*[.!?]\s*\n/g, '\n\n');

    // Normalize trailing sign-off and closings, and enforce final length limits cleanly (skip during token streaming)
    if (!context.isStreaming) {
      cleaned = normalizeSignOff(cleaned, context);

      const isConn = resolveIsConnectionNote(context.isConnectionNote, context.prospect);
      const parts = parseMessageComponents(cleaned, senderVal);
      const isJob = mType.includes('job');
      const isRef = mType.includes('referral');
      const isCollab = mType.includes('collab');
      const coName = (companyVal && companyVal !== 'your team') ? companyVal : 'your company';

      const hasAsk = /connect|reach out|follow|touch|exchange|opportunities|openings|conversation|referral|synergy/i.test(parts.body);
      if (parts.greeting && (!parts.body || !hasAsk)) {
        let defaultAsk = '';
        if (isJob) {
          defaultAsk = `I am interested in exploring relevant opportunities at ${coName} and would love to have a brief conversation regarding potential openings.`;
        } else if (isRef) {
          defaultAsk = `I would be grateful for your advice on team opportunities at ${coName} or to be considered for a referral.`;
        } else if (isCollab) {
          defaultAsk = `I see great synergy in what we are each building and would love to connect to exchange thoughts.`;
        } else {
          defaultAsk = isConn
            ? 'I would love to connect here on LinkedIn and follow what you and your team are building.'
            : 'I would love to connect and follow what your team is building, exchanging perspectives as fellow professionals.';
        }

        const newBody = parts.body ? `${parts.body} ${defaultAsk}` : defaultAsk;
        cleaned = `${parts.greeting}\n\n${newBody}\n\n${parts.signoff || ('Regards,\n' + senderVal)}`;
      }

      // Check if resume or site link was requested or removed in chat box / context or goal
      const linkMeta = resolveOutreachLink({
        user,
        extraContext: context.extraContext,
        customPrompt: context.customPrompt,
        messageType: context.messageType,
        resumeLink: resumeVal
      });

      if (linkMeta.userWantsRemoval) {
        // Explicit link removal requested: aggressively strip all URLs, background lines, and site links
        cleaned = cleaned.replace(/(?:^|\n|[.!?]\s+)(?:Feel free to review my background here:\s*|Background:\s*)?https?:\/\/\S+/gi, '');
        cleaned = cleaned.replace(/https?:\/\/\S+/gi, '');
        cleaned = cleaned.replace(/\bwww\.[a-z0-9_-]+\.[a-z0-9_.~!$&'()*+,;=:@%/-]+/gi, '');
        cleaned = cleaned.replace(/(?:^|\n|[.!?]\s+)Background:\s*(?=[.!?,]|\n|$)/gim, '. ');
      } else if (linkMeta.wantsLink && linkMeta.isValidUrl && !cleaned.toLowerCase().includes(linkMeta.effectiveUrl.toLowerCase())) {
        const resumeValToUse = linkMeta.effectiveUrl;
        const partsWithResume = parseMessageComponents(cleaned, senderVal);
        const resumeLine = isConn
          ? `Background: ${resumeValToUse}`
          : `Feel free to review my background here: ${resumeValToUse}`;

        if (partsWithResume.body) {
          const bodyWithResume = `${partsWithResume.body}\n\n${resumeLine}`;
          if (partsWithResume.greeting && partsWithResume.signoff) {
            cleaned = `${partsWithResume.greeting}\n\n${bodyWithResume}\n\n${partsWithResume.signoff}`;
          } else if (partsWithResume.signoff) {
            cleaned = `${bodyWithResume}\n\n${partsWithResume.signoff}`;
          } else if (partsWithResume.greeting) {
            cleaned = `${partsWithResume.greeting}\n\n${bodyWithResume}`;
          } else {
            cleaned = `${cleaned}\n\n${resumeLine}`;
          }
        } else {
          cleaned = `${cleaned}\n\n${resumeLine}`;
        }
      }

      // Deduplicate any repeated URLs in the output so no link appears more than once
      const seenUrls = new Set();
      cleaned = cleaned.replace(/https?:\/\/[^\s<>"'()[\]{}]+/gi, (urlMatch) => {
        const trimmed = urlMatch.replace(/[,.;:]+$/, '');
        const norm = trimmed.toLowerCase();
        if (seenUrls.has(norm)) {
          return ''; // Strip duplicate occurrence
        }
        seenUrls.add(norm);
        return urlMatch;
      });
      cleaned = cleaned.replace(/(?:^|\n|[.!?]\s+)(?:Background|Feel free to review my background here):\s*(?=[.!?,\n]|$)/gim, '\n');

      // Explicit Job ID guarantee in sanitized response if model omitted it
      const targetJobId = extractJobId(context.extraContext || context.customPrompt);
      const isOnlyJobId = /^(?:(?:please\s+)?(?:add|include|mention|put|use|focus\s+on)\s+)?(?:job\s*(?:id|req)?[:\s#]*|req[:\s#]*|#)\s*[A-Za-z0-9_-]+$/i.test(((context.extraContext || context.customPrompt) || '').trim());
      if (targetJobId && isOnlyJobId && !cleaned.toLowerCase().includes(targetJobId.toLowerCase())) {
        if (/\b(?:opportunities|openings|roles)\s+at\s+([A-Za-z0-9\s_-]+)/i.test(cleaned)) {
          cleaned = cleaned.replace(/\b(?:opportunities|openings|roles)\s+at\s+([A-Za-z0-9\s_-]+)/i, `the opening (Job ID: ${targetJobId}) at $1`);
        } else if (/\b(?:relevant\s+opportunities|potential\s+openings|potential\s+roles)\b/i.test(cleaned)) {
          cleaned = cleaned.replace(/\b(?:relevant\s+opportunities|potential\s+openings|potential\s+roles)\b/i, `the opening (Job ID: ${targetJobId})`);
        } else {
          const pComps = parseMessageComponents(cleaned, senderVal);
          if (pComps.body) {
            const updatedBody = `${pComps.body} (Job ID: ${targetJobId})`;
            cleaned = `${pComps.greeting ? pComps.greeting + '\n\n' : ''}${updatedBody}\n\n${pComps.signoff || ('Regards,\n' + senderVal)}`;
          }
        }
      }

      cleaned = enforceFinalLength(cleaned, context);
    }

    return cleaned;
  }

  /**
   * Normalize raw scraped profile data
   */
  function normalizeProfile(raw = {}) {
    return {
      name: (raw.name || '').trim(),
      firstName: ((raw.name || '').trim().split(/\s+/)[0]) || 'there',
      headline: raw.headline || '',
      currentTitle: raw.currentTitle || '',
      currentCompany: raw.currentCompany || '',
      location: raw.location || '',
      about: raw.about || '',
      recentPosts: raw.recentPosts || [],
      experienceEntries: raw.experienceEntries || [],
      pastCompanies: raw.pastCompanies || [],
      educationEntries: raw.educationEntries || [],
      skills: raw.skills || [],
      profileUrl: raw.profileUrl || ''
    };
  }

  function isDateString(str) {
    if (!str || typeof str !== 'string') return false;
    const s = str.trim().toLowerCase();
    if (/^(present|\d{4})$/i.test(s)) return true;
    if (/^\d{4}(\s*[\-\u2013\u2014]\s*(\d{4}|present))?$/i.test(s)) return true;
    if (/\b(19\d\d|20\d\d)\b.*(\b(19\d\d|20\d\d|present)\b)/i.test(s)) return true;
    if (/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4}/i.test(s)) return true;
    if (/\b(present|\d{4})\b/i.test(s) && /\b(yr|yrs|year|years|mo|mos|month|months)\b/i.test(s)) return true;
    if (/^\d+\s+(yr|yrs|year|years|mo|mos|month|months)/i.test(s)) return true;
    return false;
  }

  function formatSenderName(name) {
    if (!name || typeof name !== 'string') return '';
    const trimmed = name.trim();
    if (!trimmed) return '';
    const letters = trimmed.replace(/[^a-zA-Z]/g, '');
    if (letters.length > 1 && (letters === letters.toUpperCase() || letters === letters.toLowerCase())) {
      return trimmed.toLowerCase().replace(/(^|\s+|-)([a-z])/g, (_, boundary, letter) => {
        return boundary + letter.toUpperCase();
      });
    }
    return trimmed;
  }

  /**
   * Build contextual hooks from profile data
   */
  function buildHooks(p, maxHooks = 5) {
    const hooks = [];

    const title = (p.currentTitle && !isDateString(p.currentTitle)) ? p.currentTitle.trim() : null;
    const company = (p.currentCompany && !isDateString(p.currentCompany)) ? p.currentCompany.trim() : null;

    if (title && company) {
      if (title.toLowerCase().includes(company.toLowerCase())) {
        hooks.push(`Role: ${title}`);
      } else {
        hooks.push(`Role: ${title} at ${company}`);
      }
    } else if (company) {
      hooks.push(`Organization: ${company}`);
    } else if (title) {
      hooks.push(`Role: ${title}`);
    }

    if (p.recentPosts && p.recentPosts.length && isRealPost(p.recentPosts[0], p.headline)) {
      hooks.push(`Recent post: "${truncate(p.recentPosts[0], 80)}"`);
    }

    if (p.skills && p.skills.length) {
      const validSkills = p.skills.filter(s => s && !isDateString(s)).slice(0, 3);
      if (validSkills.length) {
        hooks.push(`Expertise in ${validSkills.join(', ')}`);
      }
    }

    if (p.pastCompanies && p.pastCompanies.length) {
      const currentCo = (p.currentCompany || '').toLowerCase().trim();
      const validPast = p.pastCompanies.filter(c => {
        if (!c || isDateString(c)) return false;
        const norm = c.trim().toLowerCase();
        if (currentCo && (norm === currentCo || norm.includes(currentCo) || currentCo.includes(norm))) return false;
        return c.length > 1 && c.length < 50;
      });
      if (validPast.length) {
        hooks.push(`Prior background at ${validPast.slice(0, 2).join(' and ')}`);
      }
    }

    if (p.educationEntries && p.educationEntries.length) {
      const firstEdu = p.educationEntries[0];
      const schoolStr = typeof firstEdu === 'string' ? firstEdu : (firstEdu.school || firstEdu.degree || '');
      if (schoolStr && schoolStr.length > 2 && !isDateString(schoolStr)) {
        hooks.push(`Alumni of ${truncate(schoolStr, 50)}`);
      }
    }

    return hooks.slice(0, maxHooks);
  }

  function truncate(s, n) {
    s = String(s || '').replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n - 1) + '...' : s;
  }

  function isRealPost(text, headline) {
    if (!text || typeof text !== 'string') return false;
    const cleanText = text.trim();
    if (cleanText.length < 25 || cleanText.length > 500) return false;

    // Reject UI noise, followers, reactions, repost tags
    if (cleanText.includes('|') || cleanText.includes('•') || /^\s*[-*#]/i.test(cleanText)) return false;
    if (/\b\d+[\d,\s]*(followers|connections|members|reactions|comments|reposts)\b/i.test(cleanText)) return false;
    if (/reposted this|shared this|liked this|commented on this|view full post|show all activity/i.test(cleanText)) return false;

    // Filter out Real Estate, Rentals, Housing, Property, PGs, Roommates
    if (/\b(flat|flats|apartment|apartments|house|houses|rent|renting|rental|broker|brokerage|without broker|bhk|\d\s*bhk|pg|paying guest|roommate|roommates|property|properties|realty|real estate|lease|sublet|furnish|furnished)\b/i.test(cleanText)) return false;

    // Filter out Hiring Blasts, Job Ads, Recruitment spam
    if (/\b(we are hiring|we're hiring|hiring for|job alert|immediate joiner|urgent opening|opening for|apply now|send cv|send resume|share cv|share resume|hiring alert|interested candidates|drop your email|looking for a job)\b/i.test(cleanText)) return false;

    // Filter out generic automated milestones and badges
    if (/\b(happy to announce|thrilled to announce|pleased to announce|excited to share that i've started|work anniversary|certificate of completion|completed the course|badge)\b/i.test(cleanText)) return false;

    // Filter out headline duplication
    const cleanHead = (headline || '').toLowerCase().trim();
    const lowText = cleanText.toLowerCase();
    if (cleanHead && cleanHead.length >= 15) {
      const headSnippet = cleanHead.slice(0, 25);
      const textSnippet = lowText.slice(0, 25);
      if (lowText.includes(headSnippet) || cleanHead.includes(textSnippet)) return false;
    }

    return true;
  }

  let variationSeed = 0;

  /**
   * Free Local Heuristic Message Generator (100% offline, private, deterministic)
   */
  function generateLocalFree({ prospect, user, messageType = 'Networking', tone = 'Neutral', customPrompt = '', extraContext = '', isConnectionNote = undefined }) {
    const p = normalizeProfile(prospect);
    const isConn = resolveIsConnectionNote(isConnectionNote, prospect);
    const me = formatSenderName((user?.userName || '').trim());
    const firstName = p.firstName || 'there';
    const role = p.currentTitle || p.headline || '';
    const company = p.currentCompany || '';

    const seed = (variationSeed++) % 3;

    // Greeting variations
    const greetings = {
      Formal: [`Dear ${firstName},`, `Hello ${firstName},`, `Good morning ${firstName},`],
      Neutral: [`Hi ${firstName},`, `Hello ${firstName},`, `Hi ${firstName}!`],
      Casual: [`Hey ${firstName},`, `Hi ${firstName},`, `Hey ${firstName}!`]
    }[tone] || [`Hi ${firstName},`];
    const greet = greetings[seed % greetings.length];

    // Sign-off variations
    const closings = {
      Formal: ['Sincerely,', 'Kind regards,', 'Best regards,'],
      Neutral: ['Best,', 'Best regards,', 'Warm regards,'],
      Casual: ['Cheers,', 'Best,', 'Thanks,']
    }[tone] || ['Best,'];
    const close = closings[seed % closings.length];

    // Opening Hook
    let hookLine = '';
    const mType = (messageType || '').toLowerCase();
    const isJobOrReferral = mType.includes('job') || mType.includes('referral');
    const firstPost = (p.recentPosts && p.recentPosts.length) ? p.recentPosts[0] : '';
    const hasRealPost = !isJobOrReferral && firstPost && isRealPost(firstPost, p.headline);

    if (hasRealPost) {
      const postHooks = [
        `I saw your recent post regarding "${truncate(firstPost, 60)}" and found your thoughts really interesting.`,
        `I came across your post on "${truncate(firstPost, 60)}" and wanted to reach out.`,
        `Your recent post about "${truncate(firstPost, 60)}" caught my attention.`
      ];
      hookLine = postHooks[seed % postHooks.length];
    } else if (role && company) {
      const coStr = role.toLowerCase().includes(company.toLowerCase()) ? role : `${role} at ${company}`;
      const hooks = [
        `I have been following the work you lead as ${coStr}.`,
        `I noticed your work as ${coStr} and wanted to reach out.`,
        `Your experience as ${coStr} really stood out to me.`
      ];
      hookLine = hooks[seed % hooks.length];
    } else if (company) {
      hookLine = `I have been following what you and the team are building at ${company}.`;
    } else if (role) {
      hookLine = `I came across your work in ${role} and wanted to reach out.`;
    } else {
      hookLine = `I came across your profile and wanted to connect with fellow professionals in our space.`;
    }

    // Extra Context / Job ID Line
    let ctxLine = '';
    const cleanExtra = stripLinkDirectives(extraContext);
    const jobId = extractJobId(cleanExtra || customPrompt);
    const cleanCtx = (cleanExtra && !cleanExtra.startsWith('Role:') && !cleanExtra.startsWith('Organization:'))
      ? cleanExtra.replace(/^(?:please\s+)?(?:add|include|mention|put|use|focus\s+on)\s+/i, '').trim()
      : '';
    if (cleanCtx) {
      const isOnlyJobId = /^(?:job\s*(?:id|req)?[:\s#]*|req[:\s#]*|#)\s*[A-Za-z0-9_-]+$/i.test(cleanCtx);
      if (isOnlyJobId && jobId) {
        ctxLine = `Regarding the opening (Job ID: ${jobId}) with your team,`;
      } else if (/job|role|opening|position|req|id|#\d+/i.test(cleanCtx)) {
        ctxLine = `Regarding the ${cleanCtx} with your team,`;
      } else {
        ctxLine = `Specifically regarding ${cleanCtx},`;
      }
    }

    // Goal-specific ask
    let ask = '';
    const coTag = company ? ` at ${company}` : '';

    if (mType.includes('job')) {
      const jobAsks = [
        `I am exploring relevant opportunities${coTag} and would value a brief conversation about potential openings.`,
        `I am very interested in potential roles${coTag} and would love to connect to discuss if there is an alignment.`,
        `I would welcome the chance to connect regarding potential openings${coTag} and share how my experience could contribute.`
      ];
      ask = jobAsks[seed % jobAsks.length];
    } else if (mType.includes('referral')) {
      const refAsks = [
        `If you are open to it, I would be grateful for any advice on opportunities${coTag} - or a referral if you feel my background aligns.`,
        `I would really appreciate any guidance on openings${coTag}, or a referral consideration if my experience could be a match.`,
        `If your team has relevant openings, I would welcome your perspective or referral consideration.`
      ];
      ask = refAsks[seed % refAsks.length];
    } else if (mType.includes('collab')) {
      const collabAsks = [
        `I see strong synergy in what we are each working on and would love to connect and exchange thoughts.`,
        `Given our shared focus, I would love to connect and explore potential collaboration opportunities together.`,
        `I believe there could be great mutual value in connecting and sharing perspectives.`
      ];
      ask = collabAsks[seed % collabAsks.length];
    } else if (!mType.includes('network') && messageType) {
      ask = isConn
        ? `I would love to connect regarding ${messageType} and follow your team's work.`
        : `I wanted to reach out regarding ${messageType} and explore potential synergies.`;
    } else {
      // Networking
      const isShortTopic = customPrompt && customPrompt.length < 35 && !customPrompt.includes(';') && !/keep|word|words|tone|directive|instruction|mention/i.test(customPrompt);
      if (isShortTopic) {
        ask = `I wanted to connect specifically regarding: ${customPrompt}.`;
      } else {
        const netAsks = isConn
          ? [
            `I would love to connect here on LinkedIn and follow your team's journey.`,
            `Would love to stay connected and exchange ideas around our shared domain.`,
            `I would be delighted to add you to my professional network and stay in touch.`
          ]
          : [
            `I would love to stay in touch and exchange perspectives as fellow professionals.`,
            `Would love to exchange ideas around our shared domain and stay in touch.`,
            `I look forward to following what you and the team continue to build.`
          ];
        ask = netAsks[seed % netAsks.length];
      }
    }

    const linkMeta = resolveOutreachLink({ user, extraContext, customPrompt, messageType, resumeLink: user?.resumeLink });
    const resumeNote = (linkMeta.wantsLink && linkMeta.isValidUrl)
      ? (isConn ? `\n\nBackground: ${linkMeta.effectiveUrl}` : `\n\nFeel free to review my background here: ${linkMeta.effectiveUrl}`)
      : '';

    const bodyParts = [greet, hookLine];
    if (ctxLine) bodyParts.push(ctxLine);
    bodyParts.push(ask + resumeNote);
    bodyParts.push(close + (me ? '\n' + me : ''));

    const body = bodyParts.filter(Boolean).join('\n\n');
    return sanitizeOutreach(body, { prospect: p, user, tone, messageType, isConnectionNote: isConn, extraContext, customPrompt });
  }

  /**
   * Real On-Device WebLLM Integration (Hardware-accelerated via WebGPU)
   */
  const DEFAULT_WEBLLM_MODEL = 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC';
  const DEEP_WEBLLM_MODEL = 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC';
  let activeWebLlmEngine = null;
  let activeWebLlmModelId = null;
  let _currentLifecycleEpoch = 0;
  let _activeInferences = 0;
  let _inferenceDrainWaiters = [];
  let _isDeviceLost = false;
  let _inFlightInit = null;
  let _engineUnloadPromise = null;

  function isWebGPUSupported() {
    return Boolean(typeof navigator !== 'undefined' && navigator.gpu);
  }

  function acquireInferenceLock(engine) {
    if (_isDeviceLost) return () => { };
    _activeInferences++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      _activeInferences = Math.max(0, _activeInferences - 1);
      if (_activeInferences === 0) {
        const waiters = _inferenceDrainWaiters.slice();
        _inferenceDrainWaiters = [];
        waiters.forEach(w => { try { w(); } catch (_) { } });
      }
    };
  }

  function waitForInferencesToDrain(timeoutMs = 15000) {
    if (_isDeviceLost || _activeInferences === 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        _inferenceDrainWaiters = _inferenceDrainWaiters.filter(w => w !== onDrain);
        resolve();
      }, timeoutMs);
      const onDrain = () => {
        clearTimeout(timer);
        resolve();
      };
      _inferenceDrainWaiters.push(onDrain);
    });
  }

  function attachInferenceTracker(engine) {
    if (!engine || !engine.chat || !engine.chat.completions || engine._inferenceTrackerAttached) {
      return engine;
    }
    const originalCreate = engine.chat.completions.create.bind(engine.chat.completions);
    engine.chat.completions.create = async function trackedCreate(...args) {
      if (typeof engine._onFirstCreate === 'function') {
        engine._onFirstCreate();
        engine._onFirstCreate = null;
      }
      const release = acquireInferenceLock(engine);
      try {
        const res = await originalCreate(...args);
        if (res && typeof res[Symbol.asyncIterator] === 'function') {
          const originalIterator = res[Symbol.asyncIterator].bind(res);
          return {
            [Symbol.asyncIterator]() {
              const it = originalIterator();
              let iteratorDone = false;
              return {
                async next() {
                  if (iteratorDone) return { done: true, value: undefined };
                  try {
                    const item = await it.next();
                    if (item.done) {
                      iteratorDone = true;
                      release();
                    }
                    return item;
                  } catch (err) {
                    iteratorDone = true;
                    release();
                    throw err;
                  }
                },
                async return(value) {
                  iteratorDone = true;
                  release();
                  if (typeof it.return === 'function') {
                    return await it.return(value);
                  }
                  return { done: true, value };
                },
                async throw(err) {
                  iteratorDone = true;
                  release();
                  if (typeof it.throw === 'function') {
                    return await it.throw(err);
                  }
                  throw err;
                }
              };
            }
          };
        }
        release();
        return res;
      } catch (err) {
        release();
        throw err;
      }
    };
    engine._inferenceTrackerAttached = true;
    return engine;
  }

  async function requestPersistentStorage() {
    try {
      if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.persist === 'function') {
        const isPersisted = typeof navigator.storage.persisted === 'function' ? await navigator.storage.persisted() : false;
        if (!isPersisted) {
          await navigator.storage.persist();
        }
      }
    } catch (_) { }
  }

  function resetWebLlmEngine(isDeviceLost = false) {
    if (isDeviceLost) {
      _isDeviceLost = true;
      _activeInferences = 0;
      const waiters = _inferenceDrainWaiters.slice();
      _inferenceDrainWaiters = [];
      waiters.forEach(w => { try { w(); } catch (_) { } });
    }

    if (_engineUnloadPromise) {
      return _engineUnloadPromise;
    }

    // Invalidate current lifecycle epoch synchronously so in-flight init cannot publish
    const resetEpoch = ++_currentLifecycleEpoch;

    // Capture in-flight init and active engine before clearing state
    const pendingInit = _inFlightInit;
    _inFlightInit = null;

    const engineToUnload = activeWebLlmEngine;
    activeWebLlmEngine = null;
    activeWebLlmModelId = null;

    const needsPendingWait = Boolean(pendingInit && pendingInit.promise);
    const needsDrain = !isDeviceLost && _activeInferences > 0;
    const needsUnload = Boolean(engineToUnload && typeof engineToUnload.unload === 'function');

    if (!needsPendingWait && !needsDrain && !needsUnload) {
      if (isDeviceLost) {
        _isDeviceLost = false;
      }
      return Promise.resolve();
    }

    const unloadTask = (async () => {
      try {
        // 1. If an initialization is in-flight, await its completion/settlement
        if (pendingInit && pendingInit.promise) {
          try {
            if (isDeviceLost || _isDeviceLost) {
              await Promise.race([
                pendingInit.promise,
                new Promise(r => setTimeout(r, 1000))
              ]);
            } else {
              await pendingInit.promise;
            }
          } catch (_) { }
        }

        // 2. Wait for any active inferences on the engine to drain (unless device lost)
        if (!isDeviceLost && !_isDeviceLost) {
          await waitForInferencesToDrain();
        }

        // 3. Unload the engine if valid
        if (engineToUnload && typeof engineToUnload.unload === 'function') {
          console.log('[AiEngine] Unloading WebLLM engine and releasing GPU resources...');
          if (isDeviceLost || _isDeviceLost) {
            await Promise.race([
              engineToUnload.unload(),
              new Promise(r => setTimeout(r, 1000))
            ]).catch(() => { });
          } else {
            await engineToUnload.unload();
          }
          console.log('[AiEngine] WebLLM engine unloaded successfully.');
        }
      } catch (err) {
        console.warn('[AiEngine] Engine unload error (non-fatal):', err);
      } finally {
        if (isDeviceLost) {
          _isDeviceLost = false;
        }
        _engineUnloadPromise = null;
      }
    })();

    _engineUnloadPromise = unloadTask.finally(() => {
      if (isDeviceLost) {
        _isDeviceLost = false;
      }
      _engineUnloadPromise = null;
    });

    return _engineUnloadPromise;
  }

  function isHalfBakedOutput(text, minWords = 5) {
    if (!text || typeof text !== 'string') return true;
    const trimmed = text.trim();
    if (trimmed.length < 20) return true;
    const words = trimmed.split(/\s+/).filter(Boolean);
    if (words.length < minWords) return true;

    // Check if abruptly cut off mid-sentence without terminal punctuation or closing
    const danglingPattern = /\b(and|or|the|with|that|about|to|is|for|in|at|my|your|our|their|a|an|because|as|if|when)\s*$/i;
    if (danglingPattern.test(trimmed)) return true;

    // Check if it ends in dangling punctuation without closure
    if (/[-—;:\/\\]\s*$/.test(trimmed)) return true;
    if (/,\s*$/.test(trimmed)) {
      // A trailing comma is valid IF the last line or trailing phrase is a recognized closing (e.g. "Best regards," or "Regards,")
      const lines = trimmed.split('\n').map(l => l.trim()).filter(Boolean);
      const lastLine = lines[lines.length - 1] || '';
      const isClosingComma = CLOSING_PHRASES.some(c => new RegExp(`^${escapeRegExp(c)},?$`, 'i').test(lastLine)) ||
        /\b(regards|best|thanks|sincerely|cheers|warmly|thank you),\s*$/i.test(trimmed);
      if (!isClosingComma) return true;
    }

    // Check if it only has a greeting without any body/closing
    const lines = trimmed.split('\n').map(l => l.trim()).filter(Boolean);
    if (lines.length === 1 && /^(hi|hello|dear|hey)\b/i.test(lines[0]) && lines[0].split(/\s+/).length <= 4) return true;

    return false;
  }

  function trimToLastCompleteSentence(text) {
    if (!text || typeof text !== 'string') return '';
    const cleanStr = text.trim();
    const lastPeriod = cleanStr.lastIndexOf('.');
    const lastQuestion = cleanStr.lastIndexOf('?');
    const lastExclamation = cleanStr.lastIndexOf('!');
    const lastPunct = Math.max(lastPeriod, lastQuestion, lastExclamation);

    if (lastPunct > 25) {
      return cleanStr.slice(0, lastPunct + 1).trim();
    }
    return '';
  }

  async function getWebLlmLibrary() {
    if (typeof globalThis !== 'undefined' && globalThis.webllm) {
      return globalThis.webllm;
    }
    if (typeof window !== 'undefined' && window.webllm) {
      return window.webllm;
    }
    if (typeof require !== 'undefined') {
      try {
        return require('../lib/webllm/webllm.min.js') || require('./lib/webllm/webllm.min.js') || require('@mlc-ai/web-llm');
      } catch (_) { }
    }
    throw new Error('WebLLM library is not loaded. Please ensure lib/webllm/webllm.min.js is included.');
  }

  async function checkModelInCache(modelId = DEFAULT_WEBLLM_MODEL) {
    try {
      await requestPersistentStorage();
      const lib = await getWebLlmLibrary();
      if (typeof lib.hasModelInCache === 'function') {
        return await lib.hasModelInCache(modelId);
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  async function deleteModelCache(modelId = DEFAULT_WEBLLM_MODEL) {
    await resetWebLlmEngine();
    try {
      const lib = await getWebLlmLibrary();
      if (typeof lib.deleteModelAllInfoInCache === 'function') {
        await lib.deleteModelAllInfoInCache(modelId);
        return true;
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  async function deleteAllModelCache(configuredModel = null) {
    await resetWebLlmEngine();
    const modelsSet = new Set([
      'Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC',
      'Qwen2.5-3B-Instruct-q4f16_1-MLC',
      'Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
      'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
      DEFAULT_WEBLLM_MODEL,
      DEEP_WEBLLM_MODEL
    ]);
    if (configuredModel && typeof configuredModel === 'string') {
      modelsSet.add(configuredModel.trim());
    }
    const modelsToDelete = Array.from(modelsSet);
    const cleared = [];
    const failed = [];

    try {
      const lib = await getWebLlmLibrary();
      for (const m of modelsToDelete) {
        try {
          if (typeof lib.deleteModelAllInfoInCache === 'function') {
            await lib.deleteModelAllInfoInCache(m);
            cleared.push(m);
          } else {
            failed.push(m);
          }
        } catch (_) {
          failed.push(m);
        }
      }
      if (typeof caches !== 'undefined' && typeof caches.delete === 'function') {
        await caches.delete('webllm/model').catch(() => { });
        await caches.delete('webllm/wasm').catch(() => { });
        await caches.delete('tvmjs').catch(() => { });
      }
      return { success: failed.length === 0, cleared, failed };
    } catch (_) {
      return { success: false, cleared, failed: modelsToDelete.filter(m => !cleared.includes(m)) };
    }
  }

  async function bustAndReloadModelCache(modelId = DEFAULT_WEBLLM_MODEL, onProgress) {
    if (typeof onProgress === 'function') {
      onProgress({ progress: 0.05, text: 'Clearing stale or corrupted model cache...' });
    }
    console.log('[AiEngine] bustAndReloadModelCache: resetting engine and clearing cache for model:', modelId);
    await resetWebLlmEngine();

    try {
      const lib = await getWebLlmLibrary();
      if (typeof lib.deleteModelAllInfoInCache === 'function') {
        await lib.deleteModelAllInfoInCache(modelId);
      }
    } catch (_) { }

    // Also clear CacheStorage entries for webllm/model and tvmjs if accessible
    try {
      if (typeof caches !== 'undefined' && typeof caches.delete === 'function') {
        await caches.delete('webllm/model').catch(() => { });
        await caches.delete('tvmjs').catch(() => { });
      }
    } catch (_) { }

    await requestPersistentStorage();

    if (typeof onProgress === 'function') {
      onProgress({ progress: 0.1, text: 'Cache cleared. Re-downloading fresh model weights...' });
    }

    return await getOrInitWebLlmEngine(modelId, onProgress, false);
  }

  async function getOrInitWebLlmEngine(modelId = DEFAULT_WEBLLM_MODEL, onProgress, forceReload = false, signal = null) {
    if (!isWebGPUSupported()) {
      throw new Error('WebGPU is not supported or not enabled in your browser. Please enable chrome://flags/#enable-unsafe-webgpu or switch to Free Local AI / Claude.');
    }

    if (signal?.aborted) {
      throw new Error('WebLLM operation was aborted.');
    }

    await requestPersistentStorage();

    if (signal?.aborted) {
      throw new Error('WebLLM operation was aborted.');
    }

    // 1. Await any in-flight unload first to prevent competing GPU allocations
    if (_engineUnloadPromise) {
      await _engineUnloadPromise;
    }

    // 2. If force-reload requested, await reset
    if (forceReload) {
      await resetWebLlmEngine();
    }

    // 3. Fast path: requested model is already active and no unload is running
    if (activeWebLlmEngine && activeWebLlmModelId === modelId && !_engineUnloadPromise) {
      const eng = activeWebLlmEngine;
      if (eng) {
        const releaseLease = acquireInferenceLock(eng);
        const leaseTimer = setTimeout(() => {
          releaseLease();
        }, 25);
        eng._onFirstCreate = () => {
          clearTimeout(leaseTimer);
          releaseLease();
        };
      }
      return eng;
    }

    // 4. Same-model concurrency: if initialization for this exact model is in flight, share it
    if (_inFlightInit && _inFlightInit.modelId === modelId && !_inFlightInit.aborted) {
      if (typeof onProgress === 'function') {
        _inFlightInit.addProgressCallback(onProgress);
      }
      let eng;
      if (signal) {
        const abortPromise = new Promise((_, reject) => {
          const onAbort = () => reject(new Error('WebLLM operation was aborted.'));
          if (signal.aborted) onAbort();
          else signal.addEventListener('abort', onAbort, { once: true });
        });
        eng = await Promise.race([_inFlightInit.promise, abortPromise]);
      } else {
        eng = await _inFlightInit.promise;
      }
      if (eng) {
        const releaseLease = acquireInferenceLock(eng);
        const leaseTimer = setTimeout(() => {
          releaseLease();
        }, 25);
        eng._onFirstCreate = () => {
          clearTimeout(leaseTimer);
          releaseLease();
        };
      }
      return eng;
    }

    // 5. If different model initialization is in flight, await it before switching
    if (_inFlightInit && _inFlightInit.modelId !== modelId) {
      try {
        await _inFlightInit.promise;
      } catch (_) { }
    }

    // 6. If different model loaded, await reset before creating new engine
    if (activeWebLlmEngine && activeWebLlmModelId !== modelId) {
      await resetWebLlmEngine();
    }

    if (_engineUnloadPromise) {
      await _engineUnloadPromise;
    }

    // 7. Check fast path again in case another task loaded it while we were waiting
    if (activeWebLlmEngine && activeWebLlmModelId === modelId) {
      const eng = activeWebLlmEngine;
      if (eng) {
        const releaseLease = acquireInferenceLock(eng);
        const leaseTimer = setTimeout(() => {
          releaseLease();
        }, 25);
        eng._onFirstCreate = () => {
          clearTimeout(leaseTimer);
          releaseLease();
        };
      }
      return eng;
    }

    const initEpoch = ++_currentLifecycleEpoch;
    const progressCallbacks = new Set();
    if (typeof onProgress === 'function') {
      progressCallbacks.add(onProgress);
    }

    const initTask = (async () => {
      try {
        const lib = await getWebLlmLibrary();
        console.log('[AiEngine] Initializing WebLLM engine for model:', modelId);
        const engine = await lib.CreateMLCEngine(modelId, {
          initProgressCallback: (report) => {
            for (const cb of progressCallbacks) {
              try { cb(report); } catch (_) { }
            }
          }
        });

        // If this initialization was invalidated/superseded during CreateMLCEngine
        if (initEpoch !== _currentLifecycleEpoch) {
          console.warn('[AiEngine] Engine initialization for', modelId, 'became obsolete. Unloading immediately...');
          try {
            if (typeof engine.unload === 'function') {
              if (_isDeviceLost) {
                await Promise.race([engine.unload(), new Promise(r => setTimeout(r, 1000))]).catch(() => { });
              } else {
                await engine.unload();
              }
            }
          } catch (_) { }
          throw new Error(`Engine initialization for ${modelId} was aborted by a reset or model change.`);
        }

        // Listen for WebGPU device loss
        try {
          const gpuDevice = engine.device || (engine.pipeline && engine.pipeline.device);
          if (gpuDevice && gpuDevice.lost && typeof gpuDevice.lost.then === 'function') {
            gpuDevice.lost.then((info) => {
              console.warn('[AiEngine] WebGPU device was lost (system sleep / GPU context reset). Invalidating engine:', info);
              if (activeWebLlmEngine === engine || activeWebLlmEngine === null) {
                resetWebLlmEngine(true);
              }
            }).catch(() => { });
          }
        } catch (_) { }

        attachInferenceTracker(engine);
        activeWebLlmEngine = engine;
        activeWebLlmModelId = modelId;
        console.log('[AiEngine] WebLLM engine initialized successfully for model:', modelId);
        return engine;
      } catch (initErr) {
        if (activeWebLlmEngine === null && activeWebLlmModelId === modelId) {
          activeWebLlmModelId = null;
        }
        throw initErr;
      } finally {
        if (_inFlightInit && _inFlightInit.epoch === initEpoch) {
          _inFlightInit = null;
        }
      }
    })();

    _inFlightInit = {
      modelId,
      epoch: initEpoch,
      promise: initTask,
      addProgressCallback: (cb) => progressCallbacks.add(cb)
    };

    try {
      let engine;
      if (signal) {
        const abortPromise = new Promise((_, reject) => {
          const onAbort = () => reject(new Error('WebLLM operation was aborted.'));
          if (signal.aborted) onAbort();
          else signal.addEventListener('abort', onAbort, { once: true });
        });
        engine = await Promise.race([initTask, abortPromise]);
      } else {
        engine = await initTask;
      }
      if (engine) {
        const releaseLease = acquireInferenceLock(engine);
        const leaseTimer = setTimeout(() => {
          releaseLease();
        }, 25);
        engine._onFirstCreate = () => {
          clearTimeout(leaseTimer);
          releaseLease();
        };
      }
      return engine;
    } finally {
      if (_inFlightInit && _inFlightInit.epoch === initEpoch) {
        _inFlightInit = null;
      }
    }
  }

  async function generateWithWebLlm({
    model = DEFAULT_WEBLLM_MODEL,
    prospect,
    user,
    messageType,
    tone,
    customPrompt = '',
    extraContext = '',
    isConnectionNote = undefined,
    maxRetries = 2,
    onProgress
  }) {
    if (!isWebGPUSupported()) {
      throw new Error('WebGPU is not supported or not enabled in your browser. Please enable chrome://flags/#enable-unsafe-webgpu or switch to Free Local AI / Claude.');
    }

    const isConn = resolveIsConnectionNote(isConnectionNote, prospect);
    const maxTokens = 150;
    let lastErr = null;
    const { systemPrompt, userPrompt } = buildWebLlmPrompts({ prospect, user, messageType, tone, customPrompt, extraContext, isConnectionNote: isConn });

    // Step 1: In-engine attempts (try current engine; if fails, force reload engine once)
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        if (typeof onProgress === 'function' && attempt > 1) {
          onProgress({ progress: 0.5, text: `Retrying WebLLM generation (attempt ${attempt} of ${maxRetries})...` });
        }

        const engine = await getOrInitWebLlmEngine(model, onProgress, attempt > 1);
        const reply = await engine.chat.completions.create({
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ],
          max_tokens: maxTokens,
          temperature: 0.15,
          frequency_penalty: 0.2,
          presence_penalty: 0.1,
          stop: [
            '\nCRITICAL',
            '\n\nCRITICAL',
            '\nRules:',
            '\n\nRules:',
            '\nRule',
            '\nNote:',
            '\n---',
            '\nUser:',
            '\nAssistant:',
            '<|im_end|>',
            '<|endoftext|>'
          ]
        });

        const rawText = reply.choices[0]?.message?.content || '';
        const finishReason = reply.choices[0]?.finish_reason;

        if (isSafetyRefusal(rawText) || isFeedPostOrSpam(rawText)) {
          const fallback = generateLocalFree({ prospect, user, messageType, tone, customPrompt, extraContext, isConnectionNote: isConn });
          return { text: fallback, wasFallback: true, fallbackReason: 'WebLLM safety refusal or invalid response' };
        }

        let candidateText = rawText;
        if (finishReason === 'length') {
          console.warn('[AiEngine] WebLLM reached token budget (finish_reason: length). Preserving complete sentences.');
          // Model hit max_tokens: cleanly trim to last complete sentence without busting cache or resetting engine
          const trimmed = trimToLastCompleteSentence(rawText);
          if (trimmed && !isHalfBakedOutput(trimmed)) {
            candidateText = trimmed;
          } else if (attempt < maxRetries) {
            console.warn(`[AiEngine] WebLLM produced incomplete output on attempt ${attempt}, retrying...`);
            continue;
          } else {
            // Token limit reached after retries: fallback to local free without resetting engine or busting cache
            const fallback = generateLocalFree({ prospect, user, messageType, tone, customPrompt, extraContext, isConnectionNote: isConn });
            return { text: fallback, wasFallback: true, fallbackReason: 'WebLLM output exceeded token limit' };
          }
        } else if (isHalfBakedOutput(candidateText)) {
          if (attempt < maxRetries) {
            console.warn(`[AiEngine] WebLLM produced half-baked output (attempt ${attempt}):`, rawText);
            await resetWebLlmEngine();
            lastErr = new Error('WebLLM generated incomplete or half-baked output');
            continue;
          }
        }

        const sanitized = sanitizeOutreach(candidateText, { prospect, user, tone, messageType, isConnectionNote: isConn, extraContext, customPrompt });
        if (!isHalfBakedOutput(sanitized) || sanitized.trim().length >= 25) {
          return sanitized;
        }
      } catch (err) {
        lastErr = err;
        console.warn(`[AiEngine] WebLLM attempt ${attempt} failed:`, err);
        await resetWebLlmEngine();
      }
    }

    // Step 2: Cache bust, re-download, and retry once
    console.warn('[AiEngine] In-engine retries exhausted. Busting model cache and re-downloading...', lastErr);
    try {
      const engine = await bustAndReloadModelCache(model, onProgress);
      const reply = await engine.chat.completions.create({
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        max_tokens: maxTokens,
        temperature: 0.15,
        frequency_penalty: 0.2,
        presence_penalty: 0.1,
        stop: [
          '\nCRITICAL',
          '\n\nCRITICAL',
          '\nRules:',
          '\n\nRules:',
          '\nRule',
          '\nNote:',
          '\n---',
          '\nUser:',
          '\nAssistant:',
          '<|im_end|>',
          '<|endoftext|>'
        ]
      });

      const rawText = reply.choices[0]?.message?.content || '';
      const finishReason = reply.choices[0]?.finish_reason;
      if (isSafetyRefusal(rawText) || isFeedPostOrSpam(rawText)) {
        const fallback = generateLocalFree({ prospect, user, messageType, tone, customPrompt, extraContext, isConnectionNote: isConn });
        return { text: fallback, wasFallback: true, fallbackReason: 'WebLLM safety refusal or invalid response' };
      }

      let candidateText = rawText;
      if (finishReason === 'length' || isHalfBakedOutput(candidateText)) {
        const trimmed = trimToLastCompleteSentence(rawText);
        if (trimmed && !isHalfBakedOutput(trimmed)) {
          candidateText = trimmed;
        }
      }

      const sanitized = sanitizeOutreach(candidateText, { prospect, user, tone, messageType, isConnectionNote: isConn, extraContext, customPrompt });
      if (!isHalfBakedOutput(sanitized) || (sanitized && sanitized.trim().length >= 25)) {
        return sanitized;
      }
    } catch (cacheBustErr) {
      lastErr = cacheBustErr;
      console.error('[AiEngine] Cache bust and re-download also failed:', cacheBustErr);
    }

    throw lastErr || new Error('WebLLM failed to generate a complete output after retries and cache reload.');
  }

  async function generateWithWebLlmStream({
    model = DEFAULT_WEBLLM_MODEL,
    prospect,
    user,
    messageType,
    tone,
    customPrompt = '',
    extraContext = '',
    isConnectionNote = undefined,
    maxRetries = 2,
    onProgress,
    onChunk
  }) {
    if (!isWebGPUSupported()) {
      throw new Error('WebGPU is not supported or not enabled in your browser. Please enable chrome://flags/#enable-unsafe-webgpu or switch to Free Local AI / Claude.');
    }

    const isConn = resolveIsConnectionNote(isConnectionNote, prospect);
    const maxTokens = 150;
    let lastErr = null;
    const { systemPrompt, userPrompt } = buildWebLlmPrompts({ prospect, user, messageType, tone, customPrompt, extraContext, isConnectionNote: isConn });

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      let fullText = '';
      let lastFinishReason = null;
      try {
        if (typeof onProgress === 'function' && attempt > 1) {
          onProgress({ progress: 0.5, text: `Retrying WebLLM streaming (attempt ${attempt} of ${maxRetries})...` });
        }

        const engine = await getOrInitWebLlmEngine(model, onProgress, attempt > 1);
        const chunks = await engine.chat.completions.create({
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ],
          max_tokens: maxTokens,
          temperature: 0.15,
          frequency_penalty: 0.2,
          presence_penalty: 0.1,
          stop: [
            '\nCRITICAL',
            '\n\nCRITICAL',
            '\nRules:',
            '\n\nRules:',
            '\nRule',
            '\nNote:',
            '\n---',
            '\nUser:',
            '\nAssistant:',
            '<|im_end|>',
            '<|endoftext|>'
          ],
          stream: true
        });

        for await (const chunk of chunks) {
          const delta = chunk.choices[0]?.delta?.content || '';
          const fr = chunk.choices[0]?.finish_reason;
          if (fr) {
            lastFinishReason = fr;
          }
          if (delta) {
            fullText += delta;
            if (!isSafetyRefusal(fullText) && !isFeedPostOrSpam(fullText) && typeof onChunk === 'function') {
              onChunk(delta, sanitizeOutreach(fullText, { prospect, user, tone, messageType, isConnectionNote: isConn, isStreaming: true, extraContext, customPrompt }));
            }
          }
        }

        if (isSafetyRefusal(fullText) || isFeedPostOrSpam(fullText)) {
          const fallback = generateLocalFree({ prospect, user, messageType, tone, customPrompt, extraContext, isConnectionNote: isConn });
          if (typeof onChunk === 'function') {
            onChunk(fallback, fallback);
          }
          return { text: fallback, wasFallback: true, fallbackReason: 'WebLLM stream safety refusal or invalid response' };
        }

        let candidateText = fullText;
        if (lastFinishReason === 'length') {
          console.warn('[AiEngine] WebLLM stream reached token budget (finish_reason: length). Preserving complete sentences.');
          // Token budget cutoff is not an engine failure - do NOT reset engine
          const trimmed = trimToLastCompleteSentence(fullText);
          if (trimmed && !isHalfBakedOutput(trimmed)) {
            candidateText = trimmed;
          } else if (attempt < maxRetries) {
            console.warn(`[AiEngine] WebLLM stream incomplete after token cutoff on attempt ${attempt}, retrying...`);
            continue;
          } else {
            const fallback = generateLocalFree({ prospect, user, messageType, tone, customPrompt, extraContext, isConnectionNote: isConn });
            if (typeof onChunk === 'function') {
              onChunk(fallback, fallback);
            }
            return { text: fallback, wasFallback: true, fallbackReason: 'WebLLM output exceeded token limit' };
          }
        } else {
          let isHalf = isHalfBakedOutput(candidateText);
          if (isHalf) {
            const trimmed = trimToLastCompleteSentence(fullText);
            if (trimmed && !isHalfBakedOutput(trimmed)) {
              candidateText = trimmed;
              isHalf = false;
            }
          }

          if (isHalf && attempt < maxRetries) {
            console.warn(`[AiEngine] WebLLM stream produced half-baked output (attempt ${attempt}):`, fullText);
            await resetWebLlmEngine();
            lastErr = new Error('WebLLM stream produced incomplete or half-baked output');
            continue;
          }
        }

        const sanitized = sanitizeOutreach(candidateText, { prospect, user, tone, messageType, isConnectionNote: isConn, extraContext, customPrompt });
        if (!isHalfBakedOutput(sanitized) || (sanitized && sanitized.trim().length >= 25)) {
          return sanitized;
        }

        if (attempt < maxRetries) {
          console.warn(`[AiEngine] WebLLM stream produced half-baked output (attempt ${attempt}):`, fullText);
          await resetWebLlmEngine();
          lastErr = new Error('WebLLM stream produced incomplete or half-baked output');
          continue;
        } else if (sanitized && sanitized.trim().length >= 25) {
          return sanitized;
        }
      } catch (err) {
        lastErr = err;
        console.warn(`[AiEngine] WebLLM stream attempt ${attempt} failed:`, err);
        // If the stream already accumulated a usable message before the error, preserve it!
        if (fullText && fullText.trim().length >= 25 && !isSafetyRefusal(fullText) && !isFeedPostOrSpam(fullText)) {
          let candidate = fullText;
          if (isHalfBakedOutput(candidate)) {
            const trimmed = trimToLastCompleteSentence(candidate);
            if (trimmed && !isHalfBakedOutput(trimmed)) {
              candidate = trimmed;
            }
          }
          const preserved = sanitizeOutreach(candidate, { prospect, user, tone, messageType, isConnectionNote: isConn, extraContext, customPrompt });
          if (preserved && preserved.trim().length >= 25 && !isSafetyRefusal(preserved)) {
            console.log('[AiEngine] Preserved valid WebLLM stream output despite completion glitch.');
            return preserved;
          }
        }
        await resetWebLlmEngine();
      }
    }

    // Step 2: Cache bust & re-download retry
    console.warn('[AiEngine] In-engine stream retries exhausted. Busting model cache and re-downloading...', lastErr);
    let fullText = '';
    try {
      const engine = await bustAndReloadModelCache(model, onProgress);
      const chunks = await engine.chat.completions.create({
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        max_tokens: maxTokens,
        temperature: 0.15,
        frequency_penalty: 0.2,
        presence_penalty: 0.1,
        stop: [
          '\nCRITICAL',
          '\n\nCRITICAL',
          '\nRules:',
          '\n\nRules:',
          '\nRule',
          '\nNote:',
          '\n---',
          '\nUser:',
          '\nAssistant:',
          '<|im_end|>',
          '<|endoftext|>'
        ],
        stream: true
      });

      for await (const chunk of chunks) {
        const delta = chunk.choices[0]?.delta?.content || '';
        if (delta) {
          fullText += delta;
          if (!isSafetyRefusal(fullText) && !isFeedPostOrSpam(fullText) && typeof onChunk === 'function') {
            onChunk(delta, sanitizeOutreach(fullText, { prospect, user, tone, messageType, isConnectionNote: isConn, isStreaming: true, extraContext, customPrompt }));
          }
        }
      }

      if (isSafetyRefusal(fullText) || isFeedPostOrSpam(fullText)) {
        const fallback = generateLocalFree({ prospect, user, messageType, tone, customPrompt, extraContext, isConnectionNote: isConn });
        if (typeof onChunk === 'function') {
          onChunk(fallback, fallback);
        }
        return { text: fallback, wasFallback: true, fallbackReason: 'WebLLM stream safety refusal or invalid response' };
      }

      let candidateText = fullText;
      if (isHalfBakedOutput(candidateText)) {
        const trimmed = trimToLastCompleteSentence(fullText);
        if (trimmed && !isHalfBakedOutput(trimmed)) {
          candidateText = trimmed;
        }
      }

      const sanitized = sanitizeOutreach(candidateText, { prospect, user, tone, messageType, isConnectionNote: isConn, extraContext, customPrompt });
      if (!isHalfBakedOutput(sanitized) || (sanitized && sanitized.trim().length >= 25)) {
        return sanitized;
      }
    } catch (cacheBustErr) {
      lastErr = cacheBustErr;
      console.error('[AiEngine] Cache bust and re-download stream also failed:', cacheBustErr);
      if (fullText && fullText.trim().length >= 25 && !isSafetyRefusal(fullText) && !isFeedPostOrSpam(fullText)) {
        const preserved = sanitizeOutreach(fullText, { prospect, user, tone, messageType, isConnectionNote: isConn, extraContext, customPrompt });
        if (preserved && preserved.trim().length >= 25 && !isSafetyRefusal(preserved)) {
          return preserved;
        }
      }
    }

    throw lastErr || new Error('WebLLM failed to stream a complete output after retries and cache reload.');
  }

  /**
   * Anthropic Claude API Integration (Direct Browser Access)
   */
  async function callClaude(apiKey, prompt, maxTokens = 400, signal = null) {
    if (!apiKey) throw new Error('No Anthropic API key provided. Please configure your key in Settings.');

    const res = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify({
        model: ANTHROPIC_MODEL,
        max_tokens: maxTokens,
        messages: [{ role: 'user', content: prompt }]
      }),
      signal: signal || undefined
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error?.message || `Anthropic API error (${res.status})`);
    }

    const text = (data.content || []).map(c => c.text || '').join('');
    return text;
  }

  async function callClaudeStream(apiKey, prompt, maxTokens = 400, onChunk = null, signal = null) {
    if (!apiKey) throw new Error('No Anthropic API key provided.');

    const res = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify({
        model: ANTHROPIC_MODEL,
        max_tokens: maxTokens,
        stream: true,
        messages: [{ role: 'user', content: prompt }]
      }),
      signal: signal || undefined
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data?.error?.message || `Anthropic API error (${res.status})`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let accumulated = '';

    while (true) {
      if (signal?.aborted) {
        try { reader.cancel(); } catch (_) { }
        throw new Error('Claude generation aborted');
      }
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (const line of lines) {
        if (signal?.aborted) {
          try { reader.cancel(); } catch (_) { }
          throw new Error('Claude generation aborted');
        }
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const jsonStr = trimmed.slice(5).trim();
        if (jsonStr === '[DONE]') continue;
        try {
          const parsed = JSON.parse(jsonStr);
          if (parsed.type === 'content_block_delta' && parsed.delta?.text) {
            const token = parsed.delta.text;
            accumulated += token;
            if (!signal?.aborted && typeof onChunk === 'function') {
              onChunk(token, accumulated);
            }
          }
        } catch (_) { }
      }
    }

    return accumulated;
  }

  async function testAnthropicKey(apiKey) {
    try {
      await callClaude(apiKey, 'Reply with OK', 10);
      return { valid: true };
    } catch (err) {
      return { valid: false, reason: err.message || 'Key validation failed' };
    }
  }

  async function generateWithClaude({ apiKey, prospect, user, messageType, tone, customPrompt = '', extraContext = '', isConnectionNote = undefined }) {
    const p = normalizeProfile(prospect);
    const isConn = resolveIsConnectionNote(isConnectionNote, prospect);
    const systemPrompt = buildSystemPrompt({ prospect: p, user, messageType, tone, customPrompt, extraContext, resumeLink: user?.resumeLink, isConnectionNote: isConn });
    const userPrompt = buildUserPrompt({ prospect: p, user, messageType, tone, extraContext, customPrompt, isConnectionNote: isConn });
    const fullPrompt = `${systemPrompt}\n\n${userPrompt}`;
    const text = await callClaude(apiKey, fullPrompt, 400);
    if (isSafetyRefusal(text) || isFeedPostOrSpam(text)) {
      const fallback = generateLocalFree({ prospect: p, user, messageType, tone, customPrompt, extraContext, isConnectionNote: isConn });
      return { text: fallback, wasFallback: true, fallbackReason: 'Claude safety refusal or invalid response' };
    }
    return sanitizeOutreach(text, { prospect: p, user, tone, messageType, isConnectionNote: isConn, extraContext, customPrompt });
  }

  async function generateWithClaudeStream({ apiKey, prospect, user, messageType, tone, customPrompt = '', extraContext = '', isConnectionNote = undefined, onChunk, signal = null }) {
    const p = normalizeProfile(prospect);
    const isConn = resolveIsConnectionNote(isConnectionNote, prospect);
    const systemPrompt = buildSystemPrompt({ prospect: p, user, messageType, tone, customPrompt, extraContext, resumeLink: user?.resumeLink, isConnectionNote: isConn });
    const userPrompt = buildUserPrompt({ prospect: p, user, messageType, tone, extraContext, customPrompt, isConnectionNote: isConn });
    const fullPrompt = `${systemPrompt}\n\n${userPrompt}`;
    const text = await callClaudeStream(apiKey, fullPrompt, 400, (token, accum) => {
      if (!isSafetyRefusal(accum) && !isFeedPostOrSpam(accum) && typeof onChunk === 'function') {
        onChunk(token, sanitizeOutreach(accum, { prospect: p, user, tone, messageType, isConnectionNote: isConn, isStreaming: true, extraContext, customPrompt }));
      }
    }, signal);
    if (isSafetyRefusal(text) || isFeedPostOrSpam(text)) {
      const fallback = generateLocalFree({ prospect: p, user, messageType, tone, customPrompt, extraContext, isConnectionNote: isConn });
      if (typeof onChunk === 'function') {
        onChunk(fallback, fallback);
      }
      return { text: fallback, wasFallback: true, fallbackReason: 'Claude stream safety refusal or invalid response' };
    }
    return sanitizeOutreach(text, { prospect: p, user, tone, messageType, isConnectionNote: isConn, extraContext, customPrompt });
  }

  /**
   * Unified message generation dispatcher
   * Returns: { text: string, engineUsed: 'free' | 'web_llm' | 'claude', wasFallback: boolean, fallbackReason?: string }
   */
  async function generateMessage({
    engineMode = 'free',
    apiKey = '',
    webllmModel = DEFAULT_WEBLLM_MODEL,
    prospect,
    user,
    messageType,
    tone,
    customPrompt = '',
    extraContext = '',
    isConnectionNote = undefined,
    allowFallback = false,
    onProgress
  }) {
    const isConn = resolveIsConnectionNote(isConnectionNote, prospect);

    if (engineMode === 'claude') {
      if (!apiKey) {
        throw new Error('Anthropic API key is not configured. Please add your key in Settings or switch to Free Mode.');
      }
      try {
        const res = await generateWithClaude({ apiKey, prospect, user, messageType, tone, customPrompt, extraContext, isConnectionNote: isConn });
        if (typeof res === 'object' && res.wasFallback) {
          return { text: res.text, engineUsed: 'free', wasFallback: true, fallbackReason: res.fallbackReason };
        }
        return { text: res, engineUsed: 'claude', wasFallback: false };
      } catch (err) {
        if (!allowFallback) throw err;
        const text = generateLocalFree({ prospect, user, messageType, tone, customPrompt, extraContext, isConnectionNote: isConn });
        return { text, engineUsed: 'free', wasFallback: true, fallbackReason: `Claude error: ${err.message}` };
      }
    }

    if (engineMode === 'web_llm') {
      try {
        const res = await generateWithWebLlm({
          model: webllmModel || user?.webllmModel || DEFAULT_WEBLLM_MODEL,
          prospect,
          user,
          messageType,
          tone,
          customPrompt,
          extraContext,
          isConnectionNote: isConn,
          onProgress
        });
        if (typeof res === 'object' && res.wasFallback) {
          return { text: res.text, engineUsed: 'free', wasFallback: true, fallbackReason: res.fallbackReason };
        }
        return { text: res, engineUsed: 'web_llm', wasFallback: false };
      } catch (err) {
        if (!allowFallback) throw err;
        const text = generateLocalFree({ prospect, user, messageType, tone, customPrompt, extraContext, isConnectionNote: isConn });
        return { text, engineUsed: 'free', wasFallback: true, fallbackReason: `WebLLM error: ${err.message}` };
      }
    }

    // Default: Free Local Mode
    const text = generateLocalFree({ prospect, user, messageType, tone, customPrompt, extraContext, isConnectionNote: isConn });
    return { text, engineUsed: 'free', wasFallback: false };
  }

  /**
   * Unified streaming message dispatcher
   */
  async function streamMessage({
    engineMode = 'free',
    apiKey = '',
    webllmModel = DEFAULT_WEBLLM_MODEL,
    prospect,
    user,
    messageType,
    tone,
    customPrompt = '',
    extraContext = '',
    isConnectionNote = undefined,
    allowFallback = false,
    onProgress,
    onChunk
  }) {
    const isConn = resolveIsConnectionNote(isConnectionNote, prospect);

    if (engineMode === 'claude') {
      if (!apiKey) {
        throw new Error('Anthropic API key is not configured. Please add your key in Settings or switch to Free Mode.');
      }
      try {
        const res = await generateWithClaudeStream({ apiKey, prospect, user, messageType, tone, customPrompt, extraContext, isConnectionNote: isConn, onChunk });
        if (typeof res === 'object' && res.wasFallback) {
          return { text: res.text, engineUsed: 'free', wasFallback: true, fallbackReason: res.fallbackReason };
        }
        return { text: res, engineUsed: 'claude', wasFallback: false };
      } catch (err) {
        if (!allowFallback) throw err;
        const text = generateLocalFree({ prospect, user, messageType, tone, customPrompt, extraContext, isConnectionNote: isConn });
        if (typeof onChunk === 'function') {
          onChunk(text, text);
        }
        return { text, engineUsed: 'free', wasFallback: true, fallbackReason: `Claude error: ${err.message}` };
      }
    }

    if (engineMode === 'web_llm') {
      try {
        const res = await generateWithWebLlmStream({
          model: webllmModel || user?.webllmModel || DEFAULT_WEBLLM_MODEL,
          prospect,
          user,
          messageType,
          tone,
          customPrompt,
          extraContext,
          isConnectionNote: isConn,
          onProgress,
          onChunk
        });
        if (typeof res === 'object' && res.wasFallback) {
          return { text: res.text, engineUsed: 'free', wasFallback: true, fallbackReason: res.fallbackReason };
        }
        return { text: res, engineUsed: 'web_llm', wasFallback: false };
      } catch (err) {
        if (!allowFallback) throw err;
        const text = generateLocalFree({ prospect, user, messageType, tone, customPrompt, extraContext, isConnectionNote: isConn });
        if (typeof onChunk === 'function') {
          onChunk(text, text);
        }
        return { text, engineUsed: 'free', wasFallback: true, fallbackReason: `WebLLM stream error: ${err.message}` };
      }
    }

    // Free Local Mode: Immediate generation
    const text = generateLocalFree({ prospect, user, messageType, tone, customPrompt, extraContext, isConnectionNote: isConn });
    if (typeof onChunk === 'function') {
      onChunk(text, text);
    }
    return { text, engineUsed: 'free', wasFallback: false };
  }

  /**
   * Build comprehensive contextual prompts for Deep upgrade mode.
   * Leverages full prospect profile, all extracted hooks, about snippet, past companies,
   * skills, education, sender context, and initial quick draft.
   */
  function buildDeepPrompts({
    prospect = {},
    user = {},
    messageType = 'Networking',
    tone = 'Neutral',
    customPrompt = '',
    extraContext = '',
    quickDraft = '',
    isConnectionNote = undefined
  } = {}) {
    const p = normalizeProfile(prospect);
    const isConn = resolveIsConnectionNote(isConnectionNote, prospect);
    const pFirstName = p.firstName || 'there';
    const pTitle = (p.currentTitle && !isDateString(p.currentTitle)) ? p.currentTitle.trim() : (p.headline || '');
    const pCompany = (p.currentCompany && !isDateString(p.currentCompany)) ? p.currentCompany.trim() : '';
    const uName = formatSenderName((user.userName || '').trim()) || '';
    const rawBio = user.userBio || (user.resumeJson ? user.resumeJson.summary : '') || '';
    const uBio = isFeedPostOrSpam(rawBio) ? '' : rawBio.slice(0, 160);
    const linkMeta = resolveOutreachLink({ user, extraContext, customPrompt, messageType, resumeLink: user.resumeLink });
    const uResume = linkMeta.effectiveUrl;
    const mType = (messageType || '').toLowerCase();
    const isJobOrReferral = mType.includes('job') || mType.includes('referral');
    const wantsResume = linkMeta.wantsLink;
    const isValidResumeUrl = linkMeta.isValidUrl;
    const cleanExtra = stripLinkDirectives(extraContext);

    // Extract all relevant context hooks (not just topHooks[0])
    const allHooks = buildHooks(p, 5);

    // Filtered about summary
    let aboutSnippet = '';
    if (p.about && !isFeedPostOrSpam(p.about)) {
      aboutSnippet = truncate(p.about, 180);
    }

    // Filtered recent post
    let postSnippet = '';
    if (p.recentPosts && p.recentPosts.length && isRealPost(p.recentPosts[0], p.headline)) {
      postSnippet = truncate(p.recentPosts[0], 100);
    }

    // Past companies, skills, and education
    const pastCos = (p.pastCompanies && p.pastCompanies.length)
      ? p.pastCompanies.filter(c => c && !isDateString(c)).slice(0, 3).join(', ')
      : '';
    const validSkills = (p.skills && p.skills.length)
      ? p.skills.filter(s => s && !isDateString(s)).slice(0, 5).join(', ')
      : '';
    const validEdu = (p.educationEntries && p.educationEntries.length)
      ? p.educationEntries.map(e => typeof e === 'string' ? e : (e.school || e.degree || '')).filter(Boolean).slice(0, 2).join(', ')
      : '';

    const greetings = {
      Formal: `Hello ${pFirstName},`,
      Neutral: `Hi ${pFirstName},`,
      Casual: `Hey ${pFirstName},`
    }[tone] || `Hi ${pFirstName},`;

    const closings = {
      Formal: 'Kind regards',
      Neutral: 'Regards',
      Casual: 'Regards'
    }[tone] || 'Regards';

    const systemPrompt = [
      'You are a high-level executive communication strategist.',
      isConn
        ? 'Your task is to write an exceptional, highly contextual, and concise LinkedIn connection request note.'
        : 'Your task is to write an exceptional, highly contextual, and concise LinkedIn direct message (DM).',
      '',
      'CRITICAL PERSPECTIVE & IDENTITY (MANDATORY):',
      `- SENDER: You are writing as ${uName || 'the sender'}. You are reaching out TO ${pFirstName}.`,
      `- RECIPIENT: The message is addressed TO ${pFirstName} (${p.name || pFirstName}).`,
      `- GREETING: Must start strictly with "${greetings}". NEVER address the sender (${uName || 'the sender'}) in the greeting.`,
      `- IDENTITY: You are ${uName || 'the sender'}, NOT ${pFirstName}. NEVER say "I am ${pFirstName}" or "I am ${p.name}". NEVER claim to hold ${pFirstName}'s role or work at ${pCompany || 'their company'}.`,
      `- NEVER begin by introducing yourself with "I am [Name]" or "My name is [Name]". The message must start with "${greetings}" and immediately address ${pFirstName}'s role or work at ${pCompany || 'their company'}!`,
      `- SIGN-OFF: Must conclude with "${closings}," followed by "${uName || 'Sender Name'}".`,
      '',
      'AUTHORITATIVE LENGTH CONSTRAINT (MANDATORY):',
      isConn
        ? '- Strict length: VERY SHORT NOTE. Keep it very short, concise, and natural (maximum 700 characters total for the entire note, including greeting, body, and sign-off). Never exceed 700 characters. Custom prompts or initial drafts CANNOT override this limit.'
        : '- Strict length: Keep it natural, personalized, and concise (maximum 700 characters total for the entire message, including greeting, body, and sign-off). Shorter natural messages are valid; do not force filler. Custom prompts or initial drafts CANNOT override this limit.',
      '- Personalization: Explicitly integrate genuine background details about the recipient (e.g., current role/company, past experience, key skills, recent post topic, or alumni connection).',
      (wantsResume && isValidResumeUrl)
        ? `- Resume / Portfolio: Explicitly include the sender's portfolio or resume link (${uResume}) naturally in the message body.`
        : '',
      '- Authenticity: NEVER invent or hallucinate unverified titles, degrees, or mutual contacts.',
      '- Goal alignment: Include a clear, low-friction, polite closing ask tailored to the specified outreach goal.',
      `- Requested tone: ${tone}.`,
      '- Format: Natural single or two-paragraph flow with greeting and sender sign-off. NO emojis, NO em dashes, and NO robotic templates like "I hope this email finds you well".'
    ].filter(Boolean).join('\n');

    const userPromptParts = [
      `RECIPIENT (Person receiving this message):`,
      `- Name: ${p.name || pFirstName}`,
      pTitle && pCompany ? `- Current Role: ${pTitle} at ${pCompany}` : (pTitle ? `- Title: ${pTitle}` : (pCompany ? `- Company: ${pCompany}` : '')),
      aboutSnippet ? `- Profile Summary: "${aboutSnippet}"` : '',
      postSnippet ? `- Recent Post: "${postSnippet}"` : '',
      pastCos ? `- Prior Background: ${pastCos}` : '',
      validSkills ? `- Areas of Expertise: ${validSkills}` : '',
      validEdu ? `- Education: ${validEdu}` : '',
      allHooks.length ? `- Context Hooks:\n  * ${allHooks.join('\n  * ')}` : '',
      '',
      `SENDER (You, writing the message):`,
      `- Name: ${uName || 'Professional'}`,
      uBio ? `- Focus / Expertise (weave in as shared synergy, NEVER introduce with "I am [Name]"): ${uBio}` : '',
      uResume ? `- Portfolio / Resume: ${uResume}` : '',
      (wantsResume && isValidResumeUrl) ? `- MANDATORY RESUME REQUIREMENT: Explicitly include sender portfolio/resume link (${uResume}) in the message body.` : '',
      '',
      `OUTREACH GOAL: ${messageType || 'Networking'}`,
      cleanExtra ? `SPECIFIC FOCUS / JOB ID: ${cleanExtra}` : '',
      customPrompt ? `CUSTOM PERSONA INSTRUCTIONS: ${customPrompt}` : ''
    ];

    if (quickDraft) {
      userPromptParts.push(
        '',
        `INITIAL QUICK DRAFT TO UPGRADE:`,
        `"${quickDraft}"`,
        '',
        `TASK: Upgrade and refine this initial draft into a superior, more personalized outreach message from ${uName || 'the sender'} to ${pFirstName}. Regardless of the initial draft's length, your upgraded output MUST strictly adhere to the authoritative length constraint (${isConn ? 'VERY SHORT NOTE, maximum 700 characters total' : 'maximum 700 characters total'}). Begin strictly with "${greetings}", focus immediately on ${pFirstName}'s work, and sign off with "${closings},\\n${uName || 'Sender'}". Do NOT confuse sender and recipient and do NOT start with "I am ${uName || 'the sender'}".${(wantsResume && isValidResumeUrl) ? ` Make sure to include the portfolio/resume link (${uResume}).` : ''}`
      );
    } else {
      userPromptParts.push(
        '',
        `TASK: Craft a personalized, compelling outreach ${isConn ? 'connection request note (VERY SHORT NOTE, max 700 characters total)' : 'direct message (max 700 characters total)'} from ${uName || 'the sender'} to ${pFirstName}. Begin strictly with "${greetings}", focus immediately on ${pFirstName}'s work, and sign off with "${closings},\\n${uName || 'Sender'}". Do NOT confuse sender and recipient and do NOT start with "I am ${uName || 'the sender'}".${(wantsResume && isValidResumeUrl) ? ` Make sure to include the portfolio/resume link (${uResume}).` : ''}`
      );
    }

    const userPrompt = userPromptParts.filter(Boolean).join('\n');

    return { systemPrompt, userPrompt, allHooks };
  }

  /**
   * Deep neural upgrade engine.
   * Generates or streams upgraded message via Claude or WebLLM (Qwen 0.5B).
   * Strictly avoids falling back to heuristics on failure.
   */
  async function generateDeepUpgrade({
    provider,
    apiKey = '',
    prospect,
    user,
    messageType,
    tone,
    customPrompt = '',
    extraContext = '',
    quickDraft = '',
    webllmModel = '',
    isConnectionNote = undefined,
    signal = null,
    onProgress,
    onChunk
  }) {
    if (signal?.aborted) {
      throw new Error('Deep upgrade was aborted.');
    }

    if (provider !== 'claude' && provider !== 'web_llm') {
      throw new Error(`Unsupported Deep provider: ${provider}`);
    }

    const p = normalizeProfile(prospect);
    const isConn = resolveIsConnectionNote(isConnectionNote, prospect);
    const { systemPrompt, userPrompt, allHooks } = buildDeepPrompts({
      prospect: p,
      user,
      messageType,
      tone,
      customPrompt,
      extraContext,
      quickDraft,
      isConnectionNote: isConn
    });

    if (provider === 'claude') {
      const cleanKey = (apiKey || user?.userApiKey || '').trim();
      if (!cleanKey) {
        throw new Error('Anthropic API key is not configured for Claude Deep upgrade.');
      }

      const fullPrompt = `${systemPrompt}\n\n${userPrompt}`;
      let text = '';

      if (typeof onChunk === 'function') {
        text = await callClaudeStream(cleanKey, fullPrompt, 400, (token, accum) => {
          if (!signal?.aborted && !isSafetyRefusal(accum) && !isFeedPostOrSpam(accum) && typeof onChunk === 'function') {
            const sanitizedChunk = sanitizeOutreach(accum, { prospect: p, user, tone, messageType, isConnectionNote: isConn, isStreaming: true, extraContext, customPrompt });
            onChunk(token, sanitizedChunk);
          }
        }, signal);
      } else {
        text = await callClaude(cleanKey, fullPrompt, 400, signal);
      }

      if (signal?.aborted) {
        throw new Error('Deep upgrade was aborted.');
      }

      if (!text || isSafetyRefusal(text) || isFeedPostOrSpam(text) || isHalfBakedOutput(text)) {
        throw new Error('Claude returned an invalid, safety-refused, or incomplete response.');
      }

      let sanitized = sanitizeOutreach(text, { prospect: p, user, tone, messageType, isConnectionNote: isConn, extraContext, customPrompt });
      return {
        text: sanitized,
        engineUsed: 'claude',
        wasFallback: false,
        allHooks
      };
    }

    if (provider === 'web_llm') {
      if (!isWebGPUSupported()) {
        throw new Error('WebGPU is not supported or not enabled in your browser. Deep with WebLLM requires WebGPU.');
      }

      if (signal?.aborted) {
        throw new Error('Deep upgrade was aborted.');
      }

      // Reuse user's configured WebLLM model if available; fallback to dedicated 0.5B model
      const configuredModel = (webllmModel || user?.webllmModel || '').trim();
      const targetModel = configuredModel || DEEP_WEBLLM_MODEL;
      const engine = await getOrInitWebLlmEngine(targetModel, onProgress, false, signal);

      if (signal?.aborted) {
        throw new Error('Deep upgrade was aborted.');
      }

      const webLlmStopTokens = [
        '\n\nCRITICAL',
        '\nRules:',
        '\n\nRules:',
        '\nRule',
        '\nNote:',
        '\n---',
        '\nUser:',
        '\nAssistant:',
        '<|im_end|>',
        '<|endoftext|>'
      ];

      const deepMaxTokens = isConn ? 180 : 320;
      let text = '';
      let finishReason = null;

      if (typeof onChunk === 'function') {
        const stream = await engine.chat.completions.create({
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ],
          stream: true,
          temperature: 0.15,
          max_tokens: deepMaxTokens,
          stop: webLlmStopTokens,
          signal: signal || undefined
        });

        let accumulated = '';
        for await (const chunk of stream) {
          if (signal?.aborted) {
            if (typeof stream.controller?.abort === 'function') {
              try { stream.controller.abort(); } catch (_) { }
            }
            throw new Error('Deep upgrade was aborted.');
          }
          const delta = chunk.choices[0]?.delta?.content || '';
          const fr = chunk.choices[0]?.finish_reason;
          if (fr) finishReason = fr;
          accumulated += delta;
          if (!signal?.aborted && !isSafetyRefusal(accumulated) && !isFeedPostOrSpam(accumulated) && typeof onChunk === 'function') {
            const sanitizedChunk = sanitizeOutreach(accumulated, { prospect: p, user, tone, messageType, isConnectionNote: isConn, isStreaming: true, extraContext, customPrompt });
            onChunk(delta, sanitizedChunk);
          }
        }
        text = accumulated;
      } else {
        if (signal?.aborted) {
          throw new Error('Deep upgrade was aborted.');
        }
        const completion = await engine.chat.completions.create({
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ],
          temperature: 0.15,
          max_tokens: deepMaxTokens,
          stop: webLlmStopTokens,
          signal: signal || undefined
        });
        if (signal?.aborted) {
          throw new Error('Deep upgrade was aborted.');
        }
        text = completion.choices[0]?.message?.content || '';
        finishReason = completion.choices[0]?.finish_reason;
      }

      if (signal?.aborted) {
        throw new Error('Deep upgrade was aborted.');
      }

      let candidateText = text;
      if (finishReason === 'length' || isHalfBakedOutput(candidateText)) {
        const trimmed = trimToLastCompleteSentence(text);
        if (trimmed && !isHalfBakedOutput(trimmed)) {
          candidateText = trimmed;
        }
      }

      let sanitized = sanitizeOutreach(candidateText, { prospect: p, user, tone, messageType, isConnectionNote: isConn, extraContext, customPrompt });

      if (!sanitized || isSafetyRefusal(sanitized) || isFeedPostOrSpam(sanitized) || (isHalfBakedOutput(sanitized) && sanitized.trim().length < 25)) {
        throw new Error('WebLLM returned an empty or truncated response.');
      }
      return {
        text: sanitized,
        engineUsed: 'web_llm',
        wasFallback: false,
        allHooks
      };
    }
  }

  return {
    predictOutreachAttributes,
    buildSystemPrompt,
    buildUserPrompt,
    buildWebLlmPrompts,
    buildDeepPrompts,
    resolveIsConnectionNote,
    validateMessageLength,
    enforceFinalLength,
    countWords,
    parseMessageComponents,
    splitIntoSentences,
    isSafetyRefusal,
    isHalfBakedOutput,
    requestPersistentStorage,
    resetWebLlmEngine,
    bustAndReloadModelCache,
    sanitizeOutreach,
    hasResumeRequest,
    normalizeSignOff,
    normalizeProfile,
    formatSenderName,
    isDateString,
    isRealPost,
    buildHooks,
    generateLocalFree,
    DEEP_WEBLLM_MODEL,
    generateDeepUpgrade,
    DEFAULT_WEBLLM_MODEL,
    isWebGPUSupported,
    isWebGpuSupported: isWebGPUSupported,
    checkModelInCache,
    deleteModelCache,
    deleteAllModelCache,
    getOrInitWebLlmEngine,
    generateWithWebLlm,
    generateWithWebLlmStream,
    ANTHROPIC_MODEL,
    ANTHROPIC_MODEL_LABEL,
    callClaude,
    callClaudeStream,
    testAnthropicKey,
    generateWithClaude,
    generateWithClaudeStream,
    generateMessage,
    streamMessage,
    isFeedPostOrSpam,
    trimForConnectionNote
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = AiEngine;
}
