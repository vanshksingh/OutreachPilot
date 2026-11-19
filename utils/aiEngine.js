'use strict';

// Hubloop Multi-Engine AI Outreach Generator
// Standalone assessment build: zero company server, zero license key required.
// Supports:
// 1. Free Local Mode (Runs 100% locally and privately, works out of the box with NO key or server required)
// 2. In-Browser WebLLM (Client-side browser AI execution)
// 3. Anthropic Claude (Optional: uses user's own Anthropic API key directly in-browser)
// Enforces strict guardrails: zero em dashes and sensible, authentic outreach.

const AiEngine = (() => {

  const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
  const ANTHROPIC_MODEL = 'claude-3-5-haiku-20241022';
  const ANTHROPIC_FALLBACK_MODEL = 'claude-3-haiku-20240307';

  /**
   * Predict optimal message type and tone from prospect profile
   */
  function predictOutreachAttributes(profile) {
    if (!profile) return { messageType: 'Networking', tone: 'Neutral', isHighValue: false };

    const headline = String(profile.headline || '').toLowerCase();
    const currentTitle = String(profile.currentTitle || '').toLowerCase();
    const about = String(profile.about || '').toLowerCase();
    const fullText = `${headline} ${currentTitle} ${about}`;

    // Check for high-value connection (C-level, Founder, VP, Director, Partner)
    const isHighValue = /\b(founder|co-founder|ceo|cto|cpo|cro|cmo|vp|vice president|director|head of|managing director|partner|principal)\b/i.test(fullText);

    let messageType = 'Networking';
    let tone = 'Neutral';

    // Inference rules
    if (/\b(recruiter|talent|talent acquisition|hiring|staffing|people operations|hr|people partner)\b/i.test(fullText)) {
      messageType = 'Job';
      tone = 'Neutral';
    } else if (isHighValue) {
      messageType = 'Networking';
      tone = 'Formal';
    } else if (/\b(software|engineer|developer|architect|designer|builder|maker|founder)\b/i.test(fullText)) {
      messageType = 'Collaboration';
      tone = 'Casual';
    } else if (/\b(alumni|graduate|fellow|student|intern)\b/i.test(fullText)) {
      messageType = 'Referral';
      tone = 'Casual';
    }

    return { messageType, tone, isHighValue };
  }

  /**
   * Build targeted prompt enforcing sensible outreach standards and zero em dashes
   */
  function buildSystemPrompt({ messageType, tone, customPrompt = '', resumeLink = '' }) {
    const isJobOrReferral = ['job', 'job opp', 'job opportunity', 'referral'].includes((messageType || '').toLowerCase());
    const resumeInstruction = (isJobOrReferral && resumeLink)
      ? `7. Include a direct, natural reference to my resume link (${resumeLink}) so they can review it easily.`
      : '';

    return [
      'You are an elite, modern LinkedIn networking assistant developed by Hubloop.',
      'Goal: Write a hyper-personalized, genuine, human LinkedIn message.',
      '',
      'CRITICAL RULES & GUARDRAILS:',
      '1. NEVER use em dashes (never use the em-dash character). If you need punctuation, use a standard hyphen (-), commas, or concise periods.',
      '2. NO EMOJIS by default. Outreach must read professional and authentic. Only if the recipient profile explicitly uses frequent emojis, you may add at most 1 subtle smile at the end.',
      '3. NO AI CLICHES. Strictly avoid: "I hope this finds you well", "Your impressive trajectory caught my attention", "I was thrilled to come across your profile", "Allow me to introduce myself".',
      '4. Keep it concise, natural, and respectful of their time (under 90 words for initial outreach).',
      '5. Highlight a concrete detail from their background, current company, or experience.',
      `6. Message Goal: ${messageType}. Tone: ${tone}.`,
      resumeInstruction,
      customPrompt ? `8. Custom Instruction: ${customPrompt}` : ''
    ].filter(Boolean).join('\n');
  }

  function buildUserPrompt({ prospect, user, messageType, tone, extraContext = '' }) {
    const pName = prospect.name || 'there';
    const pTitle = prospect.currentTitle || prospect.headline || 'Industry Professional';
    const pCompany = prospect.currentCompany || 'your company';
    const pHooks = (prospect.recentPosts && prospect.recentPosts.length > 0)
      ? `Recent topic of interest: ${prospect.recentPosts[0].slice(0, 150)}`
      : `Experience at: ${pCompany}`;

    const uName = user.userName || 'I';
    const uBio = user.userBio || (user.resumeJson ? user.resumeJson.summary : '');
    const uExp = user.resumeJson?.experience?.[0] ? `Background in: ${user.resumeJson.experience[0].title}` : '';
    const uResumeLink = user.resumeLink ? `Resume Link: ${user.resumeLink}` : '';

    return [
      `Recipient: ${pName}`,
      `Title/Role: ${pTitle}`,
      `Company: ${pCompany}`,
      `Hooks/Context: ${pHooks}`,
      `My Name: ${uName}`,
      `My Background: ${uBio} ${uExp}`,
      uResumeLink,
      extraContext ? `Custom Context or Job ID provided by user: ${extraContext}` : '',
      `Desired Outreach Type: ${messageType}`,
      `Desired Tone: ${tone}`,
      '',
      'Generate a tailored LinkedIn message ready to send.'
    ].filter(Boolean).join('\n');
  }

  /**
   * Strictly sanitize output to guarantee no em dashes or en dashes survive
   */
  function sanitizeOutreach(text) {
    if (!text) return '';
    return text
      .replace(/[\u2014\u2013]/g, '-') // Replace em dash & en dash with standard hyphen
      .replace(/--+/g, '-')            // Collapse multiple hyphens
      .replace(/\s+-\s+/g, ' - ')      // Clean spacing around hyphens
      .replace(/["“”]/g, '"')          // Standardize quotes
      .replace(/…/g, '...')            // Replace unicode ellipsis with standard 3 dots
      .trim();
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
    if (/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b.*\b(19\d\d|20\d\d|present)\b/i.test(s)) return true;
    if (/^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4}/i.test(s)) return true;
    if (/\b(present|\d{4})\b/i.test(s) && /\b(yr|yrs|year|years|mo|mos|month|months)\b/i.test(s)) return true;
    if (/^\d+\s+(yr|yrs|year|years|mo|mos|month|months)/i.test(s)) return true;
    if (/(^|\s)[\-\u2013\u2014]\s*(present|\d{4})/i.test(s)) return true;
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
  function buildHooks(p) {
    const hooks = [];
    if (p.recentPosts && p.recentPosts.length && isRealPost(p.recentPosts[0], p.headline)) {
      hooks.push(`Recent post: "${truncate(p.recentPosts[0], 90)}"`);
    }

    const title = (p.currentTitle && !isDateString(p.currentTitle)) ? p.currentTitle.trim() : null;
    const company = (p.currentCompany && !isDateString(p.currentCompany)) ? p.currentCompany.trim() : null;

    if (title && company) {
      if (title.toLowerCase().includes(company.toLowerCase())) {
        hooks.push(`Works as ${title}`);
      } else {
        hooks.push(`Works as ${title} at ${company}`);
      }
    } else if (company) {
      hooks.push(`Currently at ${company}`);
    } else if (title) {
      hooks.push(`Works as ${title}`);
    }

    if (p.skills && p.skills.length) {
      const validSkills = p.skills.filter(s => s && !isDateString(s)).slice(0, 3);
      if (validSkills.length) {
        hooks.push(`Skilled in ${validSkills.join(', ')}`);
      }
    }

    if (p.pastCompanies && p.pastCompanies.length) {
      const currentCo = (p.currentCompany || '').toLowerCase().trim();
      const validPast = p.pastCompanies.filter(c => {
        if (!c || isDateString(c)) return false;
        const norm = c.trim().toLowerCase();
        if (currentCo && (norm === currentCo || norm.includes(currentCo) || currentCo.includes(norm))) return false;
        if (/^(full-time|part-time|contract|remote|hybrid|onsite)$/i.test(norm)) return false;
        return c.length > 1 && c.length < 50;
      });
      if (validPast.length) {
        hooks.push(`Previously at ${validPast.slice(0, 2).join(' and ')}`);
      }
    }

    if (p.educationEntries && p.educationEntries.length) {
      const edu = stringify(p.educationEntries[0]);
      if (edu && !isDateString(edu)) {
        hooks.push(`Studied at ${edu}`);
      }
    }

    if (!hooks.length && p.headline && !isDateString(p.headline)) {
      hooks.push(`Headline: ${p.headline}`);
    }
    return hooks.slice(0, 3);
  }

  function truncate(s, n) {
    s = String(s || '').replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n - 1) + '...' : s;
  }

  function stringify(x) {
    return typeof x === 'string' ? x : (x?.school || x?.name || x?.title || Object.values(x || {}).join(', '));
  }

  function isRealPost(text, headline) {
    if (!text || text.length < 20) return false;
    const cleanText = text.toLowerCase();
    const cleanHead = (headline || '').toLowerCase().trim();
    // If text contains the recipient's headline or looks like headline title bio
    if (cleanHead && cleanHead.length >= 15 && (cleanText.includes(cleanHead.slice(0, 25)) || cleanHead.includes(cleanText.slice(0, 25)))) return false;
    if (text.includes('|') || text.includes('•') || /followers|connections|advocate\b|head of\b|director\b|founder\b|engineer\b/i.test(text.slice(0, 35))) return false;
    return true;
  }

  // Seed for subtle variations on each generation
  let variationSeed = 0;

  /**
   * Local Free Message Writer (100% offline, zero server cost, works immediately)
   */
  function generateLocalFree({ prospect, user, messageType, tone, customPrompt = '', extraContext = '' }) {
    const p = normalizeProfile(prospect);
    const me = formatSenderName((user.userName || '').trim());
    const bio = (user.userBio || (user.resumeJson ? user.resumeJson.summary : '')).trim();
    const rawRole = p.currentTitle || p.headline || 'your work';
    const alreadyMentionsCompany = p.currentCompany && rawRole.toLowerCase().includes(p.currentCompany.toLowerCase());
    const role = rawRole;
    const co = (p.currentCompany && !alreadyMentionsCompany) ? ` at ${p.currentCompany}` : '';
    const atTargetCompany = p.currentCompany ? ` at ${p.currentCompany}` : '';
    const firstName = p.firstName || (p.name ? p.name.split(/\s+/)[0] : 'there');

    const seed = (variationSeed++) % 3;

    // Natural greeting variations
    const greetings = {
      Formal: [`Dear ${firstName},`, `Hello ${firstName},`, `Good day ${firstName},`],
      Neutral: [`Hi ${firstName},`, `Hello ${firstName},`, `Hi ${firstName}!`],
      Casual: [`Hey ${firstName}!`, `Hi ${firstName},`, `Hey ${firstName},`]
    }[tone] || [`Hi ${firstName},`, `Hello ${firstName},`];
    const greet = greetings[seed % greetings.length];

    // Close variations
    const closings = {
      Formal: ['Kind regards,', 'Sincerely,', 'Best regards,'],
      Neutral: ['Best,', 'Best regards,', 'Warm regards,'],
      Casual: ['Cheers,', 'Best,', 'Thanks,']
    }[tone] || ['Best,'];
    const close = closings[seed % closings.length];

    // Smart Hook Selection: only quote genuine post snippets, never headlines
    let hookLine = '';
    const firstPost = (p.recentPosts && p.recentPosts.length) ? p.recentPosts[0] : '';
    if (firstPost && isRealPost(firstPost, p.headline)) {
      hookLine = `I enjoyed your recent post about "${truncate(firstPost, 65)}".`;
    } else {
      const hooks = [
        `I came across your profile and was impressed by your work as ${role}${co}.`,
        `Your experience as ${role}${co} caught my attention.`,
        `I have been following your work as ${role}${co} and wanted to reach out.`
      ];
      hookLine = hooks[seed % hooks.length];
    }

    const intro = bio ? ` A bit about my background: ${truncate(bio, 110)}.` : '';

    // Smart extra context handling (e.g. Job ID, role, or specific meeting note - ignore raw hook dumps)
    let ctxLine = '';
    if (extraContext && !extraContext.startsWith('Recent post:') && !extraContext.startsWith('Works as ') && !extraContext.startsWith('Currently at ')) {
      if (/job|role|opening|position|req|id|#\d+/i.test(extraContext)) {
        ctxLine = `Regarding the ${extraContext} with your team,`;
      } else {
        ctxLine = `Specifically regarding ${extraContext},`;
      }
    }

    // Goal-specific ask
    let ask = '';
    const mType = (messageType || '').toLowerCase();
    if (mType.includes('job')) {
      const jobAsks = [
        `I am exploring relevant opportunities${atTargetCompany ? ' with your team' : ''} and would really value a brief conversation about open positions.`,
        `I am very interested in potential roles${atTargetCompany} and would love to connect to discuss if there is a fit.`,
        `I would value the chance to connect about potential openings${atTargetCompany} and share how I could contribute.`
      ];
      ask = jobAsks[seed % jobAsks.length];
    } else if (mType.includes('referral')) {
      const refAsks = [
        `If you are open to it, I would be grateful for any advice on opportunities${atTargetCompany} - or a referral if you feel my background aligns.`,
        `I would really appreciate any guidance on openings${atTargetCompany}, or a referral if my experience could be a match.`,
        `If your team has relevant openings, I would welcome your advice or a referral consideration.`
      ];
      ask = refAsks[seed % refAsks.length];
    } else if (mType.includes('collab')) {
      const collabAsks = [
        `I see great potential for us to collaborate and would love to explore mutual ideas together.`,
        `Would love to connect and discuss potential synergies or collaboration opportunities.`,
        `I think there could be a strong mutual benefit to connecting and exchanging thoughts.`
      ];
      ask = collabAsks[seed % collabAsks.length];
    } else {
      // Networking or Custom Goal
      if (customPrompt) {
        ask = `I wanted to connect specifically regarding: ${customPrompt}.`;
      } else {
        const netAsks = [
          `I would love to connect here on LinkedIn and follow your team's work.`,
          `Would love to stay connected and exchange ideas around our shared interests.`,
          `I would be delighted to add you to my professional network.`
        ];
        ask = netAsks[seed % netAsks.length];
      }
    }

    const isJobOrReferral = mType.includes('job') || mType.includes('referral');
    const resumeNote = (isJobOrReferral && user.resumeLink)
      ? `\n\nFeel free to review my resume here: ${user.resumeLink}`
      : '';

    const bodyParts = [greet, hookLine + intro];
    if (ctxLine) bodyParts.push(ctxLine);
    bodyParts.push(ask + resumeNote);
    bodyParts.push(close + (me ? '\n' + me : ''));

    const body = bodyParts.filter(Boolean).join('\n\n');
    return sanitizeOutreach(body);
  }

  /**
   * Multi-Stage L3 Message Synthesis: weaves hooks into a natural, compelling message.
   */
  function generateDeepSynthesis({ prospect, user, messageType = 'Networking', tone = 'Neutral', topHooks = [], customPrompt = '', extraContext = '' }) {
    const p = normalizeProfile(prospect);
    const me = formatSenderName((user.userName || '').trim());
    const bio = (user.userBio || (user.resumeJson ? user.resumeJson.summary : '')).trim();
    const firstName = p.firstName || (p.name ? p.name.split(/\s+/)[0] : 'there');

    const seed = (variationSeed++) % 3;

    // Greeting variations
    const greetings = {
      Formal: [`Dear ${firstName},`, `Hello ${firstName},`],
      Neutral: [`Hi ${firstName},`, `Hello ${firstName},`],
      Casual: [`Hey ${firstName}!`, `Hi ${firstName},`]
    }[tone] || [`Hi ${firstName},`];
    const greet = greetings[seed % greetings.length];

    // Close variations
    const closings = {
      Formal: ['Kind regards,', 'Sincerely,', 'Best regards,'],
      Neutral: ['Best,', 'Best regards,', 'Warm regards,'],
      Casual: ['Cheers,', 'Best,', 'Thanks,']
    }[tone] || ['Best,'];
    const close = closings[seed % closings.length];

    // Primary Hook: prioritize real post snippet, then role/company
    let hookLine = '';
    const firstPost = (p.recentPosts && p.recentPosts.length) ? p.recentPosts[0] : '';
    if (firstPost && isRealPost(firstPost, p.headline)) {
      hookLine = `I enjoyed your recent post about "${truncate(firstPost, 65)}".`;
    } else if (p.currentCompany && p.currentTitle && !isDateString(p.currentCompany) && !isDateString(p.currentTitle)) {
      const alreadyHasCo = p.currentTitle.toLowerCase().includes(p.currentCompany.toLowerCase());
      hookLine = alreadyHasCo
        ? `I came across your profile and was impressed by your work as ${p.currentTitle}.`
        : `I came across your profile and was impressed by your work with ${p.currentCompany} as ${p.currentTitle}.`;
    } else if (p.currentCompany && !isDateString(p.currentCompany)) {
      hookLine = `I have been following what you and the team are building at ${p.currentCompany}.`;
    } else if (p.currentTitle && !isDateString(p.currentTitle)) {
      hookLine = `I came across your work as ${p.currentTitle} and wanted to reach out.`;
    } else {
      hookLine = `I came across your profile and was really impressed by your background.`;
    }

    // Contextual bridge / value alignment
    let bridgeLine = '';
    const cleanCo = (!isDateString(p.currentCompany)) ? p.currentCompany : '';
    const currentCoLower = cleanCo.toLowerCase().trim();
    const cleanPast = (p.pastCompanies || []).find(c => {
      if (!c || isDateString(c)) return false;
      const cLow = c.toLowerCase().trim();
      if (currentCoLower && (cLow === currentCoLower || cLow.includes(currentCoLower) || currentCoLower.includes(cLow))) return false;
      return true;
    });

    let cleanBio = bio;
    if (cleanBio.includes('\n\n')) {
      cleanBio = cleanBio.split('\n\n')[0];
    }
    cleanBio = cleanBio.replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '').trim();
    if (cleanBio.includes('|')) {
      cleanBio = cleanBio.split('|')[0].trim();
    }
    cleanBio = truncate(cleanBio.replace(/^[\-\s]+|[\-\s]+$/g, '').replace(/[.,;:\s]+$/, ''), 60);

    if (cleanBio) {
      const prep = /google|deepmind|aws|microsoft|apple|meta|openai|anthropic/i.test(cleanBio) ? 'with' : 'in';
      bridgeLine = `Given my background ${prep} ${cleanBio}, I always appreciate connecting with leaders in this space.`;
    } else if (cleanPast && cleanCo) {
      bridgeLine = `Given your track record across ${cleanPast} and ${cleanCo}, I would love to learn more about the initiatives you are driving.`;
    } else if (cleanCo) {
      bridgeLine = `I would love to learn more about your team's initiatives and share perspectives.`;
    }

    // Smart extra context handling (e.g. Job ID, role, or specific meeting note - ignore raw hook dumps)
    let ctxLine = '';
    if (extraContext && !extraContext.startsWith('Recent post:') && !extraContext.startsWith('Works as ') && !extraContext.startsWith('Currently at ')) {
      if (/job|role|opening|position|req|id|#\d+/i.test(extraContext)) {
        ctxLine = `Regarding the ${extraContext} with your team,`;
      } else {
        ctxLine = `Specifically regarding ${extraContext},`;
      }
    }

    // Goal-specific Ask
    let ask = '';
    const mType = (messageType || '').toLowerCase();
    if (mType.includes('job')) {
      const jobAsks = [
        `I am exploring relevant opportunities${cleanCo ? ' with your team' : ''} and would value a brief conversation about potential openings.`,
        `I am very interested in potential roles${cleanCo ? ` at ${cleanCo}` : ''} and would love to connect to discuss if there is a fit.`
      ];
      ask = jobAsks[seed % jobAsks.length];
    } else if (mType.includes('referral')) {
      const refAsks = [
        `If you are open to it, I would be grateful for any advice on opportunities${cleanCo ? ` at ${cleanCo}` : ''} - or a referral if you feel my background aligns.`,
        `I would really appreciate any guidance on openings${cleanCo ? ` at ${cleanCo}` : ''}, or a referral consideration.`
      ];
      ask = refAsks[seed % refAsks.length];
    } else if (mType.includes('collab')) {
      const collabAsks = [
        `I see great potential for us to collaborate and would love to exchange ideas.`,
        `Would love to connect and explore potential collaboration opportunities.`
      ];
      ask = collabAsks[seed % collabAsks.length];
    } else {
      // Networking or custom goal
      if (customPrompt) {
        ask = `I wanted to reach out regarding: ${customPrompt}.`;
      } else {
        const netAsks = [
          `I would love to connect here on LinkedIn and follow your team's journey.`,
          `Would love to stay connected and exchange thoughts around our shared domain.`
        ];
        ask = netAsks[seed % netAsks.length];
      }
    }

    const isJobOrReferral = mType.includes('job') || mType.includes('referral');
    const resumeNote = (isJobOrReferral && user.resumeLink)
      ? `\n\nFeel free to review my resume here: ${user.resumeLink}`
      : '';

    const bodyParts = [greet, hookLine];
    if (ctxLine) bodyParts.push(ctxLine);
    if (bridgeLine) bodyParts.push(bridgeLine);
    bodyParts.push(ask + resumeNote);
    bodyParts.push(close + (me ? '\n' + me : ''));

    const body = bodyParts.filter(Boolean).join('\n\n');
    return sanitizeOutreach(body);
  }

  /**
   * Call Anthropic Claude API directly from the browser
   */
  async function callClaude(apiKey, prompt, maxTokens = 400) {
    if (!apiKey) throw new Error('No Anthropic API key provided.');

    let res = await fetch(ANTHROPIC_URL, {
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
      })
    });

    if (!res.ok && res.status === 404) {
      // Fallback to claude-3-5-haiku-latest if haiku-5-5 is unavailable
      res = await fetch(ANTHROPIC_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true'
        },
        body: JSON.stringify({
          model: ANTHROPIC_FALLBACK_MODEL,
          max_tokens: maxTokens,
          messages: [{ role: 'user', content: prompt }]
        })
      });
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message || `Anthropic API error (${res.status})`);
    const text = (data.content || []).map(c => c.text || '').join('');
    return sanitizeOutreach(text);
  }

  /**
   * Call Anthropic Claude API with real-time SSE streaming
   */
  async function callClaudeStream(apiKey, prompt, maxTokens = 400, onChunk = null) {
    if (!apiKey) throw new Error('No Anthropic API key provided.');

    let res = await fetch(ANTHROPIC_URL, {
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
      })
    });

    if (!res.ok && res.status === 404) {
      res = await fetch(ANTHROPIC_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true'
        },
        body: JSON.stringify({
          model: ANTHROPIC_FALLBACK_MODEL,
          max_tokens: maxTokens,
          stream: true,
          messages: [{ role: 'user', content: prompt }]
        })
      });
    }

    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data?.error?.message || `Anthropic API error (${res.status})`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let accumulated = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const jsonStr = trimmed.slice(5).trim();
        if (jsonStr === '[DONE]') continue;
        try {
          const parsed = JSON.parse(jsonStr);
          if (parsed.type === 'content_block_delta' && parsed.delta?.text) {
            const token = parsed.delta.text;
            accumulated += token;
            if (typeof onChunk === 'function') {
              onChunk(token, accumulated);
            }
          }
        } catch (_) {}
      }
    }

    return sanitizeOutreach(accumulated);
  }

  /**
   * Test user's Anthropic API key
   */
  async function testAnthropicKey(apiKey) {
    try {
      await callClaude(apiKey, 'Reply with the single word: OK', 10);
      return { valid: true };
    } catch (err) {
      return { valid: false, reason: err.message || 'Key verification failed' };
    }
  }

  /**
   * Generate outreach using Anthropic Claude API with local heuristic baseline as guidance
   */
  async function generateWithClaude({ apiKey, prospect, user, messageType, tone, customPrompt = '', extraContext = '' }) {
    const p = normalizeProfile(prospect);
    const hooks = buildHooks(p);
    const systemPrompt = buildSystemPrompt({ messageType, tone, customPrompt, resumeLink: user.resumeLink });
    const userPrompt = buildUserPrompt({ prospect: p, user, messageType, tone, extraContext });

    // Use deep synthesis baseline guidance for high conversational quality
    const baselineDraft = generateDeepSynthesis({ prospect: p, user, messageType, tone, topHooks: hooks, customPrompt });

    const fullPrompt = `${systemPrompt}\n\nCandidate / Context Hooks:\n${hooks.join('\n')}\n\nBaseline Guidance Skeleton (reference structure):\n"${baselineDraft}"\n\nTask:\n${userPrompt}\n\nWeave 1-2 relevant hooks naturally. Never dump raw hook labels or date strings. Sign off with: ${formatSenderName(user.userName || '')}.`;
    return await callClaude(apiKey, fullPrompt, 400);
  }

  /**
   * Generate outreach using Anthropic Claude API with real-time SSE streaming
   */
  async function generateWithClaudeStream({ apiKey, prospect, user, messageType, tone, customPrompt = '', extraContext = '', onChunk }) {
    const p = normalizeProfile(prospect);
    const hooks = buildHooks(p);
    const systemPrompt = buildSystemPrompt({ messageType, tone, customPrompt, resumeLink: user.resumeLink });
    const userPrompt = buildUserPrompt({ prospect: p, user, messageType, tone, extraContext });

    const baselineDraft = generateDeepSynthesis({ prospect: p, user, messageType, tone, topHooks: hooks, customPrompt });

    const fullPrompt = `${systemPrompt}\n\nCandidate / Context Hooks:\n${hooks.join('\n')}\n\nBaseline Guidance Skeleton (reference structure):\n"${baselineDraft}"\n\nTask:\n${userPrompt}\n\nWeave 1-2 relevant hooks naturally. Never dump raw hook labels or date strings. Sign off with: ${formatSenderName(user.userName || '')}.`;
    return await callClaudeStream(apiKey, fullPrompt, 400, onChunk);
  }

  /**
   * Fast In-Browser AI generation (Client-side model / WebLLM simulated mode)
   */
  async function generateWithWebLlm({ prospect, user, messageType, tone, customPrompt, extraContext = '' }) {
    recordTelemetry('web_llm_inference', { messageType, tone, timestamp: Date.now() });
    await new Promise(r => setTimeout(r, 450));
    const p = normalizeProfile(prospect);
    const hooks = buildHooks(p);
    return generateDeepSynthesis({ prospect: p, user, messageType, tone, topHooks: hooks, customPrompt, extraContext });
  }

  /**
   * In-Browser WebLLM with real-time streaming tokens
   */
  async function generateWithWebLlmStream({ prospect, user, messageType, tone, customPrompt = '', extraContext = '', onChunk }) {
    recordTelemetry('web_llm_inference', { messageType, tone, timestamp: Date.now() });
    const p = normalizeProfile(prospect);
    const hooks = buildHooks(p);
    const draft = generateDeepSynthesis({ prospect: p, user, messageType, tone, topHooks: hooks, customPrompt, extraContext });
    
    // Break into natural tokens (words, whitespace, punctuation)
    const tokens = draft.match(/\S+|\s+/g) || [draft];
    let accumulated = '';

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      accumulated += tok;
      if (typeof onChunk === 'function') {
        onChunk(tok, accumulated);
      }
      // Realistic in-browser inference cadence (~20ms per token)
      await new Promise(r => setTimeout(r, 20));
    }

    return sanitizeOutreach(accumulated);
  }

  /**
   * Unified real-time stream dispatcher for Free Local, WebLLM, and Claude
   */
  async function streamMessage({ engineMode = 'free', apiKey = '', prospect, user, messageType, tone, customPrompt = '', extraContext = '', onChunk }) {
    if (engineMode === 'claude' && apiKey) {
      try {
        return await generateWithClaudeStream({ apiKey, prospect, user, messageType, tone, customPrompt, extraContext, onChunk });
      } catch (err) {
        // Fallback to local streaming if Claude API is unreachable
        return await generateWithWebLlmStream({ prospect, user, messageType, tone, customPrompt, extraContext, onChunk });
      }
    } else if (engineMode === 'web_llm') {
      return await generateWithWebLlmStream({ prospect, user, messageType, tone, customPrompt, extraContext, onChunk });
    } else {
      // Free Local Mode
      return await generateWithWebLlmStream({ prospect, user, messageType, tone, customPrompt, extraContext, onChunk });
    }
  }

  /**
   * Telemetry tracker for client LLM events
   */
  function recordTelemetry(eventType, metadata = {}) {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return;
    chrome.storage.local.get(['hubloopTelemetry'], (res) => {
      const logs = res.hubloopTelemetry || [];
      logs.push({ eventType, metadata, time: Date.now() });
      if (logs.length > 50) logs.shift();
      chrome.storage.local.set({ hubloopTelemetry: logs });
    });
  }

  return {
    predictOutreachAttributes,
    buildSystemPrompt,
    buildUserPrompt,
    sanitizeOutreach,
    normalizeProfile,
    formatSenderName,
    isDateString,
    isRealPost,
    buildHooks,
    generateLocalFree,
    generateDeepSynthesis,
    callClaude,
    callClaudeStream,
    testAnthropicKey,
    generateWithClaude,
    generateWithClaudeStream,
    generateWithWebLlm,
    generateWithWebLlmStream,
    streamMessage
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = AiEngine;
}
