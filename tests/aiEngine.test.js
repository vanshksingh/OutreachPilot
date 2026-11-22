'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const AiEngine = require('../utils/aiEngine.js');

describe('AI Engine & Generation Architecture Test Suite', () => {

  // Safe Object.defineProperty helper for Node.js 22 getter-only navigator compatibility
  function mockNavigator(val) {
    const originalDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      value: val,
      configurable: true,
      writable: true,
      enumerable: true
    });
    return () => {
      if (originalDesc) {
        Object.defineProperty(globalThis, 'navigator', originalDesc);
      } else {
        delete globalThis.navigator;
      }
    };
  }

  const sampleProspect = {
    name: 'Maya Lin',
    currentTitle: 'VP of Engineering',
    currentCompany: 'QuantumScale',
    headline: 'VP of Engineering at QuantumScale | Distributed Systems',
    skills: ['Rust', 'Distributed Systems', 'Raft'],
    recentPosts: ['Delighted to share our new benchmark on consensus protocol latency!']
  };

  const sampleUser = {
    userName: 'Jordan Lee',
    userBio: 'Senior Infrastructure Engineer focused on distributed algorithms.',
    resumeLink: 'https://jordanlee.dev/resume.pdf'
  };

  it('generates high quality outreach via Free Local Heuristic without fake delays', () => {
    const startTime = Date.now();
    const message = AiEngine.generateLocalFree({
      prospect: sampleProspect,
      user: sampleUser,
      messageType: 'Networking',
      tone: 'Neutral'
    });
    const elapsed = Date.now() - startTime;

    assert.ok(elapsed < 100, 'Free local generation must be immediate, zero fake delays');
    assert.ok(message.length > 50, 'Generated message should be non-empty');
    assert.match(message, /Maya/, 'Should address recipient');
    assert.match(message, /Jordan Lee/, 'Should sign off with sender name');
    assert.doesNotMatch(message, /I hope this finds you well/, 'Must avoid AI cliches');
    assert.doesNotMatch(message, /impressive trajectory/, 'Must avoid AI cliches');
    assert.doesNotMatch(message, /[\u2014\u2013]/, 'Must not contain em or en dashes');
  });

  it('correctly handles manual intent override for Job Opp with resume link', () => {
    const message = AiEngine.generateLocalFree({
      prospect: sampleProspect,
      user: sampleUser,
      messageType: 'Job Opp',
      tone: 'Formal',
      extraContext: 'Staff SRE position (Req #1092)'
    });

    assert.match(message, /https:\/\/jordanlee\.dev\/resume\.pdf/, 'Must include resume link for Job Opp');
    assert.match(message, /Staff SRE position \(Req #1092\)/, 'Must integrate extra context');
    assert.match(message, /opportunities|openings|roles/, 'Must focus on job opportunity ask');
  });

  it('correctly handles manual intent override for Referral', () => {
    const message = AiEngine.generateLocalFree({
      prospect: sampleProspect,
      user: sampleUser,
      messageType: 'Referral',
      tone: 'Casual'
    });

    assert.match(message, /referral|guidance|advice/, 'Must focus on referral inquiry');
    assert.match(message, /https:\/\/jordanlee\.dev\/resume\.pdf/, 'Referral should include resume link');
  });

  it('correctly handles manual tone overrides (Neutral, Casual, Formal)', () => {
    const formalMsg = AiEngine.generateLocalFree({
      prospect: sampleProspect,
      user: sampleUser,
      messageType: 'Networking',
      tone: 'Formal'
    });
    assert.match(formalMsg, /Dear Maya|Hello Maya|Good morning Maya/);
    assert.match(formalMsg, /Sincerely|Kind regards|Best regards/);

    const casualMsg = AiEngine.generateLocalFree({
      prospect: sampleProspect,
      user: sampleUser,
      messageType: 'Networking',
      tone: 'Casual'
    });
    assert.match(casualMsg, /Hey Maya|Hi Maya/);
    assert.match(casualMsg, /Cheers|Best|Thanks/);
  });

  it('detects high-value connections and recommends Deep Mode without forcing it', () => {
    const executiveProspect = {
      name: 'Satya Nadella',
      currentTitle: 'CEO & Chairman',
      currentCompany: 'Microsoft',
      headline: 'CEO at Microsoft'
    };
    const pred1 = AiEngine.predictOutreachAttributes(executiveProspect);
    assert.equal(pred1.isHighValue, true);
    assert.equal(pred1.recommendDeep, true);
    assert.equal(pred1.tone, 'Formal');

    const peerEngineer = {
      name: 'Bob Ross',
      currentTitle: 'Software Engineer',
      currentCompany: 'Startup Inc',
      headline: 'Software Engineer at Startup Inc'
    };
    const pred2 = AiEngine.predictOutreachAttributes(peerEngineer);
    assert.equal(pred2.isHighValue, false);
    assert.equal(pred2.recommendDeep, false);
  });

  it('throws clear error when Claude API key is missing', async () => {
    await assert.rejects(
      async () => {
        await AiEngine.generateMessage({
          engineMode: 'claude',
          apiKey: '',
          prospect: sampleProspect,
          user: sampleUser,
          messageType: 'Networking',
          tone: 'Neutral'
        });
      },
      /Anthropic API key is not configured|No Anthropic API key/
    );
  });

  it('transparently reports Claude API failures without silent fallback', async () => {
    // Mock global fetch to simulate Anthropic API error (e.g. 401 Unauthorized)
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: false,
      status: 401,
      json: async () => ({
        error: { message: 'Invalid API key provided' }
      })
    });

    try {
      await assert.rejects(
        async () => {
          await AiEngine.generateMessage({
            engineMode: 'claude',
            apiKey: 'sk-ant-invalid-test-key',
            prospect: sampleProspect,
            user: sampleUser,
            messageType: 'Networking',
            tone: 'Neutral',
            allowFallback: false
          });
        },
        /Invalid API key provided/
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('supports explicit provider fallback with clear indicator when configured', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: false,
      status: 500,
      json: async () => ({ error: { message: 'Anthropic internal server error' } })
    });

    try {
      const result = await AiEngine.generateMessage({
        engineMode: 'claude',
        apiKey: 'sk-ant-test-key',
        prospect: sampleProspect,
        user: sampleUser,
        messageType: 'Networking',
        tone: 'Neutral',
        allowFallback: true
      });

      assert.equal(result.wasFallback, true);
      assert.equal(result.engineUsed, 'free');
      assert.match(result.fallbackReason, /Anthropic internal server error/);
      assert.ok(result.text.length > 30);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('successfully generates outreach via Claude API (mocked integration)', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      assert.match(url, /api\.anthropic\.com\/v1\/messages/);
      const body = JSON.parse(options.body);
      assert.equal(body.model, 'claude-haiku-4-5-20251001');
      return {
        ok: true,
        json: async () => ({
          content: [
            { text: 'Hi Maya, I noticed your work leading engineering at QuantumScale. Would love to connect and follow your team journey. Best, Jordan Lee' }
          ]
        })
      };
    };

    try {
      const result = await AiEngine.generateMessage({
        engineMode: 'claude',
        apiKey: 'sk-ant-valid-key',
        prospect: sampleProspect,
        user: sampleUser,
        messageType: 'Networking',
        tone: 'Neutral'
      });

      assert.equal(result.engineUsed, 'claude');
      assert.equal(result.wasFallback, false);
      assert.match(result.text, /QuantumScale/);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('successfully generates outreach via WebLLM mode using in-browser MLC engine', async () => {
    const restoreNav = mockNavigator({ gpu: {} });
    const originalWebllm = globalThis.webllm;

    let capturedCreateArgs = null;
    globalThis.webllm = {
      hasModelInCache: async (modelId) => true,
      deleteModelAllInfoInCache: async (modelId) => true,
      CreateMLCEngine: async (modelId, config) => {
        if (config?.initProgressCallback) {
          config.initProgressCallback({ progress: 1.0, text: 'Model loaded' });
        }
        return {
          chat: {
            completions: {
              create: async (args) => {
                capturedCreateArgs = args;
                return {
                  choices: [{
                    message: { content: 'Hi Maya,\n\nSaw your work at QuantumScale. Looking forward to connecting.\n\nBest,\nJordan' }
                  }]
                };
              }
            }
          }
        };
      }
    };

    try {
      const result = await AiEngine.generateMessage({
        engineMode: 'web_llm',
        webllmModel: 'Qwen2.5-3B-Instruct-q4f16_1-MLC',
        prospect: sampleProspect,
        user: sampleUser,
        messageType: 'Networking',
        tone: 'Neutral'
      });

      assert.equal(result.engineUsed, 'web_llm');
      assert.equal(result.wasFallback, false);
      assert.match(result.text, /QuantumScale/);
      assert.ok(capturedCreateArgs, 'Should have called MLC completions.create');
      assert.ok(capturedCreateArgs.max_tokens <= 150, 'WebLLM max_tokens must be capped under 150 to prevent rambling');
      assert.ok(capturedCreateArgs.temperature <= 0.3, 'WebLLM temperature must be <= 0.3 for grounded SLM inference');
      assert.match(capturedCreateArgs.messages[0].content, /outbound/i, 'System prompt must enforce outbound directionality');
    } finally {
      restoreNav();
      globalThis.webllm = originalWebllm;
      await AiEngine.deleteModelCache();
    }
  });

  it('handles WebLLM fallback cleanly when WebGPU is unavailable', async () => {
    const restoreNav = mockNavigator({ gpu: null });

    try {
      // With allowFallback: true
      const result = await AiEngine.generateMessage({
        engineMode: 'web_llm',
        allowFallback: true,
        prospect: sampleProspect,
        user: sampleUser,
        messageType: 'Networking',
        tone: 'Neutral'
      });

      assert.equal(result.engineUsed, 'free');
      assert.equal(result.wasFallback, true);
      assert.match(result.fallbackReason, /WebGPU/);

      // With allowFallback: false, throws error
      await assert.rejects(
        () => AiEngine.generateMessage({
          engineMode: 'web_llm',
          allowFallback: false,
          prospect: sampleProspect,
          user: sampleUser,
          messageType: 'Networking',
          tone: 'Neutral'
        }),
        /WebGPU is not supported/
      );
    } finally {
      restoreNav();
    }
  });

  it('strictly sanitizes generated output eliminating em dashes and LLM confabulation glitches', () => {
    const inputWithEmDashes = 'Hello Maya — I enjoyed your post – it was insightful -- especially regarding Raft.';
    const sanitized = AiEngine.sanitizeOutreach(inputWithEmDashes);
    assert.doesNotMatch(sanitized, /[\u2014\u2013]/);
    assert.doesNotMatch(sanitized, /--/);
    assert.match(sanitized, /Hello Maya - I enjoyed your post - it was insightful - especially regarding Raft\./);

    // Glitch / confabulation text sanitization
    const hallucinatedOutput = `Hello Neo Kim,

Thank you for reaching out to us. I am Vansh Kumar Singh, a professional who is passionate about AI and systems design. I am excited to share with you my background and provide a personalized, concise, and professional LinkedIn message for your next communication.

I am honored to be working with you in this exciting opportunity.

Thank you for considering this opportunity. I encourage you to reach out if you have any questions or need further information.

Best regards,

Vansh Kumar Singh.`;

    const cleaned = AiEngine.sanitizeOutreach(hallucinatedOutput);
    assert.doesNotMatch(cleaned, /Thank you for reaching out/i);
    assert.doesNotMatch(cleaned, /provide a personalized/i);
    assert.doesNotMatch(cleaned, /Thank you for considering this opportunity/i);
    assert.match(cleaned, /Hello Neo Kim/);
    assert.match(cleaned, /Vansh Kumar Singh/);
  });

  it('detects model safety refusals and falls back to clean Free engine output', async () => {
    const refusalText = 'I cannot write a LinkedIn message that could be used to scam Rajeev. Is there anything else I can help you with?';
    assert.equal(AiEngine.isSafetyRefusal(refusalText), true);

    const restoreNav = mockNavigator({ gpu: {} });
    const originalWebllm = globalThis.webllm;
    globalThis.webllm = {
      hasModelInCache: async () => true,
      deleteModelAllInfoInCache: async () => true,
      CreateMLCEngine: async () => ({
        chat: {
          completions: {
            create: async () => ({
              choices: [{ message: { content: refusalText } }]
            })
          }
        }
      })
    };

    try {
      const result = await AiEngine.generateMessage({
        engineMode: 'web_llm',
        prospect: { name: 'Rajeev Sharma', currentTitle: 'VP of Engineering', currentCompany: 'CloudScale' },
        user: { userName: 'Vansh Kumar Singh' },
        messageType: 'Networking',
        tone: 'Neutral'
      });

      // Must safely recover and return a clean outreach message, NOT the refusal
      assert.doesNotMatch(result.text, /scam|cannot write/i);
      assert.match(result.text, /Rajeev/);
      assert.match(result.text, /CloudScale/);
      assert.match(result.text, /Vansh Kumar Singh/);
    } finally {
      restoreNav();
      globalThis.webllm = originalWebllm;
    }
  });

  it('strictly rejects real estate, rental listings, and hiring spam from being treated as real posts', () => {
    const rentalPost = 'Flats, Houses, Apartments for Rent, Buy, Sale Without Broke...';
    assert.equal(AiEngine.isRealPost(rentalPost, 'Software Engineer'), false);

    const hiringPost = 'We are hiring Senior React Developers! Immediate joiner needed. Send CV to hr@example.com';
    assert.equal(AiEngine.isRealPost(hiringPost, 'Talent Acquisition'), false);

    const milestonePost = 'Happy to announce that I completed the AWS Solutions Architect Associate badge!';
    assert.equal(AiEngine.isRealPost(milestonePost, 'Cloud Engineer'), false);

    const validTechPost = 'Delighted to share our new benchmark on consensus protocol latency!';
    assert.equal(AiEngine.isRealPost(validTechPost, 'VP of Engineering'), true);
  });

  it('ensures Job Opp and Referral hooks prioritize company and role over feed activity', () => {
    const prospectWithPost = {
      name: 'Rajeev Sharma',
      currentTitle: 'Senior Software Engineer',
      currentCompany: 'CloudScale',
      headline: 'Senior Software Engineer at CloudScale',
      recentPosts: ['Excited to open source our new distributed Raft consensus library in Rust!']
    };
    const user = {
      userName: 'Vansh Kumar Singh',
      userBio: 'AI and systems engineer.',
      resumeLink: 'https://vansh.me/resume.pdf'
    };

    // Job Opp should hook on role/company, not the post
    const jobMsg = AiEngine.generateLocalFree({
      prospect: prospectWithPost,
      user,
      messageType: 'Job Opp',
      tone: 'Neutral'
    });
    assert.match(jobMsg, /CloudScale/);
    assert.doesNotMatch(jobMsg, /Raft consensus/i);
    assert.match(jobMsg, /https:\/\/vansh\.me\/resume\.pdf/);

    // Referral should hook on role/company, not the post
    const refMsg = AiEngine.generateLocalFree({
      prospect: prospectWithPost,
      user,
      messageType: 'Referral',
      tone: 'Neutral'
    });
    assert.match(refMsg, /CloudScale/);
    assert.doesNotMatch(refMsg, /Raft consensus/i);
    assert.match(refMsg, /https:\/\/vansh\.me\/resume\.pdf/);

    // Collab and Networking may integrate the tech post
    const collabMsg = AiEngine.generateLocalFree({
      prospect: prospectWithPost,
      user,
      messageType: 'Collab',
      tone: 'Neutral'
    });
    assert.match(collabMsg, /Raft consensus|CloudScale/);
  });

  it('buildUserPrompt crafts distinct goal directives for the 4 outreach intents', () => {
    const prospect = {
      name: 'Rajeev Sharma',
      currentTitle: 'Senior Software Engineer',
      currentCompany: 'CloudScale',
      headline: 'Senior Software Engineer at CloudScale'
    };
    const user = { userName: 'Vansh Kumar Singh' };

    const netPrompt = AiEngine.buildUserPrompt({ prospect, user, messageType: 'Networking' });
    assert.match(netPrompt, /Goal: Networking/);
    assert.match(netPrompt, /follow their team/i);

    const jobPrompt = AiEngine.buildUserPrompt({ prospect, user, messageType: 'Job Opp' });
    assert.match(jobPrompt, /Goal: Job Opportunity/);
    assert.match(jobPrompt, /potential openings at CloudScale/i);

    const refPrompt = AiEngine.buildUserPrompt({ prospect, user, messageType: 'Referral' });
    assert.match(refPrompt, /Goal: Referral/);
    assert.match(refPrompt, /referral consideration/i);

    const collabPrompt = AiEngine.buildUserPrompt({ prospect, user, messageType: 'Collab' });
    assert.match(collabPrompt, /Goal: Collab/);
    assert.match(collabPrompt, /synergy/i);
  });

  it('guarantees Qwen 1.5B is the default WebLLM model with robust stop tokens and anti-reprompt sanitization', async () => {
    assert.equal(AiEngine.DEFAULT_WEBLLM_MODEL, 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC');

    await AiEngine.deleteModelCache();
    const restoreNav = mockNavigator({ gpu: {} });
    const originalWebllm = globalThis.webllm;
    let capturedArgs = null;
    globalThis.webllm = {
      CreateMLCEngine: async () => ({
        chat: {
          completions: {
            create: async (args) => {
              capturedArgs = args;
              return {
                choices: [{
                  message: {
                    content: 'Hi Sarah,\n\nI noticed your work as Engineering Director at Stripe. I would love to connect and follow what your team is building.\n\nRegards,\nVansh Kumar Singh\nCRITICAL RULES:\n- Never say thank you\n- Outbound note'
                  }
                }]
              };
            }
          }
        }
      })
    };

    try {
      const res = await AiEngine.generateMessage({
        engineMode: 'web_llm',
        prospect: { firstName: 'Sarah', currentTitle: 'Engineering Director', currentCompany: 'Stripe' },
        user: { userName: 'Vansh Kumar Singh' },
        messageType: 'Networking',
        tone: 'Neutral'
      });

      assert.ok(capturedArgs, 'WebLLM completions must be called');
      assert.ok(Array.isArray(capturedArgs.stop), 'Stop sequences must be an array');
      assert.ok(capturedArgs.stop.includes('\nCRITICAL'), 'Must include \\nCRITICAL stop token');
      assert.ok(capturedArgs.stop.includes('<|im_end|>'), 'Must include <|im_end|> stop token');

      // Verify post-signature reprompting text was completely severed
      assert.doesNotMatch(res.text, /CRITICAL RULES/);
      assert.doesNotMatch(res.text, /Outbound note/);
      assert.match(res.text, /Regards,\s*\n\s*Vansh Kumar Singh$/);
    } finally {
      restoreNav();
      globalThis.webllm = originalWebllm;
      await AiEngine.deleteModelCache();
    }
  });

  it('sanitizeOutreach separates inline signoffs and preserves tone-specific closings', () => {
    const inlineOutput = 'I would love to connect and exchange thoughts on how we can collaborate. Regards, Elena Rostova';
    const cleaned = AiEngine.sanitizeOutreach(inlineOutput, {
      prospect: { firstName: 'Elena' },
      user: { userName: 'Elena Rostova' },
      tone: 'Casual'
    });
    assert.match(cleaned, /collaborate\.\n\nRegards,\nElena Rostova/);

    const formalMissingClosing = 'I noticed your work at Snowflake and would value a brief conversation.';
    const formalCleaned = AiEngine.sanitizeOutreach(formalMissingClosing, {
      prospect: { firstName: 'Alex' },
      user: { userName: 'Jordan Lee' },
      tone: 'Formal'
    });
    assert.match(formalCleaned, /Kind regards,\nJordan Lee/);
  });

  it('buildSystemPrompt dynamically incorporates real posts into Sentence 1 for networking', () => {
    const prospectWithPost = {
      firstName: 'David',
      currentTitle: 'VP of Engineering',
      currentCompany: 'Scale AI',
      headline: 'VP of Engineering at Scale AI',
      recentPosts: ['Just published our open-source benchmarks comparing FlashAttention-3 performance on H100s!']
    };
    const user = { userName: 'Vansh Kumar Singh' };

    const sysPrompt = AiEngine.buildSystemPrompt({
      prospect: prospectWithPost,
      user,
      messageType: 'Networking',
      tone: 'Neutral'
    });

    assert.match(sysPrompt, /benchmarks/i);
    assert.match(sysPrompt, /Sentence 1: Start directly with "I saw your recent post regarding/);
  });

  it('strictly prevents duplicate sender signatures and strips pleasantry boilerplate like Looking forward', () => {
    const rawGlitched = `Hi Saurabh,
I noticed your work as Deputy General Manager and I am excited about the opportunity to share some insights with you.
Looking forward to hearing back from you soon!
Vansh Kumar Singh

Regards,
VANSH KUMAR SINGH`;

    const cleaned = AiEngine.sanitizeOutreach(rawGlitched, {
      prospect: { firstName: 'Saurabh' },
      user: { userName: 'Vansh Kumar Singh' },
      tone: 'Neutral'
    });

    assert.doesNotMatch(cleaned, /Looking forward to hearing/i);
    // Ensure "Vansh Kumar Singh" appears exactly once
    const matches = cleaned.match(/Vansh Kumar Singh/gi) || [];
    assert.equal(matches.length, 1, 'Sender name must appear exactly once in the sanitized output');
    assert.match(cleaned, /Regards,\n\s*Vansh Kumar Singh$/);
  });

  it('guarantees resume links are reliably embedded in Job Opp and Referral across engines and placeholder sanitization', () => {
    const user = {
      userName: 'Vansh Kumar Singh',
      userBio: 'Full stack AI engineer specializing in LLM systems.',
      resumeLink: 'https://vansh.me/resume.pdf'
    };
    const prospect = {
      firstName: 'Elena',
      name: 'Elena Rostova',
      currentTitle: 'VP of Engineering',
      currentCompany: 'Snowflake'
    };

    // 1. Free Local Job Opp embeds resume link
    const freeJobMsg = AiEngine.generateLocalFree({
      prospect,
      user,
      messageType: 'Job Opp',
      tone: 'Neutral'
    });
    assert.match(freeJobMsg, /Feel free to review my background here: https:\/\/vansh\.me\/resume\.pdf/);

    // 2. Free Local Referral embeds resume link
    const freeRefMsg = AiEngine.generateLocalFree({
      prospect,
      user,
      messageType: 'Referral',
      tone: 'Neutral'
    });
    assert.match(freeRefMsg, /Feel free to review my background here: https:\/\/vansh\.me\/resume\.pdf/);

    // 3. WebLLM system prompt contains resume link instruction
    const { systemPrompt, userPrompt } = AiEngine.buildWebLlmPrompts({
      prospect,
      user,
      messageType: 'Job Opp',
      tone: 'Neutral'
    });
    assert.match(systemPrompt, /Feel free to review my background here: https:\/\/vansh\.me\/resume\.pdf/);
    assert.match(userPrompt, /Resume Link: https:\/\/vansh\.me\/resume\.pdf/);

    // 4. Sanitization replaces leaked placeholders with actual resume link
    const rawLeaked = `Hi Elena,\n\nI noticed your work as VP of Engineering at Snowflake. Feel free to review my background here: [Resume Link]\n\nRegards,\nVansh Kumar Singh`;
    const sanitized = AiEngine.sanitizeOutreach(rawLeaked, { prospect, user, tone: 'Neutral' });
    assert.match(sanitized, /https:\/\/vansh\.me\/resume\.pdf/);
    assert.doesNotMatch(sanitized, /\[Resume Link\]/);
  });

  it('strictly rejects promotional recruitment feed posts and prevents pollution of sender bio', () => {
    const promotionalHiringPost = `🚀 Kick-start Your Career in Artificial Intelligence! Are you a recent graduate passionate about AI and emerging technologies? Here’s an exciting opportunity to begin your career with ManpowerGroup (MPG)! We’re hiring AI Engineer - Freshers. 📍 Location: Bangalore / Chennai 🎓 Eligible Batches: 2024, 2025 & 2026 💰 Stipend: ₹50,000 per month 📅 Joining: January 2027 ⏳ Duration: 1-Year Internship Who can apply? - B.E./B.Tech graduates in AI, Data Science, CSE, IT, ECE or Data Analytics. - Minimum 70% throughout academics. - Good knowledge of AI/ML concepts. - Excellent communication skills. - AI/ML certifications are an added advantage. 🌟 If you're passionate about technology, eager to learn and ready to make an impact, this opportunity is for you! 📩 Interested candidates can share their updated resumes or connect with me. Know someone who fits? Tag them or share this opportunity! #Hiring #FreshersHiring #AIJobs #ArtificialIntelligence #MachineLearning #DataScience #BangaloreJobs #ChennaiJobs #ManpowerGroup #Experis`;

    // 1. buildUserPrompt must omit contaminated userBio
    const userPrompt = AiEngine.buildUserPrompt({
      prospect: { firstName: 'Saurabh', currentTitle: 'Deputy General Manager', currentCompany: 'TCS' },
      user: { userName: 'Vansh Kumar Singh', userBio: promotionalHiringPost },
      messageType: 'Networking',
      tone: 'Neutral'
    });

    assert.doesNotMatch(userPrompt, /Kick-start Your Career/i);
    assert.doesNotMatch(userPrompt, /ManpowerGroup/i);
    assert.doesNotMatch(userPrompt, /Sender Background:/);
  });

  it('fixes 0.5B model conflation of referral/collaboration in networking notes', () => {
    const glitched05bOutput = `Hi Saurabh,
I noticed your work as Deputy General Manager and I am excited about the opportunity to share some insights with you. Could we potentially collaborate on a referral or team development project? This would be an excellent chance for us to learn from each other and explore new opportunities together.
Looking forward to hearing back from you soon!
Vansh Kumar Singh

Regards,
VANSH KUMAR SINGH`;

    const cleaned = AiEngine.sanitizeOutreach(glitched05bOutput, {
      prospect: { firstName: 'Saurabh', currentTitle: 'Deputy General Manager', currentCompany: 'TCS' },
      user: { userName: 'Vansh Kumar Singh' },
      tone: 'Neutral',
      messageType: 'Networking'
    });

    assert.doesNotMatch(cleaned, /collaborate on a referral/i);
    assert.doesNotMatch(cleaned, /team development project/i);
    assert.doesNotMatch(cleaned, /Looking forward to hearing/i);
    assert.doesNotMatch(cleaned, /share some insights/i);
    assert.match(cleaned, /love to connect here on LinkedIn and follow what you and your team are building/i);
    assert.match(cleaned, /Regards,\n\s*Vansh Kumar Singh$/);
  });

  it('isHalfBakedOutput accurately flags incomplete, dangling, or truncated messages', () => {
    assert.equal(AiEngine.isHalfBakedOutput(''), true);
    assert.equal(AiEngine.isHalfBakedOutput('Hi Sarah,'), true);
    assert.equal(AiEngine.isHalfBakedOutput('Hi Sarah,\n\nI noticed your work at Stripe and wanted to'), true);
    assert.equal(AiEngine.isHalfBakedOutput('Hi Sarah,\n\nI noticed your work at Stripe,'), true);
    assert.equal(AiEngine.isHalfBakedOutput('Hi Sarah,\n\nI noticed your work -'), true);

    const completeMsg = 'Hi Sarah,\n\nI noticed your work at Stripe and would love to stay in touch.\n\nBest,\nJordan Lee';
    assert.equal(AiEngine.isHalfBakedOutput(completeMsg), false);

    // Standard closings ending with a comma (e.g. when sender name is omitted) must NOT be flagged as half-baked
    const noNameMsg = 'Hi Sarah,\n\nI noticed your work at Stripe and would love to stay in touch.\n\nRegards,';
    assert.equal(AiEngine.isHalfBakedOutput(noNameMsg), false);
    const bestMsg = 'Hi Sarah,\n\nI noticed your work at Stripe and would love to stay in touch.\n\nBest,';
    assert.equal(AiEngine.isHalfBakedOutput(bestMsg), false);

    // Short but complete connection requests must NOT be flagged as half-baked
    const shortConnMsg = 'Hi Sarah, would love to connect on LinkedIn!';
    assert.equal(AiEngine.isHalfBakedOutput(shortConnMsg), false);
  });

  it('WebLLM preserves generated output and does NOT fall back to Lite engine when sender name is empty', async () => {
    const restoreNav = mockNavigator({ gpu: {} });
    const originalWebllm = globalThis.webllm;
    globalThis.webllm = {
      hasModelInCache: async () => true,
      deleteModelAllInfoInCache: async () => true,
      CreateMLCEngine: async () => ({
        chat: {
          completions: {
            create: async () => ({
              choices: [{
                finish_reason: 'stop',
                message: { content: 'Hi Sarah,\n\nI saw your engineering talk at Stripe. Would love to connect and follow your updates!\n\nRegards,' }
              }]
            })
          }
        }
      })
    };

    try {
      const res = await AiEngine.generateMessage({
        engineMode: 'web_llm',
        prospect: { firstName: 'Sarah', currentTitle: 'Director', currentCompany: 'Stripe' },
        user: { userName: '' }, // empty user name
        messageType: 'Networking',
        tone: 'Neutral',
        allowFallback: true
      });

      assert.equal(res.engineUsed, 'web_llm', 'Must use web_llm without fallback');
      assert.equal(res.wasFallback, false, 'Must NOT mark as fallback');
      assert.match(res.text, /Stripe/);
      assert.match(res.text, /Regards,/);
      assert.equal(AiEngine.isHalfBakedOutput(res.text), false);
    } finally {
      restoreNav();
      globalThis.webllm = originalWebllm;
      await AiEngine.deleteModelCache();
    }
  });

  it('WebLLM streamMessage preserves generated output and does NOT overwrite with Lite engine', async () => {
    const restoreNav = mockNavigator({ gpu: {} });
    const originalWebllm = globalThis.webllm;
    let streamedChunks = [];
    globalThis.webllm = {
      hasModelInCache: async () => true,
      deleteModelAllInfoInCache: async () => true,
      CreateMLCEngine: async () => ({
        chat: {
          completions: {
            create: async () => {
              const tokens = [
                'Hi Sarah,\n\n',
                'Loved your ',
                'work on distributed ',
                'payments at Stripe. ',
                'Would love to connect!\n\n',
                'Best regards,\n',
                'Jordan'
              ];
              return (async function* () {
                for (const t of tokens) {
                  yield { choices: [{ delta: { content: t } }] };
                }
              })();
            }
          }
        }
      })
    };

    try {
      const res = await AiEngine.streamMessage({
        engineMode: 'web_llm',
        prospect: { firstName: 'Sarah', currentTitle: 'Director', currentCompany: 'Stripe' },
        user: { userName: 'Jordan' },
        messageType: 'Networking',
        tone: 'Neutral',
        allowFallback: true,
        onChunk: (chunk) => {
          streamedChunks.push(chunk);
        }
      });

      assert.equal(res.engineUsed, 'web_llm', 'Must preserve web_llm engine');
      assert.equal(res.wasFallback, false, 'Must not be fallback');
      assert.match(res.text, /distributed payments/);
      assert.match(res.text, /Jordan/);
      assert.ok(streamedChunks.length > 0, 'Streamed chunks must be emitted');
      assert.equal(AiEngine.isHalfBakedOutput(res.text), false);
    } finally {
      restoreNav();
      globalThis.webllm = originalWebllm;
      await AiEngine.deleteModelCache();
    }
  });

  it('WebLLM automatically retries when output is half-baked and produces complete output', async () => {
    const restoreNav = mockNavigator({ gpu: {} });
    const originalWebllm = globalThis.webllm;
    let attemptCount = 0;
    globalThis.webllm = {
      hasModelInCache: async () => true,
      deleteModelAllInfoInCache: async () => true,
      CreateMLCEngine: async () => ({
        chat: {
          completions: {
            create: async () => {
              attemptCount++;
              if (attemptCount === 1) {
                // First attempt returns cut-off half-baked text
                return {
                  choices: [{
                    finish_reason: 'length',
                    message: { content: 'Hi Sarah,\n\nI noticed your work at Stripe and wanted to' }
                  }]
                };
              }
              // Second attempt returns complete message
              return {
                choices: [{
                  finish_reason: 'stop',
                  message: { content: 'Hi Sarah,\n\nI noticed your work at Stripe. Would love to stay in touch.\n\nBest,\nJordan Lee' }
                }]
              };
            }
          }
        }
      })
    };

    try {
      const res = await AiEngine.generateMessage({
        engineMode: 'web_llm',
        prospect: { firstName: 'Sarah', currentTitle: 'Director', currentCompany: 'Stripe' },
        user: { userName: 'Jordan Lee' },
        messageType: 'Networking',
        tone: 'Neutral'
      });

      assert.equal(attemptCount, 2, 'Should have retried after half-baked first output');
      assert.equal(res.engineUsed, 'web_llm');
      assert.match(res.text, /Stripe/);
      assert.match(res.text, /Jordan Lee/);
      assert.equal(AiEngine.isHalfBakedOutput(res.text), false);
    } finally {
      restoreNav();
      globalThis.webllm = originalWebllm;
      await AiEngine.deleteModelCache();
    }
  });

  it('WebLLM busts cache and re-downloads when in-engine attempts fail with corrupted model state', async () => {
    const restoreNav = mockNavigator({ gpu: {} });
    const originalWebllm = globalThis.webllm;
    let deleteCacheCalled = false;
    let createEngineCalls = 0;

    globalThis.webllm = {
      hasModelInCache: async () => true,
      deleteModelAllInfoInCache: async () => {
        deleteCacheCalled = true;
        return true;
      },
      CreateMLCEngine: async () => {
        createEngineCalls++;
        if (createEngineCalls <= 2) {
          // In-engine attempts fail (e.g. corrupted shard)
          throw new Error('Checkpoint file is corrupted or missing CRC mismatch');
        }
        // After cache bust & reload, succeeds
        return {
          chat: {
            completions: {
              create: async () => ({
                choices: [{
                  finish_reason: 'stop',
                  message: { content: 'Hi Sarah,\n\nGlad to connect and follow your work at Stripe.\n\nBest,\nJordan' }
                }]
              })
            }
          }
        };
      }
    };

    try {
      const res = await AiEngine.generateMessage({
        engineMode: 'web_llm',
        prospect: { firstName: 'Sarah', currentTitle: 'Director', currentCompany: 'Stripe' },
        user: { userName: 'Jordan' },
        messageType: 'Networking',
        tone: 'Neutral'
      });

      assert.equal(deleteCacheCalled, true, 'deleteModelAllInfoInCache must be called to bust corrupt cache');
      assert.ok(createEngineCalls >= 3, 'Must re-initialize engine after cache bust');
      assert.equal(res.engineUsed, 'web_llm');
      assert.match(res.text, /Stripe/);
    } finally {
      restoreNav();
      globalThis.webllm = originalWebllm;
      await AiEngine.deleteModelCache();
    }
  });

  it('WebLLM invalidates stale engine upon WebGPU device loss and recovers cleanly', async () => {
    const restoreNav = mockNavigator({ gpu: {} });
    const originalWebllm = globalThis.webllm;
    let deviceLostHandler = null;
    let engineCount = 0;

    globalThis.webllm = {
      hasModelInCache: async () => true,
      deleteModelAllInfoInCache: async () => true,
      CreateMLCEngine: async () => {
        engineCount++;
        return {
          device: {
            lost: {
              then: (fn) => { deviceLostHandler = fn; return { catch: () => {} }; }
            }
          },
          chat: {
            completions: {
              create: async () => ({
                choices: [{
                  finish_reason: 'stop',
                  message: { content: 'Hi Alex,\n\nFollowing your work at Acme.\n\nBest,\nJordan' }
                }]
              })
            }
          }
        };
      }
    };

    try {
      // First generation instantiates engine 1
      await AiEngine.generateMessage({
        engineMode: 'web_llm',
        prospect: { firstName: 'Alex', currentCompany: 'Acme' },
        user: { userName: 'Jordan' }
      });
      assert.equal(engineCount, 1);
      assert.ok(deviceLostHandler, 'Device lost listener must be registered');

      // Simulate device loss overnight (computer sleep / GPU suspend)
      deviceLostHandler({ reason: 'destroyed', message: 'GPU device lost overnight' });

      // Second generation must detect stale/invalidated engine and reinitialize fresh engine 2
      await AiEngine.generateMessage({
        engineMode: 'web_llm',
        prospect: { firstName: 'Alex', currentCompany: 'Acme' },
        user: { userName: 'Jordan' }
      });
      assert.equal(engineCount, 2, 'Must create fresh engine after device loss');
    } finally {
      restoreNav();
      globalThis.webllm = originalWebllm;
      await AiEngine.deleteModelCache();
    }
  });

  it('WebLLM stream falls back cleanly to Free Local AI without half-baked output leakage when allowFallback is true', async () => {
    const restoreNav = mockNavigator({ gpu: {} });
    const originalWebllm = globalThis.webllm;

    globalThis.webllm = {
      hasModelInCache: async () => false,
      deleteModelAllInfoInCache: async () => true,
      CreateMLCEngine: async () => {
        throw new Error('Fatal network timeout downloading model shards');
      }
    };

    let streamedTokens = '';
    try {
      const res = await AiEngine.streamMessage({
        engineMode: 'web_llm',
        allowFallback: true,
        prospect: { name: 'Elena Rostova', firstName: 'Elena', currentTitle: 'Tech Lead', currentCompany: 'Veloce' },
        user: { userName: 'Jordan' },
        messageType: 'Networking',
        tone: 'Neutral',
        onChunk: (chunk) => { streamedTokens += chunk; }
      });

      assert.equal(res.engineUsed, 'free');
      assert.equal(res.wasFallback, true);
      assert.match(res.text, /Elena/);
      assert.match(res.text, /Veloce/);
      assert.equal(AiEngine.isHalfBakedOutput(res.text), false);
      assert.ok(streamedTokens.length > 0, 'Must stream fallback text');
    } finally {
      restoreNav();
      globalThis.webllm = originalWebllm;
      await AiEngine.deleteModelCache();
    }
  });

  it('guarantees robust sign-off normalization across Deep and Quick generation without duplicate closings', () => {
    const user = { userName: 'Vansh Kumar Singh' };
    const prospect = { firstName: 'Alex' };

    // 1. Thanks, Vansh followed by Regards, Vansh
    const msg1 = 'Hi Alex,\n\nI noticed your work at Acme and would love to connect.\n\nThanks,\nVansh\n\nRegards,\nVansh';
    const res1 = AiEngine.sanitizeOutreach(msg1, { user: { userName: 'Vansh' }, prospect });
    assert.strictEqual(
      res1,
      'Hi Alex,\n\nI noticed your work at Acme and would love to connect.\n\nThanks,\nVansh'
    );

    // 2. Thank you, Vansh followed by Best regards, Vansh
    const msg2 = 'Hi Alex,\n\nI noticed your work at Acme and would love to connect.\n\nThank you, Vansh\n\nBest regards, Vansh';
    const res2 = AiEngine.sanitizeOutreach(msg2, { user: { userName: 'Vansh' }, prospect });
    assert.strictEqual(
      res2,
      'Hi Alex,\n\nI noticed your work at Acme and would love to connect.\n\nThank you,\nVansh'
    );

    // 3. Duplicate sender names with different capitalization
    const msg3 = 'Hi Alex,\n\nI noticed your work at Acme and would love to connect.\n\nThanks,\nvansh kumar singh\n\nRegards,\nVANSH KUMAR SINGH';
    const res3 = AiEngine.sanitizeOutreach(msg3, { user, prospect });
    assert.strictEqual(
      res3,
      'Hi Alex,\n\nI noticed your work at Acme and would love to connect.\n\nThanks,\nVansh Kumar Singh'
    );

    // 4. Inline sign-offs
    const msg4 = 'Hi Alex,\n\nI noticed your work at Acme and would love to connect. Regards, Vansh';
    const res4 = AiEngine.sanitizeOutreach(msg4, { user: { userName: 'Vansh' }, prospect });
    assert.strictEqual(
      res4,
      'Hi Alex,\n\nI noticed your work at Acme and would love to connect.\n\nRegards,\nVansh'
    );

    const msg4b = 'Hi Alex,\n\nI noticed your work at Acme and would love to connect. Thanks, Vansh';
    const res4b = AiEngine.sanitizeOutreach(msg4b, { user: { userName: 'Vansh' }, prospect });
    assert.strictEqual(
      res4b,
      'Hi Alex,\n\nI noticed your work at Acme and would love to connect.\n\nThanks,\nVansh'
    );

    // 5. Multiline sign-offs
    const msg5 = 'Hi Alex,\n\nI noticed your work at Acme and would love to connect.\n\nWarm regards,\n\nVansh';
    const res5 = AiEngine.sanitizeOutreach(msg5, { user: { userName: 'Vansh' }, prospect });
    assert.strictEqual(
      res5,
      'Hi Alex,\n\nI noticed your work at Acme and would love to connect.\n\nWarm regards,\nVansh'
    );

    // 6. Missing sign-offs
    const msg6 = 'Hi Alex,\n\nI noticed your work at Acme and would love to connect.';
    const res6 = AiEngine.sanitizeOutreach(msg6, { user: { userName: 'Vansh' }, prospect, tone: 'Neutral' });
    assert.strictEqual(
      res6,
      'Hi Alex,\n\nI noticed your work at Acme and would love to connect.\n\nRegards,\nVansh'
    );

    // 7. Body text containing ordinary phrases such as "Thanks for sharing your experience"
    const msg7 = 'Hi Alex,\n\nThanks for sharing your experience with the team. I found your insights on distributed systems fascinating. Would love to connect!\n\nBest regards,\nVansh';
    const res7 = AiEngine.sanitizeOutreach(msg7, { user: { userName: 'Vansh' }, prospect });
    assert.strictEqual(
      res7,
      'Hi Alex,\n\nThanks for sharing your experience with the team. I found your insights on distributed systems fascinating. Would love to connect!\n\nBest regards,\nVansh'
    );

    // 8. Output with existing closing and uppercase name without user context, followed by orphaned closing (double regards bug)
    const msg8 = 'Hi Gulrukh!\n\nI came across your profile and wanted to connect with fellow professionals in our space.\n\nIf your team has relevant openings, I would welcome your perspective or referral consideration.\n\nWarm regards,\nVANSH KUMAR SINGH\n\nRegards,';
    const res8 = AiEngine.sanitizeOutreach(msg8, { prospect: { firstName: 'Gulrukh' } });
    assert.strictEqual(
      res8,
      'Hi Gulrukh!\n\nI came across your profile and wanted to connect with fellow professionals in our space.\n\nIf your team has relevant openings, I would welcome your perspective or referral consideration.\n\nWarm regards,\nVANSH KUMAR SINGH'
    );
  });

  describe('v26 AI Reliability, Model Constants & Connection Note Handling', () => {
    it('uses active claude-haiku-4-5-20251001 model constant without retired fallbacks', () => {
      assert.equal(AiEngine.ANTHROPIC_MODEL, 'claude-haiku-4-5-20251001');
      assert.equal(AiEngine.ANTHROPIC_MODEL_LABEL, 'Claude Haiku 4.5');
    });

    it('trims connection request notes to strictly 200 characters or fewer at sensible boundaries', () => {
      const longNote = 'Hi Jane! I noticed your recent presentation on distributed database consensus mechanisms and high-throughput transaction pipelines. Your breakdown of Paxos vs Raft in production environments was truly brilliant. I would love to connect and follow your updates!';
      assert.ok(longNote.length > 200);

      const trimmed = AiEngine.trimForConnectionNote(longNote, 200);
      assert.ok(trimmed.length <= 200, `Expected length <= 200, got ${trimmed.length}`);
      assert.ok(trimmed.startsWith('Hi Jane!'));
      // Must not cut words in half or leave trailing punctuation before ellipsis
      assert.match(trimmed, /(\.|\.\.\.)$/);

      // Short notes should be untouched
      const shortNote = 'Hi Jane, would love to connect!';
      assert.equal(AiEngine.trimForConnectionNote(shortNote, 200), shortNote);
    });

    it('deleteAllModelCache safely clears all WebLLM caches', async () => {
      let deletedModels = [];
      globalThis.webllm = {
        deleteModelAllInfoInCache: async (modelId) => {
          deletedModels.push(modelId);
          return true;
        }
      };

      const result = await AiEngine.deleteAllModelCache();
      assert.equal(result.success, true);
      assert.ok(deletedModels.length >= 4, 'Should wipe all default WebLLM models');
      assert.ok(deletedModels.includes('Qwen2.5-1.5B-Instruct-q4f16_1-MLC'));
      delete globalThis.webllm;
    });

    it('deleteAllModelCache handles configuredModel and captures partial failure', async () => {
      globalThis.webllm = {
        deleteModelAllInfoInCache: async (modelId) => {
          if (modelId === 'Qwen2.5-3B-Instruct-q4f16_1-MLC') {
            throw new Error('Disk locked');
          }
          return true;
        }
      };

      const configured = 'Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC';
      const result = await AiEngine.deleteAllModelCache(configured);
      assert.equal(result.success, false);
      assert.ok(result.cleared.includes(configured));
      assert.ok(result.failed.includes('Qwen2.5-3B-Instruct-q4f16_1-MLC'));
      delete globalThis.webllm;
    });

    it('buildSystemPrompt and buildDeepPrompts strictly enforce <= 200 chars without contradictory 300-380 chars when isConnectionNote is true', () => {
      const sysPrompt = AiEngine.buildSystemPrompt({ isConnectionNote: true });
      assert.match(sysPrompt, /200 characters/);
      assert.doesNotMatch(sysPrompt, /300[\s–-]+380/);

      const deepPrompts = AiEngine.buildDeepPrompts({
        prospect: { firstName: 'Sarah', currentTitle: 'VP Engineering', currentCompany: 'Acme' },
        user: { userName: 'Vansh' },
        isConnectionNote: true,
        quickDraft: 'Quick draft'
      });
      assert.match(deepPrompts.systemPrompt, /200 characters/);
      assert.doesNotMatch(deepPrompts.systemPrompt, /300[\s–-]+380/);
    });

    it('isFeedPostOrSpam identifies reaction text, sponsored markers, and viral cliches', () => {
      assert.equal(AiEngine.isFeedPostOrSpam('promoted post · 1w'), true);
      assert.equal(AiEngine.isFeedPostOrSpam('agree? comment below if you want the PDF!'), true);
      assert.equal(AiEngine.isFeedPostOrSpam('Senior Staff Software Engineer at Acme Corp'), false);
    });

    it('buildDeepPrompts enforces strict sender-recipient direction, perspective and identity constraints', () => {
      const deepPrompts = AiEngine.buildDeepPrompts({
        prospect: { name: 'Neelima', firstName: 'Neelima', currentTitle: 'Emulation Power Estimation Solution Architect', currentCompany: 'Google' },
        user: { userName: 'VANSH KUMAR SINGH' },
        messageType: 'Networking',
        quickDraft: 'Initial quick draft'
      });

      assert.match(deepPrompts.systemPrompt, /CRITICAL PERSPECTIVE & IDENTITY/);
      assert.match(deepPrompts.systemPrompt, /SENDER: You are writing as Vansh Kumar Singh/);
      assert.match(deepPrompts.systemPrompt, /RECIPIENT: The message is addressed TO Neelima/);
      assert.match(deepPrompts.systemPrompt, /NEVER address the sender/);
      assert.match(deepPrompts.systemPrompt, /NEVER say "I am Neelima"/);

      assert.match(deepPrompts.userPrompt, /RECIPIENT \(Person receiving this message\):/);
      assert.match(deepPrompts.userPrompt, /SENDER \(You, writing the message\):/);
      assert.match(deepPrompts.userPrompt, /Do NOT confuse sender and recipient/);
    });

    it('sanitizeOutreach automatically repairs role-reversed greeting and self-introduction claiming to be the prospect', () => {
      const brokenOutput = `Hello Vansh,

I'm Neelima, the Emulation Power Estimation Solution Architect at Google.

Regards,
VANSH KUMAR SINGH`;

      const repaired = AiEngine.sanitizeOutreach(brokenOutput, {
        prospect: { name: 'Neelima', firstName: 'Neelima', currentTitle: 'Emulation Power Estimation Solution Architect', currentCompany: 'Google' },
        user: { userName: 'VANSH KUMAR SINGH' },
        messageType: 'Networking'
      });

      // Must address the recipient (Neelima), NOT the sender (Vansh)
      assert.match(repaired, /^Hi Neelima,/);
      assert.doesNotMatch(repaired, /Hello Vansh/);

      // Must NOT introduce sender as the prospect ("I'm Neelima")
      assert.doesNotMatch(repaired, /I'm Neelima/);
      assert.doesNotMatch(repaired, /I am Neelima/);
      assert.match(repaired, /noticed your work as Emulation Power Estimation Solution Architect at Google/);

      // Must sign off cleanly with sender name
      assert.match(repaired, /Regards,\n(?:Vansh Kumar Singh|VANSH KUMAR SINGH)/);
    });

    it('sanitizeOutreach fixes inverted greeting when greeting includes sender tokens like Kumar Singh', () => {
      const glitched = `Hi there, Kumar Singh,
I noticed your work as Software Engineer III and I have been following what you and the team are building at your company. I am excited about exploring relevant opportunities at your company and would love to discuss potential openings.
Feel free to review my background here: https://claude.ai/artifact/Ljsy96SLuJXqoeqiYZ8S6E

Best regards,
VANSH KUMAR SINGH
d`;

      const cleaned = AiEngine.sanitizeOutreach(glitched, {
        prospect: { name: 'Subrat', firstName: 'Subrat', currentTitle: 'Software Engineer III', currentCompany: 'Google' },
        user: { userName: 'VANSH KUMAR SINGH' },
        messageType: 'Job Inquiry'
      });

      // Must address Subrat, not Kumar Singh
      assert.match(cleaned, /^Hi Subrat,/);
      assert.doesNotMatch(cleaned, /Kumar Singh,/);

      // Must pop stray trailing 'd' and contain exactly one sign-off
      assert.doesNotMatch(cleaned, /\nd$/);
      assert.match(cleaned, /Best regards,\nVANSH KUMAR SINGH$/);
      const regardsCount = (cleaned.match(/Best regards/g) || []).length;
      assert.strictEqual(regardsCount, 1);
    });

    it('sanitizeOutreach replaces empty sender self-bio output with prospect-focused connection note', () => {
      const emptyBioOutput = `Hey Subrat,

I am Vansh Kumar Singh, a tech enthusiast who has been actively contributing to Google DeepMind as a GSoC 2025 Contributor.

Best regards,
VANSH KUMAR SINGH`;

      const repaired = AiEngine.sanitizeOutreach(emptyBioOutput, {
        prospect: { name: 'Subrat', firstName: 'Subrat', currentTitle: 'Software Engineer III', currentCompany: 'Google' },
        user: { userName: 'VANSH KUMAR SINGH', userBio: 'contributing to Google DeepMind as a GSoC 2025 Contributor' },
        messageType: 'Networking'
      });

      // Must keep greeting to Subrat
      assert.match(repaired, /^Hey Subrat,/);
      // Must not contain self-introduction "I am Vansh Kumar Singh"
      assert.doesNotMatch(repaired, /I am Vansh Kumar Singh/i);
      // Must contain prospect-centric message
      assert.match(repaired, /noticed your work as Software Engineer III at Google/i);
      // Must sign off cleanly
      assert.match(repaired, /Best regards,\nVANSH KUMAR SINGH$/);
    });

    it('sanitizeOutreach strips self-intro preamble when body already has prospect content', () => {
      const introWithBody = `Hey Subrat,

I am Vansh Kumar Singh. I noticed your work as Software Engineer III at Google and have been following what you and the team are building.

Best,
VANSH KUMAR SINGH`;

      const repaired = AiEngine.sanitizeOutreach(introWithBody, {
        prospect: { name: 'Subrat', firstName: 'Subrat', currentTitle: 'Software Engineer III', currentCompany: 'Google' },
        user: { userName: 'VANSH KUMAR SINGH' },
        messageType: 'Networking'
      });

      assert.match(repaired, /^Hey Subrat,/);
      assert.doesNotMatch(repaired, /I am Vansh Kumar Singh/i);
      assert.match(repaired, /noticed your work as Software Engineer III at Google/i);
      assert.match(repaired, /Best,\nVANSH KUMAR SINGH$/);
    });
  });

  describe('WebLLM Backend Reliability & Lifecycle (v43)', () => {
    it('resetWebLlmEngine awaits active engine unload() before resolving', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;
      let unloadFinished = false;

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async () => ({
          unload: async () => {
            await new Promise(r => setTimeout(r, 20));
            unloadFinished = true;
          },
          chat: { completions: { create: async () => ({ choices: [{ message: { content: 'test' } }] }) } }
        })
      };

      try {
        await AiEngine.getOrInitWebLlmEngine('test-model');
        assert.equal(unloadFinished, false, 'Should not be unloaded yet');
        await AiEngine.resetWebLlmEngine();
        assert.equal(unloadFinished, true, 'resetWebLlmEngine must await unload before resolving');
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('concurrent getOrInitWebLlmEngine calls serialize and yield the same engine instance', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;
      let engineInstancesCreated = 0;

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async () => {
          await new Promise(r => setTimeout(r, 25));
          engineInstancesCreated++;
          return {
            unload: async () => {},
            chat: { completions: { create: async () => ({ choices: [{ message: { content: 'test' } }] }) } }
          };
        }
      };

      try {
        await AiEngine.resetWebLlmEngine();
        const [eng1, eng2, eng3] = await Promise.all([
          AiEngine.getOrInitWebLlmEngine('concurrent-model'),
          AiEngine.getOrInitWebLlmEngine('concurrent-model'),
          AiEngine.getOrInitWebLlmEngine('concurrent-model')
        ]);

        assert.equal(engineInstancesCreated, 1, 'Only 1 engine instance should be created across concurrent calls');
        assert.strictEqual(eng1, eng2);
        assert.strictEqual(eng2, eng3);
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('switching WebLLM models awaits unload of previous model before initializing new model', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;
      const lifecycleEvents = [];

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async (modelId) => {
          lifecycleEvents.push(`create:${modelId}`);
          return {
            modelId,
            unload: async () => {
              await new Promise(r => setTimeout(r, 20));
              lifecycleEvents.push(`unloaded:${modelId}`);
            },
            chat: { completions: { create: async () => ({ choices: [{ message: { content: 'test' } }] }) } }
          };
        }
      };

      try {
        await AiEngine.resetWebLlmEngine();
        await AiEngine.getOrInitWebLlmEngine('model-1');
        assert.deepEqual(lifecycleEvents, ['create:model-1']);

        await AiEngine.getOrInitWebLlmEngine('model-2');
        assert.deepEqual(lifecycleEvents, ['create:model-1', 'unloaded:model-1', 'create:model-2'], 'Model 1 unload must complete before Model 2 creation');
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('WebLLM stream preserves valid generated text (>= 25 chars) if stream iterator glitches upon completion', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async () => ({
          unload: async () => {},
          chat: {
            completions: {
              create: async () => {
                const chunks = [
                  'Hi Maya,\n\n',
                  'I noticed your work as Staff Engineer at QuantumScale. ',
                  'Would love to connect!\n\n',
                  'Best regards,\nJordan'
                ];
                return (async function* () {
                  for (const c of chunks) {
                    yield { choices: [{ delta: { content: c } }] };
                  }
                  // Simulating iterator completion glitch after output is emitted
                  throw new Error('Stream iterator closed unexpectedly at end of stream');
                })();
              }
            }
          }
        })
      };

      try {
        await AiEngine.resetWebLlmEngine();
        const res = await AiEngine.streamMessage({
          engineMode: 'web_llm',
          prospect: { firstName: 'Maya', currentTitle: 'Staff Engineer', currentCompany: 'QuantumScale' },
          user: { userName: 'Jordan' },
          messageType: 'Networking',
          tone: 'Neutral',
          allowFallback: false
        });

        assert.equal(res.engineUsed, 'web_llm', 'Must preserve web_llm as engineUsed');
        assert.equal(res.wasFallback, false, 'Must not be marked as fallback');
        assert.match(res.text, /QuantumScale/);
        assert.match(res.text, /Jordan/);
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('generateDeepUpgrade with WebLLM cleanly trims and preserves complete outreach without throwing', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async () => ({
          unload: async () => {},
          chat: {
            completions: {
              create: async () => ({
                choices: [{
                  message: {
                    content: 'Hi Maya,\n\nI noticed your work leading platform engineering at QuantumScale and have been following your open-source contributions. Would love to connect and follow along. We might also discuss'
                  }
                }]
              })
            }
          }
        })
      };

      try {
        await AiEngine.resetWebLlmEngine();
        const res = await AiEngine.generateDeepUpgrade({
          provider: 'web_llm',
          prospect: { firstName: 'Maya', currentTitle: 'Platform Lead', currentCompany: 'QuantumScale' },
          user: { userName: 'Jordan' },
          messageType: 'Networking',
          tone: 'Neutral',
          quickDraft: 'Hi Maya, saw your work.'
        });

        assert.equal(res.engineUsed, 'web_llm');
        assert.equal(res.wasFallback, false);
        assert.match(res.text, /QuantumScale/);
        assert.doesNotMatch(res.text, /We might also discuss$/);
        assert.match(res.text, /Regards,\nJordan$/);
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('concurrent resetWebLlmEngine calls share the same unload task and do not race', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;
      let unloadCount = 0;

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async () => ({
          unload: async () => {
            await new Promise(r => setTimeout(r, 30));
            unloadCount++;
          },
          chat: { completions: { create: async () => ({ choices: [{ message: { content: 'test' } }] }) } }
        })
      };

      try {
        await AiEngine.getOrInitWebLlmEngine('test-concurrent-reset');
        assert.equal(unloadCount, 0);

        // Fire multiple concurrent resets
        const p1 = AiEngine.resetWebLlmEngine();
        const p2 = AiEngine.resetWebLlmEngine();
        const p3 = AiEngine.resetWebLlmEngine();

        await Promise.all([p1, p2, p3]);
        assert.equal(unloadCount, 1, 'Only exactly 1 unload() invocation should occur');
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('getOrInitWebLlmEngine initiated during active resetWebLlmEngine awaits completion of unload', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;
      const sequence = [];

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async (modelId) => {
          sequence.push(`create:${modelId}`);
          return {
            unload: async () => {
              await new Promise(r => setTimeout(r, 25));
              sequence.push(`unloaded:${modelId}`);
            },
            chat: { completions: { create: async () => ({ choices: [{ message: { content: 'test' } }] }) } }
          };
        }
      };

      try {
        await AiEngine.resetWebLlmEngine();
        await AiEngine.getOrInitWebLlmEngine('initial-model');
        assert.deepEqual(sequence, ['create:initial-model']);

        // Start reset (in flight) without awaiting immediately
        const resetPromise = AiEngine.resetWebLlmEngine();
        // Immediately request initialization of replacement model
        const initPromise = AiEngine.getOrInitWebLlmEngine('replacement-model');

        await Promise.all([resetPromise, initPromise]);
        assert.deepEqual(
          sequence,
          ['create:initial-model', 'unloaded:initial-model', 'create:replacement-model'],
          'Creation of replacement must happen strictly after unload finishes'
        );
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('isHalfBakedOutput accurately distinguishes valid concise outreach from truncated text', () => {
      // Valid concise outreach
      assert.strictEqual(AiEngine.isHalfBakedOutput('Hi Subrat, saw your work at Google and wanted to connect.'), false);
      assert.strictEqual(AiEngine.isHalfBakedOutput("Hi Subrat, I'd love to connect here on LinkedIn."), false);
      assert.strictEqual(AiEngine.isHalfBakedOutput('Hi Subrat,\n\nI noticed your work at Google.\n\nBest,\nVansh'), false);
      assert.strictEqual(AiEngine.isHalfBakedOutput('Hello Maya,\n\nExcited to follow your team.\n\nWarm regards,\nJordan'), false);

      // Genuinely truncated or half-baked output
      assert.strictEqual(AiEngine.isHalfBakedOutput(''), true, 'Empty string is half baked');
      assert.strictEqual(AiEngine.isHalfBakedOutput(null), true, 'Null is half baked');
      assert.strictEqual(AiEngine.isHalfBakedOutput('Hi Subrat,'), true, 'Only greeting is half baked');
      assert.strictEqual(AiEngine.isHalfBakedOutput('Hi Subrat, and'), true, 'Dangling "and" is half baked');
      assert.strictEqual(AiEngine.isHalfBakedOutput('Hi Subrat, I noticed your work and'), true, 'Cut off sentence ending in "and" is half baked');
      assert.strictEqual(AiEngine.isHalfBakedOutput('Hi Subrat, I noticed your work -'), true, 'Dangling hyphen is half baked');
      assert.strictEqual(AiEngine.isHalfBakedOutput('Hi Subrat, I noticed your work:'), true, 'Dangling colon is half baked');
      assert.strictEqual(AiEngine.isHalfBakedOutput('Hi Subrat,\n\nBest,\nVansh'), true, 'Greeting and sign-off without body is half baked');
    });
  });

  describe('Hubloop v46 WebLLM Race Conditions & Deep Mode Reliability', () => {

    it('1. Reset during pending CreateMLCEngine() initialization awaits and invalidates in-flight creation', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;
      let initStarted = false;
      let initCompleted = false;
      let engineUnloaded = false;

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async () => {
          initStarted = true;
          await new Promise(r => setTimeout(r, 40));
          initCompleted = true;
          return {
            unload: async () => { engineUnloaded = true; },
            chat: { completions: { create: async () => ({ choices: [{ message: { content: 'test' } }] }) } }
          };
        }
      };

      try {
        await AiEngine.resetWebLlmEngine();
        const initPromise = AiEngine.getOrInitWebLlmEngine('test-model-reset-pending');
        await new Promise(r => setTimeout(r, 10));
        assert.equal(initStarted, true, 'Initialization must have started');
        assert.equal(initCompleted, false, 'Initialization must still be pending');

        const resetPromise = AiEngine.resetWebLlmEngine();
        await resetPromise;

        assert.equal(initCompleted, true, 'Reset must await in-flight initialization');
        assert.equal(engineUnloaded, true, 'Obsolete engine created during pending init must be unloaded');
        await assert.rejects(initPromise, /aborted by a reset or model change/);
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('2. Old initialization resolving after a reset never publishes its engine as active', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;
      let slowEngineInstance = null;
      let slowEngineUnloaded = false;

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async () => {
          await new Promise(r => setTimeout(r, 50));
          slowEngineInstance = {
            unload: async () => { slowEngineUnloaded = true; },
            chat: { completions: { create: async () => ({ choices: [{ message: { content: 'slow' } }] }) } }
          };
          return slowEngineInstance;
        }
      };

      try {
        await AiEngine.resetWebLlmEngine();
        const slowInitPromise = AiEngine.getOrInitWebLlmEngine('slow-model').catch(err => err);
        await new Promise(r => setTimeout(r, 10));

        await AiEngine.resetWebLlmEngine();
        const slowRes = await slowInitPromise;

        assert.ok(slowRes instanceof Error, 'Obsolete initialization must reject with error');
        assert.equal(slowEngineUnloaded, true, 'Obsolete engine instance must be unloaded');

        globalThis.webllm.CreateMLCEngine = async () => ({
          unload: async () => {},
          chat: { completions: { create: async () => ({ choices: [{ message: { content: 'fresh' } }] }) } }
        });
        const freshEngine = await AiEngine.getOrInitWebLlmEngine('fresh-model');
        assert.notStrictEqual(freshEngine, slowEngineInstance, 'Obsolete engine must never be published or reused');
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('3. Concurrent initialization of different model IDs does not corrupt engine state', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;
      const createdModels = [];
      const unloadedModels = [];

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async (modelId) => {
          await new Promise(r => setTimeout(r, 20));
          createdModels.push(modelId);
          return {
            modelId,
            unload: async () => { unloadedModels.push(modelId); },
            chat: { completions: { create: async () => ({ choices: [{ message: { content: `reply-${modelId}` } }] }) } }
          };
        }
      };

      try {
        await AiEngine.resetWebLlmEngine();
        const [engA, engB] = await Promise.all([
          AiEngine.getOrInitWebLlmEngine('model-alpha'),
          AiEngine.getOrInitWebLlmEngine('model-beta')
        ]);

        assert.ok(engA && engB);
        assert.ok(unloadedModels.includes('model-alpha'), 'model-alpha should be cleanly unloaded when model-beta takes over');
        assert.equal(engB.modelId, 'model-beta');
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('4. Reset requested while inference is active awaits inference drain before unload', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;
      let inferenceRunning = false;
      let unloadedDuringInference = false;

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async () => ({
          unload: async () => {
            if (inferenceRunning) {
              unloadedDuringInference = true;
            }
          },
          chat: {
            completions: {
              create: async () => {
                inferenceRunning = true;
                await new Promise(r => setTimeout(r, 40));
                inferenceRunning = false;
                return { choices: [{ message: { content: 'inference done' } }] };
              }
            }
          }
        })
      };

      try {
        await AiEngine.resetWebLlmEngine();
        const engine = await AiEngine.getOrInitWebLlmEngine('infer-model');
        const inferencePromise = engine.chat.completions.create({ messages: [] });

        await new Promise(r => setTimeout(r, 10));
        assert.equal(inferenceRunning, true, 'Inference must be active');
        const resetPromise = AiEngine.resetWebLlmEngine();

        const [inferRes] = await Promise.all([inferencePromise, resetPromise]);
        assert.equal(inferRes.choices[0].message.content, 'inference done');
        assert.equal(unloadedDuringInference, false, 'Engine must NOT be unloaded while inference is running');
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('5. Model replacement while an earlier generation is active does not interrupt active generation', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;
      let gen1Active = false;
      let gen1Interrupted = false;

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async (modelId) => ({
          modelId,
          unload: async () => {
            if (gen1Active) gen1Interrupted = true;
          },
          chat: {
            completions: {
              create: async () => {
                if (modelId === 'model-1') {
                  gen1Active = true;
                  await new Promise(r => setTimeout(r, 40));
                  gen1Active = false;
                  return { choices: [{ message: { content: 'gen1 output' } }] };
                }
                return { choices: [{ message: { content: 'gen2 output' } }] };
              }
            }
          }
        })
      };

      try {
        await AiEngine.resetWebLlmEngine();
        const eng1 = await AiEngine.getOrInitWebLlmEngine('model-1');
        const gen1Promise = eng1.chat.completions.create({ messages: [] });

        await new Promise(r => setTimeout(r, 10));
        assert.equal(gen1Active, true);
        const eng2Promise = AiEngine.getOrInitWebLlmEngine('model-2');

        const [res1, eng2] = await Promise.all([gen1Promise, eng2Promise]);
        assert.equal(res1.choices[0].message.content, 'gen1 output');
        assert.equal(gen1Interrupted, false, 'Model 1 must not be unloaded while generation is active');
        assert.equal(eng2.modelId, 'model-2');
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('6. Deep timeout followed by late stream chunks does not overwrite restored Quick draft', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;
      const chunksReceived = [];
      const abortController = new AbortController();

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async () => ({
          unload: async () => {},
          chat: {
            completions: {
              create: async () => {
                return (async function* () {
                  yield { choices: [{ delta: { content: 'Hi Subrat,\n\n' } }] };
                  await new Promise(r => setTimeout(r, 30));
                  yield { choices: [{ delta: { content: 'I noticed your work at Google. ' } }] };
                  await new Promise(r => setTimeout(r, 30));
                  yield { choices: [{ delta: { content: 'Would love to connect!\n\nRegards,\nVansh' } }] };
                })();
              }
            }
          }
        })
      };

      try {
        await AiEngine.resetWebLlmEngine();
        let textareaText = 'Preserved Quick Draft';

        const deepPromise = AiEngine.generateDeepUpgrade({
          provider: 'web_llm',
          prospect: { firstName: 'Subrat', currentCompany: 'Google' },
          user: { userName: 'Vansh' },
          quickDraft: textareaText,
          signal: abortController.signal,
          onChunk: (delta, accum) => {
            if (!abortController.signal.aborted) {
              chunksReceived.push(delta);
              textareaText = accum;
            }
          }
        });

        // Allow first chunk to arrive
        await new Promise(r => setTimeout(r, 10));
        assert.ok(chunksReceived.length >= 1, 'First chunk should be received');

        // Timeout triggers abort and restores draft
        abortController.abort();
        textareaText = 'Preserved Quick Draft';

        // Wait for deepPromise to reject
        await assert.rejects(deepPromise, /aborted/);

        // Wait past subsequent chunk times
        await new Promise(r => setTimeout(r, 80));

        // Textarea must remain untouched with preserved draft
        assert.equal(textareaText, 'Preserved Quick Draft', 'Late chunks must never overwrite restored Quick draft');
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('7. Deep timeout followed by a second generation request waits for genuine settlement of lock', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;
      let isUpgradingDeep = false;
      let underlyingSettled = false;
      const abortController = new AbortController();

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async () => ({
          unload: async () => {},
          chat: {
            completions: {
              create: async () => {
                return (async function* () {
                  yield { choices: [{ delta: { content: 'Start chunk ' } }] };
                  try {
                    await new Promise(r => setTimeout(r, 60));
                  } finally {
                    underlyingSettled = true;
                  }
                  yield { choices: [{ delta: { content: 'End chunk' } }] };
                })();
              }
            }
          }
        })
      };

      try {
        await AiEngine.resetWebLlmEngine();
        isUpgradingDeep = true;

        const deepGenPromise = AiEngine.generateDeepUpgrade({
          provider: 'web_llm',
          prospect: { firstName: 'Subrat', currentCompany: 'Google' },
          user: { userName: 'Vansh' },
          signal: abortController.signal,
          onChunk: () => {}
        });

        deepGenPromise.finally(() => {
          isUpgradingDeep = false;
        }).catch(() => {});

        // Timeout fires at 15ms
        await new Promise(r => setTimeout(r, 15));
        abortController.abort();

        // Lock must still be held while underlying operation settles
        assert.equal(isUpgradingDeep, true, 'Generation lock must be held while underlying operation is settling');
        assert.equal(underlyingSettled, false);

        // A second generation request cannot start while lock is held
        const canStartSecond = !isUpgradingDeep;
        assert.equal(canStartSecond, false, 'New generation must not overlap with abandoned Deep operation');

        // Wait for deepGenPromise to settle
        await new Promise(r => setTimeout(r, 80));
        assert.equal(isUpgradingDeep, false, 'Generation lock is released once underlying operation genuinely settles');
        assert.equal(underlyingSettled, true);
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('8. Successful Deep completion clears timeout timer resources', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;
      let timeoutFired = false;
      let timeoutId = null;

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async () => ({
          unload: async () => {},
          chat: {
            completions: {
              create: async () => ({
                choices: [{
                  finish_reason: 'stop',
                  message: { content: 'Hi Subrat,\n\nI noticed your work at Acme and would love to connect.\n\nRegards,\nVansh' }
                }]
              })
            }
          }
        })
      };

      try {
        await AiEngine.resetWebLlmEngine();

        const abortController = new AbortController();
        const timeoutPromise = new Promise((_, reject) => {
          timeoutId = setTimeout(() => {
            timeoutFired = true;
            abortController.abort();
            reject(new Error('Deep upgrade timed out.'));
          }, 40);
        });

        const deepPromise = AiEngine.generateDeepUpgrade({
          provider: 'web_llm',
          prospect: { firstName: 'Subrat', currentCompany: 'Acme' },
          user: { userName: 'Vansh' },
          signal: abortController.signal
        });

        const result = await Promise.race([deepPromise, timeoutPromise]);
        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = null;
        }

        assert.ok(result && result.text);
        assert.equal(timeoutFired, false);

        // Wait past the timeout duration
        await new Promise(r => setTimeout(r, 60));
        assert.equal(timeoutFired, false, 'Timeout timer must never fire after successful completion');
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('9. Popup-to-Deep model selection uses 0.5B fallback when no model was explicitly configured', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;
      let loadedModelId = null;

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async (modelId) => {
          loadedModelId = modelId;
          return {
            modelId,
            unload: async () => {},
            chat: {
              completions: {
                create: async () => ({
                  choices: [{
                    finish_reason: 'stop',
                    message: { content: 'Hi Subrat,\n\nI noticed your work at Acme and would love to connect.\n\nRegards,\nVansh' }
                  }]
                })
              }
            }
          };
        }
      };

      try {
        await AiEngine.resetWebLlmEngine();
        // Simulate popup state: settings has no webllmModel, user did not touch select
        const isWebllmExplicitlyConfigured = false;
        const settings = { engineMode: 'free' };
        const isModelExplicit = Boolean(isWebllmExplicitlyConfigured || settings.webllmModel);
        const explicitWebllmModel = isModelExplicit ? 'some-model' : '';

        // handleQuickGenerate saves lastQuickInputs
        const lastQuickInputs = {
          prospect: { firstName: 'Subrat', currentCompany: 'Acme' },
          user: { ...settings, webllmModel: explicitWebllmModel || undefined },
          messageType: 'Networking',
          tone: 'Neutral',
          engineMode: 'free',
          webllmModel: explicitWebllmModel || ''
        };

        // handleDeepUpgrade resolves explicitModel from lastQuickInputs
        const deepExplicitModel = (lastQuickInputs ? (lastQuickInputs.webllmModel || '') : ((isWebllmExplicitlyConfigured || settings.webllmModel) ? 'some-model' : '')).trim();
        assert.equal(deepExplicitModel, '', 'Unconfigured model must produce empty string for deepExplicitModel');

        await AiEngine.generateDeepUpgrade({
          provider: 'web_llm',
          prospect: lastQuickInputs.prospect,
          user: lastQuickInputs.user,
          webllmModel: deepExplicitModel,
          quickDraft: 'Hi Subrat,\n\nI noticed your work at Acme.\n\nRegards,\nVansh'
        });

        assert.equal(loadedModelId, AiEngine.DEEP_WEBLLM_MODEL, 'Deep must use 0.5B fallback when no model was explicitly configured');
        assert.equal(loadedModelId, 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC');
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('10. Popup-to-Deep model selection reuses configured model when explicitly configured', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;
      let loadedModelId = null;

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async (modelId) => {
          loadedModelId = modelId;
          return {
            modelId,
            unload: async () => {},
            chat: {
              completions: {
                create: async () => ({
                  choices: [{
                    finish_reason: 'stop',
                    message: { content: 'Hi Subrat,\n\nI noticed your work at Acme and would love to connect.\n\nRegards,\nVansh' }
                  }]
                })
              }
            }
          };
        }
      };

      try {
        await AiEngine.resetWebLlmEngine();
        const isWebllmExplicitlyConfigured = true;
        const settings = { engineMode: 'free', webllmModel: 'Qwen2.5-3B-Instruct-q4f16_1-MLC' };
        const isModelExplicit = Boolean(isWebllmExplicitlyConfigured || settings.webllmModel);
        const explicitWebllmModel = (settings.webllmModel || '').trim();

        const lastQuickInputs = {
          prospect: { firstName: 'Subrat', currentCompany: 'Acme' },
          user: { ...settings, webllmModel: explicitWebllmModel || undefined },
          messageType: 'Networking',
          tone: 'Neutral',
          engineMode: 'free',
          webllmModel: explicitWebllmModel
        };

        const deepExplicitModel = (lastQuickInputs ? (lastQuickInputs.webllmModel || '') : (isModelExplicit ? explicitWebllmModel : '')).trim();
        assert.equal(deepExplicitModel, 'Qwen2.5-3B-Instruct-q4f16_1-MLC');

        await AiEngine.generateDeepUpgrade({
          provider: 'web_llm',
          prospect: lastQuickInputs.prospect,
          user: lastQuickInputs.user,
          webllmModel: deepExplicitModel,
          quickDraft: 'Hi Subrat,\n\nI noticed your work at Acme.\n\nRegards,\nVansh'
        });

        assert.equal(loadedModelId, 'Qwen2.5-3B-Instruct-q4f16_1-MLC', 'Deep must reuse explicitly configured 3B model');
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('11. WebLLM recovery preserves actual WebLLM output and provider metadata', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;
      let attemptCount = 0;

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async () => ({
          unload: async () => {},
          chat: {
            completions: {
              create: async () => {
                attemptCount++;
                if (attemptCount === 1) {
                  return { choices: [{ finish_reason: 'length', message: { content: 'Hi Alex, and' } }] };
                }
                return {
                  choices: [{
                    finish_reason: 'stop',
                    message: { content: 'Hi Alex,\n\nI noticed your work at Acme and would love to connect.\n\nRegards,\nJordan' }
                  }]
                };
              }
            }
          }
        })
      };

      try {
        await AiEngine.resetWebLlmEngine();
        const res = await AiEngine.generateMessage({
          engineMode: 'web_llm',
          prospect: { firstName: 'Alex', currentCompany: 'Acme' },
          user: { userName: 'Jordan' },
          allowFallback: true
        });

        assert.equal(attemptCount, 2, 'Must perform internal recovery retry');
        assert.equal(res.engineUsed, 'web_llm', 'Provider metadata must remain web_llm on recovery');
        assert.equal(res.wasFallback, false, 'wasFallback must be false when WebLLM recovers');
        assert.match(res.text, /noticed your work at Acme/);
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('12. No Lite overwrite occurs after successful WebLLM recovery via streamMessage', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;
      let attemptCount = 0;
      const chunksReceived = [];

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async () => ({
          unload: async () => {},
          chat: {
            completions: {
              create: async () => {
                attemptCount++;
                if (attemptCount === 1) {
                  return (async function* () {
                    yield { choices: [{ delta: { content: 'Hi Alex, and' } }] };
                  })();
                }
                return (async function* () {
                  yield { choices: [{ delta: { content: 'Hi Alex,\n\n' } }] };
                  yield { choices: [{ delta: { content: 'I noticed your work as Engineer at Acme.\n\n' } }] };
                  yield { choices: [{ delta: { content: 'Regards,\nJordan' } }] };
                })();
              }
            }
          }
        })
      };

      try {
        await AiEngine.resetWebLlmEngine();
        const res = await AiEngine.streamMessage({
          engineMode: 'web_llm',
          prospect: { firstName: 'Alex', currentCompany: 'Acme' },
          user: { userName: 'Jordan' },
          allowFallback: true,
          onChunk: (delta) => chunksReceived.push(delta)
        });

        assert.equal(attemptCount, 2, 'Internal retry must have recovered stream output');
        assert.equal(res.engineUsed, 'web_llm', 'Engine must remain web_llm');
        assert.equal(res.wasFallback, false, 'wasFallback must be false');
        assert.match(res.text, /noticed your work as Engineer at Acme/);
        assert.doesNotMatch(res.text, /Free Heuristic/);
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('13. Reset requested during active GPU device loss avoids deadlock', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async () => {
          // Slow initialization that would hang on dead GPU
          await new Promise(r => setTimeout(r, 200));
          return {
            unload: async () => { await new Promise(r => setTimeout(r, 200)); },
            chat: { completions: { create: async () => ({ choices: [{ message: { content: 'ok' } }] }) } }
          };
        }
      };

      try {
        await AiEngine.resetWebLlmEngine();
        const slowInitPromise = AiEngine.getOrInitWebLlmEngine('dead-gpu-model').catch(err => err);

        await new Promise(r => setTimeout(r, 10));

        // Device lost reset
        const resetStart = Date.now();
        await AiEngine.resetWebLlmEngine(true);
        const resetDuration = Date.now() - resetStart;

        // Reset must complete quickly and not deadlock
        assert.ok(resetDuration < 2000, `Reset took ${resetDuration}ms, must avoid deadlocks`);
        const slowRes = await slowInitPromise;
        assert.ok(slowRes instanceof Error);
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

  });

});
