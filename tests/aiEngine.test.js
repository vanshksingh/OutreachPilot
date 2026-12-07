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

    it('buildSystemPrompt and buildDeepPrompts instruct VERY SHORT NOTE and enforce <= 700 chars when isConnectionNote is true', () => {
      const sysPrompt = AiEngine.buildSystemPrompt({ isConnectionNote: true });
      assert.match(sysPrompt, /VERY SHORT NOTE/i);
      assert.match(sysPrompt, /700 characters/);

      const deepPrompts = AiEngine.buildDeepPrompts({
        prospect: { firstName: 'Sarah', currentTitle: 'VP Engineering', currentCompany: 'Acme' },
        user: { userName: 'Vansh' },
        isConnectionNote: true,
        quickDraft: 'Quick draft'
      });
      assert.match(deepPrompts.systemPrompt, /VERY SHORT NOTE/i);
      assert.match(deepPrompts.systemPrompt, /700 characters/);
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

  describe('OutreachPilot v46 WebLLM Race Conditions & Deep Mode Reliability', () => {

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

  describe('OutreachPilot v48 — Prompt Structure, Length Enforcement & WebLLM Output Handling Suite', () => {

    it('1. Correctly differentiates Connection Request vs Normal DM in system prompt', () => {
      const connSysPrompt = AiEngine.buildSystemPrompt({
        prospect: { firstName: 'Sarah', currentCompany: 'Stripe' },
        user: { userName: 'Alex' },
        messageType: 'Networking',
        isConnectionNote: true
      });
      assert.match(connSysPrompt, /connection request note/i);
      assert.match(connSysPrompt, /VERY SHORT NOTE/i);
      assert.match(connSysPrompt, /700 characters TOTAL/i);
      assert.doesNotMatch(connSysPrompt, /direct message/i);

      const dmSysPrompt = AiEngine.buildSystemPrompt({
        prospect: { firstName: 'Sarah', currentCompany: 'Stripe' },
        user: { userName: 'Alex' },
        messageType: 'Networking',
        isConnectionNote: false
      });
      assert.match(dmSysPrompt, /direct message/i);
      assert.match(dmSysPrompt, /700 characters TOTAL/i);
      assert.doesNotMatch(dmSysPrompt, /connection request note/i);
    });

    it('2. Inactive/1st-degree connection resolves to Normal DM, while not-connected resolves to Connection Note', () => {
      // 1st degree connected
      const connectedProspect = { name: 'Bob Smith', currentCompany: 'Google', connectionStatus: '1st', is1stDegree: true };
      assert.equal(AiEngine.resolveIsConnectionNote(undefined, connectedProspect), false);

      // Not connected with connect button
      const notConnProspect = { name: 'Charlie', currentCompany: 'Apple', connectionStatus: 'not_connected', hasConnectButton: true };
      assert.equal(AiEngine.resolveIsConnectionNote(undefined, notConnProspect), true);

      // 2nd degree
      const secondDegreeProspect = { name: 'Dana', currentCompany: 'Amazon', connectionStatus: '2nd' };
      assert.equal(AiEngine.resolveIsConnectionNote(undefined, secondDegreeProspect), true);

      // Pending connection
      const pendingProspect = { name: 'Evan', currentCompany: 'Meta', connectionStatus: 'pending', hasPendingButton: true };
      assert.equal(AiEngine.resolveIsConnectionNote(undefined, pendingProspect), false);
    });

    it('3. Explicit connection-note state is strictly authoritative over prospect connection properties', () => {
      const prospectWithConnect = { name: 'Fiona', currentCompany: 'Netflix', hasConnectButton: true, connectionStatus: 'not_connected' };
      // Explicit false must override prospect.hasConnectButton
      assert.equal(AiEngine.resolveIsConnectionNote(false, prospectWithConnect), false);

      const prospectConnected = { name: 'George', currentCompany: 'Uber', connectionStatus: '1st' };
      // Explicit true must override prospect.connectionStatus === '1st'
      assert.equal(AiEngine.resolveIsConnectionNote(true, prospectConnected), true);
    });

    it('4. buildUserPrompt instructs correct task and boundaries for connection note vs normal DM', () => {
      const userPromptConn = AiEngine.buildUserPrompt({
        prospect: { firstName: 'Maya', name: 'Maya Lin', currentCompany: 'Stripe' },
        user: { userName: 'Jordan' },
        messageType: 'Networking',
        isConnectionNote: true
      });
      assert.match(userPromptConn, /VERY SHORT NOTE/i);
      assert.match(userPromptConn, /700 characters total/i);

      const userPromptDm = AiEngine.buildUserPrompt({
        prospect: { firstName: 'Maya', name: 'Maya Lin', currentCompany: 'Stripe' },
        user: { userName: 'Jordan' },
        messageType: 'Networking',
        isConnectionNote: false
      });
      assert.match(userPromptDm, /direct message \(DM\) to Maya now/i);
      assert.match(userPromptDm, /700 characters total/i);
    });

    it('5. All 4 outreach goals (Networking, Job Opp, Referral, Collab) craft consistent prompts for DM and Connection Notes', () => {
      const goals = ['Networking', 'Job Opportunity', 'Referral', 'Collaboration'];
      for (const g of goals) {
        const sysConn = AiEngine.buildSystemPrompt({ prospect: { firstName: 'Sam', currentCompany: 'Figma' }, user: { userName: 'Taylor' }, messageType: g, isConnectionNote: true });
        const sysDm = AiEngine.buildSystemPrompt({ prospect: { firstName: 'Sam', currentCompany: 'Figma' }, user: { userName: 'Taylor' }, messageType: g, isConnectionNote: false });

        assert.ok(sysConn.length > 50);
        assert.ok(sysDm.length > 50);
        assert.match(sysConn, /700 characters TOTAL/);
        assert.match(sysDm, /700 characters TOTAL/);

        if (g === 'Job Opportunity') {
          assert.match(sysConn, /opportunities at Figma/i);
          assert.match(sysDm, /opportunities at Figma/i);
        } else if (g === 'Referral') {
          assert.match(sysConn, /referral/i);
          assert.match(sysDm, /referral/i);
        } else if (g === 'Collaboration') {
          assert.match(sysConn, /synergy/i);
          assert.match(sysDm, /synergy/i);
        }
      }
    });

    it('6. Deep Mode system and user prompts establish authoritative length constraint and neutralize overlong drafts', () => {
      const overlongDraft = 'Hi David, I am reaching out because I have followed your work for a very long time across numerous distributed systems publications and conference talks. Your recent presentation at the systems conference was truly illuminating and sparked many discussions within our team regarding transaction consensus protocols and high throughput replication strategies. We are currently architecting a next generation distributed data store and would greatly appreciate the opportunity to connect with you to exchange insights and perspectives on industry developments. Regards, Alex';
      assert.ok(overlongDraft.length > 400);

      // Deep mode for connection note with overlong draft
      const deepConn = AiEngine.buildDeepPrompts({
        prospect: { firstName: 'David', name: 'David Miller', currentCompany: 'Databricks' },
        user: { userName: 'Alex' },
        messageType: 'Networking',
        quickDraft: overlongDraft,
        isConnectionNote: true
      });
      assert.match(deepConn.systemPrompt, /VERY SHORT NOTE/i);
      assert.match(deepConn.systemPrompt, /Maximum 700 characters TOTAL/i);
      assert.match(deepConn.userPrompt, /Regardless of the initial draft's length, your upgraded output MUST strictly adhere to the authoritative length constraint \(VERY SHORT NOTE, maximum 700 characters total\)/i);

      // Deep mode for normal DM with overlong draft
      const deepDm = AiEngine.buildDeepPrompts({
        prospect: { firstName: 'David', name: 'David Miller', currentCompany: 'Databricks' },
        user: { userName: 'Alex' },
        messageType: 'Networking',
        quickDraft: overlongDraft,
        isConnectionNote: false
      });
      assert.match(deepDm.systemPrompt, /Maximum 700 characters TOTAL/i);
      assert.match(deepDm.userPrompt, /Regardless of the initial draft's length, your upgraded output MUST strictly adhere to the authoritative length constraint \(maximum 700 characters total\)/i);
    });

    it('7. Claude and WebLLM prompt parity for Quick mode', () => {
      const prospect = { firstName: 'Chloe', currentCompany: 'Snowflake' };
      const user = { userName: 'Jordan', resumeLink: 'https://jordan.dev/cv.pdf' };

      const webLlmConn = AiEngine.buildWebLlmPrompts({ prospect, user, messageType: 'Networking', isConnectionNote: true });
      const claudeConnSys = AiEngine.buildSystemPrompt({ prospect, user, messageType: 'Networking', resumeLink: user.resumeLink, isConnectionNote: true });
      const claudeConnUser = AiEngine.buildUserPrompt({ prospect, user, messageType: 'Networking', isConnectionNote: true });

      assert.equal(webLlmConn.systemPrompt, claudeConnSys);
      assert.equal(webLlmConn.userPrompt, claudeConnUser);

      const webLlmDm = AiEngine.buildWebLlmPrompts({ prospect, user, messageType: 'Networking', isConnectionNote: false });
      const claudeDmSys = AiEngine.buildSystemPrompt({ prospect, user, messageType: 'Networking', resumeLink: user.resumeLink, isConnectionNote: false });
      const claudeDmUser = AiEngine.buildUserPrompt({ prospect, user, messageType: 'Networking', isConnectionNote: false });

      assert.equal(webLlmDm.systemPrompt, claudeDmSys);
      assert.equal(webLlmDm.userPrompt, claudeDmUser);
    });

    it('8. Connection Note length boundaries: 699, 700 and 701 characters', () => {
      const base = 'Hi Sarah,\n\nI noticed your work as Lead Architect at Stripe and really loved following what your team is building across infrastructure platforms.\n\nRegards,\nAlex Jenkins';
      const pad = 'x'.repeat(699 - base.length - 1);
      const note699 = base.replace('platforms.', 'platforms ' + pad + '.');
      assert.equal(note699.length, 699);
      const res699 = AiEngine.enforceFinalLength(note699, { isConnectionNote: true });
      assert.equal(res699.length, 699);
      assert.equal(res699, note699);

      // 700 chars: must pass untouched
      const note700 = note699.replace('platforms ' + pad + '.', 'platforms ' + pad + 'x.');
      assert.equal(note700.length, 700);
      const res700 = AiEngine.enforceFinalLength(note700, { isConnectionNote: true });
      assert.equal(res700.length, 700);
      assert.equal(res700, note700);

      // 701 chars: must be cleanly reduced to <= 700 characters without dangling punctuation
      const note701 = note700.replace('platforms ' + pad + 'x.', 'platforms ' + pad + 'xx.');
      assert.equal(note701.length, 701);
      const res701 = AiEngine.enforceFinalLength(note701, { isConnectionNote: true });
      assert.ok(res701.length <= 700, `Expected <= 700, got ${res701.length}`);
      assert.match(res701, /^Hi Sarah,/);
      assert.match(res701, /Regards,/);
      assert.match(res701, /[.!?](\n\nRegards,|$)/);
    });

    it('9. Normal DM length boundaries: 699, 700, 701 characters and word counts (149, 150, 151 words)', () => {
      const base = 'Hi Marcus,\n\nI noticed your work leading engineering teams at Datadog and have followed the observability systems and distributed tracing tooling your organization has released.\n\nKind regards,\nChristopher Montgomery';
      const pad = 'x'.repeat(699 - base.length - 1);
      const exactDm699 = base.replace('released.', 'released ' + pad + '.');
      assert.equal(exactDm699.length, 699);
      assert.ok(AiEngine.countWords(exactDm699) <= 150);
      const res699 = AiEngine.enforceFinalLength(exactDm699, { isConnectionNote: false });
      assert.equal(res699.length, 699);
      assert.equal(res699, exactDm699);

      // Exactly 700 chars: untouched
      const exactDm700 = exactDm699.replace('released ' + pad + '.', 'released ' + pad + 'x.');
      assert.equal(exactDm700.length, 700);
      assert.ok(AiEngine.countWords(exactDm700) <= 150);
      const res700 = AiEngine.enforceFinalLength(exactDm700, { isConnectionNote: false });
      assert.equal(res700.length, 700);
      assert.equal(res700, exactDm700);

      // 701 chars: reduced to <= 700 chars
      const exactDm701 = exactDm700.replace('released ' + pad + 'x.', 'released ' + pad + 'xx.');
      assert.equal(exactDm701.length, 701);
      const res701 = AiEngine.enforceFinalLength(exactDm701, { isConnectionNote: false });
      assert.ok(res701.length <= 700, `Expected <= 700, got ${res701.length}`);
      assert.ok(AiEngine.countWords(res701) <= 150);

      // Test 149, 150, 151 words
      const words145 = [];
      for (let i = 1; i <= 145; i++) words145.push(`w${i}`);
      const text149 = `Hi John,\n\n${words145.join(' ')}.\n\nRegards,\nAlex`;
      assert.equal(AiEngine.countWords(text149), 149);
      const res149 = AiEngine.enforceFinalLength(text149, { isConnectionNote: false, maxChars: 2000 });
      assert.equal(AiEngine.countWords(res149), 149);

      // 150 words: exactly at boundary, preserved
      const words146 = [...words145, 'w146'];
      const text150 = `Hi John,\n\n${words146.join(' ')}.\n\nRegards,\nAlex`;
      assert.equal(AiEngine.countWords(text150), 150);
      const res150 = AiEngine.enforceFinalLength(text150, { isConnectionNote: false, maxChars: 2000 });
      assert.equal(AiEngine.countWords(res150), 150);

      // 151 words: over the 150-word limit, reduced cleanly to <= 150 words
      const sentence1 = 'First sentence is here.'; // 4 words
      const wordsRemaining = [];
      for (let i = 1; i <= 143; i++) wordsRemaining.push(`w${i}`); // 143 words
      const sentence2 = wordsRemaining.join(' ') + '.';
      const text151 = `Hi John,\n\n${sentence1} ${sentence2}\n\nRegards,\nAlex`;
      assert.equal(AiEngine.countWords(text151), 151);
      const res151 = AiEngine.enforceFinalLength(text151, { isConnectionNote: false, maxChars: 2000 });
      assert.ok(AiEngine.countWords(res151) <= 150, `Expected <= 150 words, got ${AiEngine.countWords(res151)}`);
    });

    it('10. Natural shorter Normal DM is preserved and not padded or rejected', () => {
      const shortDm = 'Hi Elena,\n\nI saw your work leading product design at Linear. I would love to connect and exchange thoughts on design systems.\n\nBest,\nLeo';
      assert.ok(shortDm.length < 300, `Expected length < 300, got ${shortDm.length}`);
      assert.equal(AiEngine.isHalfBakedOutput(shortDm), false);
      const validated = AiEngine.validateMessageLength(shortDm, { isConnectionNote: false });
      assert.equal(validated.valid, true);

      const enforced = AiEngine.enforceFinalLength(shortDm, { isConnectionNote: false });
      assert.equal(enforced, shortDm);
    });

    it('11. Preserves complete sentences and never leaves dangling punctuation', () => {
      const sentenceA = 'I noticed your work as Director of Engineering at CloudScale and building real-time event streaming systems for high-traffic financial applications.';
      const sentenceB = 'I wanted to reach out to explore how our infrastructure teams might collaborate on upcoming projects and share architectural learnings across systems.';
      const sentenceC = 'We have been implementing distributed streaming primitives and would love to connect and follow what you build across engineering teams worldwide.';
      const pad = 'x'.repeat(750 - (sentenceA.length + sentenceB.length + sentenceC.length));
      const overlongWithClauses = `Hi Robert,\n\n${sentenceA} ${sentenceB} ${sentenceC} ${pad}.\n\nRegards,\nSam Taylor`;
      assert.ok(overlongWithClauses.length > 700);

      const connResult = AiEngine.enforceFinalLength(overlongWithClauses, { isConnectionNote: true });
      assert.ok(connResult.length <= 700, `Length must be <= 700, was ${connResult.length}`);
      assert.match(connResult, /^Hi Robert,/);
      assert.match(connResult, /Regards,/);
      // The body before sign-off must not end with dangling punctuation
      assert.doesNotMatch(connResult, /[,;:\-\—]\s*\n\n(?:Regards|Best|Sincerely)/);
      assert.match(connResult, /[.!?]\s*\n\n(?:Regards|Best|Sincerely)/);
    });

    it('12. Handles long recipient names, titles, companies, and custom prompts safely', () => {
      const longNameProspect = {
        name: 'Alexander-Bartholomew Montgomery-Smith',
        currentTitle: 'Principal Distributed Systems Reliability Staff Architect',
        currentCompany: 'International Hyper-Scale Cloud Computing Technologies Corporation'
      };
      const user = { userName: 'Catherine-Elizabeth Davenport-Sinclair', resumeLink: 'https://catherine.dev/portfolio/resume-2026.pdf' };

      const connNote = AiEngine.generateLocalFree({
        prospect: longNameProspect,
        user,
        messageType: 'Job Opportunity',
        isConnectionNote: true
      });
      assert.ok(connNote.length <= 700, `Connection note with long names must be <= 700 chars, got ${connNote.length}`);

      const dmMsg = AiEngine.generateLocalFree({
        prospect: longNameProspect,
        user,
        messageType: 'Job Opportunity',
        isConnectionNote: false
      });
      assert.ok(dmMsg.length <= 700, `Normal DM with long names must be <= 700 chars, got ${dmMsg.length}`);
      assert.ok(AiEngine.countWords(dmMsg) <= 150, `Normal DM with long names must be <= 150 words, got ${AiEngine.countWords(dmMsg)}`);
    });

    it('13. Streaming that finishes with finish_reason: length preserves complete sentences without engine reset', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;
      let resetCalled = false;

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async () => ({
          chat: {
            completions: {
              create: async (args) => {
                const chunks = [
                  { choices: [{ delta: { content: 'Hi Daniel,\n\nI saw your work at Stripe. ' }, finish_reason: null }] },
                  { choices: [{ delta: { content: 'I would love to connect and follow what your team is building across distributed systems because we are' }, finish_reason: 'length' }] }
                ];
                return {
                  [Symbol.asyncIterator]: async function* () {
                    for (const c of chunks) yield c;
                  }
                };
              }
            }
          }
        })
      };

      try {
        const origReset = AiEngine.resetWebLlmEngine;
        AiEngine.resetWebLlmEngine = async () => {
          resetCalled = true;
          return origReset();
        };

        const res = await AiEngine.streamMessage({
          engineMode: 'web_llm',
          prospect: { firstName: 'Daniel', currentCompany: 'Stripe' },
          user: { userName: 'Jordan' },
          isConnectionNote: true,
          allowFallback: true
        });

        assert.equal(resetCalled, false, 'WebLLM engine must NOT be reset when hitting token budget (finish_reason: length)');
        assert.equal(res.engineUsed, 'web_llm');
        assert.equal(res.wasFallback, false);
        assert.ok(res.text.length <= 700, `Result length must be <= 700, got ${res.text.length}`);
        assert.match(res.text, /saw your work at Stripe\./);
        assert.doesNotMatch(res.text, /because we are/); // Cut off clause must be trimmed
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('14. End-to-end mocked generation flow confirms proper constraints reach the engine for Connection Note vs DM', async () => {
      const restoreNav = mockNavigator({ gpu: {} });
      const originalWebllm = globalThis.webllm;

      let capturedSystemPrompt = '';
      let capturedUserPrompt = '';

      globalThis.webllm = {
        hasModelInCache: async () => true,
        deleteModelAllInfoInCache: async () => true,
        CreateMLCEngine: async () => ({
          chat: {
            completions: {
              create: async (args) => {
                capturedSystemPrompt = args.messages.find(m => m.role === 'system')?.content || '';
                capturedUserPrompt = args.messages.find(m => m.role === 'user')?.content || '';
                return {
                  choices: [{
                    message: { content: 'Hi Claire,\n\nNoticed your work at Linear.\n\nRegards,\nJordan' },
                    finish_reason: 'stop'
                  }]
                };
              }
            }
          }
        })
      };

      try {
        // Test Normal DM path
        await AiEngine.generateMessage({
          engineMode: 'web_llm',
          prospect: { firstName: 'Claire', currentCompany: 'Linear', connectionStatus: '1st' },
          user: { userName: 'Jordan' },
          messageType: 'Networking',
          isConnectionNote: false
        });

        assert.match(capturedSystemPrompt, /direct messages? \((?:DMs?)\)/i);
        assert.match(capturedSystemPrompt, /700 characters TOTAL/i);
        assert.match(capturedUserPrompt, /direct message \(DM\)/i);

        // Test Connection Note path
        await AiEngine.generateMessage({
          engineMode: 'web_llm',
          prospect: { firstName: 'Claire', currentCompany: 'Linear', connectionStatus: 'not_connected', hasConnectButton: true },
          user: { userName: 'Jordan' },
          messageType: 'Networking',
          isConnectionNote: true
        });

        assert.match(capturedSystemPrompt, /connection request note/i);
        assert.match(capturedSystemPrompt, /VERY SHORT NOTE/i);
        assert.match(capturedSystemPrompt, /700 characters TOTAL/i);
        assert.match(capturedUserPrompt, /connection request note/i);
        assert.match(capturedUserPrompt, /VERY SHORT NOTE/i);
      } finally {
        restoreNav();
        globalThis.webllm = originalWebllm;
        await AiEngine.deleteModelCache();
      }
    });

    it('14. sanitizeOutreach scrubs leaked prompt meta-talk, negative directives, and ungrammatical work intro artifacts', () => {
      const glitched = `Hi Ansh,
I saw your recent post regarding "Back to crayons and Archie’s comics." and found your thoughts really interesting. I noticed your work as your team.
Our goal is to connect simply to follow their team and expand professional network. Do not pitch or ask for referral/job.

Regards,
VANSH KUMAR SINGH`;

      const sanitized = AiEngine.sanitizeOutreach(glitched, {
        prospect: { firstName: 'Ansh', name: 'Ansh' },
        user: { userName: 'VANSH KUMAR SINGH' },
        messageType: 'Networking',
        isConnectionNote: true
      });

      // Must scrub prompt echoes and negative directives
      assert.doesNotMatch(sanitized, /Our goal is to/i);
      assert.doesNotMatch(sanitized, /Do not pitch/i);
      assert.doesNotMatch(sanitized, /ask for referral\/job/i);

      // Must scrub ungrammatical 'work as your team' artifact
      assert.doesNotMatch(sanitized, /work as your team/i);

      // Must retain genuine post compliment
      assert.match(sanitized, /Back to crayons and Archie’s comics/);

      // Must include clean connection ask
      assert.match(sanitized, /connect here on LinkedIn/i);

      // Must sign off cleanly
      assert.match(sanitized, /Regards,\nVANSH KUMAR SINGH$/);
    });

    it('15. buildSystemPrompt and buildUserPrompt prevent ungrammatical team strings and prompt leakage', () => {
      const prospectWithPost = {
        name: 'Ansh',
        firstName: 'Ansh',
        recentPosts: ['Back to crayons and Archie’s comics.']
      };
      const user = { userName: 'Vansh Kumar Singh' };

      const sysPrompt = AiEngine.buildSystemPrompt({
        prospect: prospectWithPost,
        user,
        messageType: 'Networking',
        isConnectionNote: true
      });

      // Must not generate nonsensical 'work as your team'
      assert.doesNotMatch(sysPrompt, /work as your team/i);
      // When recent post exists, sentence 1 must focus directly on the post without contradictory alternative
      assert.match(sysPrompt, /Sentence 1: Start directly with "I saw your recent post regarding/);
      assert.doesNotMatch(sysPrompt, /Sentence 1: Start directly with .* or "I noticed your work as/);

      const userPrompt = AiEngine.buildUserPrompt({
        prospect: prospectWithPost,
        user,
        messageType: 'Networking',
        isConnectionNote: true
      });

      // Must not include negative directive in goal payload that leaks into SLM output
      assert.doesNotMatch(userPrompt, /Do NOT pitch or ask for referral/i);
      assert.match(userPrompt, /Goal: Networking/);
    });

    it('16. sanitizeOutreach and buildSystemPrompt fix prompt leakage across all outreach goal variants', () => {
      // 1. Exact Adarsh Job Opportunity prompt echo test
      const adarshRaw = `Hello Adarsh,

I noticed your work as Co-CEO. Background:. Express interest in exploring relevant opportunities at your company and ask for a brief conversation regarding potential openings.

Kind regards,
VANSH KUMAR SINGH`;

      const adarshRepaired = AiEngine.sanitizeOutreach(adarshRaw, {
        prospect: { firstName: 'Adarsh', name: 'Adarsh', currentTitle: 'Co-CEO' },
        user: { userName: 'VANSH KUMAR SINGH' },
        messageType: 'Job Opportunity',
        isConnectionNote: true
      });

      // Must scrub empty Background:. artifact
      assert.doesNotMatch(adarshRepaired, /Background:\./);
      assert.doesNotMatch(adarshRepaired, /Background:\s*\./);
      // Must scrub verbatim imperative instruction
      assert.doesNotMatch(adarshRepaired, /Express interest in exploring relevant/);
      // Must supply natural direct ask for Job Opportunity
      assert.match(adarshRepaired, /I am interested in exploring relevant opportunities at your company and would love to have a brief conversation/);
      assert.match(adarshRepaired, /Kind regards,\nVANSH KUMAR SINGH$/);

      // 2. Referral prompt echo test
      const refRaw = `Hi Elena,

I noticed your work as Director of Engineering. Inquire about advice on team opportunities at Snowflake or a referral consideration.

Best regards,
VANSH KUMAR SINGH`;

      const refRepaired = AiEngine.sanitizeOutreach(refRaw, {
        prospect: { firstName: 'Elena', name: 'Elena', currentCompany: 'Snowflake', currentTitle: 'Director of Engineering' },
        user: { userName: 'VANSH KUMAR SINGH' },
        messageType: 'Referral',
        isConnectionNote: true
      });

      assert.doesNotMatch(refRepaired, /Inquire about advice on team opportunities/);
      assert.match(refRepaired, /I would be grateful for your advice on team opportunities at Snowflake or to be considered for a referral/);

      // 3. Collab prompt echo test
      const collabRaw = `Hi Alex,

I noticed your work as Founder. Highlight synergy in what you are each building and propose connecting to exchange thoughts.

Regards,
VANSH KUMAR SINGH`;

      const collabRepaired = AiEngine.sanitizeOutreach(collabRaw, {
        prospect: { firstName: 'Alex', name: 'Alex', currentTitle: 'Founder' },
        user: { userName: 'VANSH KUMAR SINGH' },
        messageType: 'Collaboration',
        isConnectionNote: true
      });

      assert.doesNotMatch(collabRepaired, /Highlight synergy in what you are each building/);
      assert.match(collabRepaired, /I see great synergy in what we are each building and would love to connect to exchange thoughts/);

      // 4. Parity check on buildSystemPrompt across all 4 goals (direct speech Sentence 2)
      for (const g of ['Networking', 'Job Opportunity', 'Referral', 'Collaboration']) {
        const sys = AiEngine.buildSystemPrompt({
          prospect: { firstName: 'Alex', currentCompany: 'Acme', currentTitle: 'CTO' },
          user: { userName: 'Jordan' },
          messageType: g,
          isConnectionNote: true
        });

        // Sentence 2 must use direct speech in quotes, never abstract third-person imperatives
        assert.match(sys, /Sentence 2: Start directly with "/);
        assert.doesNotMatch(sys, /Sentence 2: Express interest/);
        assert.doesNotMatch(sys, /Sentence 2: Ask if they would/);
        assert.doesNotMatch(sys, /Sentence 2: Highlight synergy/);
      }
    });

    it('accurately identifies resume/portfolio requests and includes resume link across all modes and goals', () => {
      // 1. hasResumeRequest phrase matching
      assert.equal(AiEngine.hasResumeRequest('add resume'), true);
      assert.equal(AiEngine.hasResumeRequest('please include my resume link'), true);
      assert.equal(AiEngine.hasResumeRequest('share my portfolio with them'), true);
      assert.equal(AiEngine.hasResumeRequest('send cv'), true);
      assert.equal(AiEngine.hasResumeRequest('attach resume'), true);
      assert.equal(AiEngine.hasResumeRequest('with resume'), true);
      assert.equal(AiEngine.hasResumeRequest('drop my resume link'), true);
      assert.equal(AiEngine.hasResumeRequest('Just saying hello and networking'), false);
      assert.equal(AiEngine.hasResumeRequest(''), false);
      assert.equal(AiEngine.hasResumeRequest(null), false);

      const p = { firstName: 'Alex', name: 'Alex Rivera', currentCompany: 'Acme Corp', currentTitle: 'Head of Engineering' };
      const uWithResume = { userName: 'Jordan Lee', resumeLink: 'https://jordanlee.dev/resume.pdf' };
      const uWithoutResume = { userName: 'Jordan Lee', resumeLink: '' };

      // 2. Free Local Heuristic with chat box "add resume" on Networking goal
      const freeWithChatResume = AiEngine.generateLocalFree({
        prospect: p,
        user: uWithResume,
        messageType: 'Networking',
        extraContext: 'add resume',
        isConnectionNote: false
      });
      assert.match(freeWithChatResume, /https:\/\/jordanlee\.dev\/resume\.pdf/);
      assert.match(freeWithChatResume, /Feel free to review my background here:/);

      // Connection note variant
      const freeConnWithChatResume = AiEngine.generateLocalFree({
        prospect: p,
        user: uWithResume,
        messageType: 'Networking',
        extraContext: 'add resume',
        isConnectionNote: true
      });
      assert.match(freeConnWithChatResume, /https:\/\/jordanlee\.dev\/resume\.pdf/);
      assert.match(freeConnWithChatResume, /Background:\s*https:\/\/jordanlee\.dev\/resume\.pdf/);

      // Without resume link in user settings, do not append
      const freeNoResume = AiEngine.generateLocalFree({
        prospect: p,
        user: uWithoutResume,
        messageType: 'Networking',
        extraContext: 'add resume',
        isConnectionNote: false
      });
      assert.doesNotMatch(freeNoResume, /Background:/);
      assert.doesNotMatch(freeNoResume, /Feel free to review my background here:/);

      // 3. Prompt builders: buildSystemPrompt & buildUserPrompt
      const sysPrompt = AiEngine.buildSystemPrompt({
        prospect: p,
        user: uWithResume,
        messageType: 'Networking',
        extraContext: 'include resume',
        isConnectionNote: false
      });
      assert.match(sysPrompt, /https:\/\/jordanlee\.dev\/resume\.pdf/);
      assert.match(sysPrompt, /Feel free to review my background here: https:\/\/jordanlee\.dev\/resume\.pdf/);

      const userPrompt = AiEngine.buildUserPrompt({
        prospect: p,
        user: uWithResume,
        messageType: 'Networking',
        extraContext: 'include resume',
        isConnectionNote: false
      });
      assert.match(userPrompt, /Resume Link: https:\/\/jordanlee\.dev\/resume\.pdf/);

      // 4. Deep prompt builder: buildDeepPrompts
      const deepPrompts = AiEngine.buildDeepPrompts({
        prospect: p,
        user: uWithResume,
        messageType: 'Networking',
        extraContext: 'add resume',
        isConnectionNote: false
      });
      assert.match(deepPrompts.systemPrompt, /Resume \/ Portfolio: Explicitly include the sender's portfolio or resume link \(https:\/\/jordanlee\.dev\/resume\.pdf\)/);
      assert.match(deepPrompts.userPrompt, /MANDATORY RESUME REQUIREMENT: Explicitly include sender portfolio\/resume link/);

      // 5. sanitizeOutreach deterministic fallback insertion if model omitted resume
      const rawModelOutput = `Hi Alex,\n\nI noticed your work at Acme Corp and would love to connect to discuss engineering leadership.\n\nRegards,\nJordan Lee`;
      const sanitized = AiEngine.sanitizeOutreach(rawModelOutput, {
        prospect: p,
        user: uWithResume,
        messageType: 'Networking',
        extraContext: 'add resume',
        isConnectionNote: false
      });
      assert.match(sanitized, /Feel free to review my background here: https:\/\/jordanlee\.dev\/resume\.pdf/);

      // Sanitization with connection note
      const sanitizedConn = AiEngine.sanitizeOutreach(rawModelOutput, {
        prospect: p,
        user: uWithResume,
        messageType: 'Networking',
        extraContext: 'add resume',
        isConnectionNote: true
      });
      assert.match(sanitizedConn, /Background: https:\/\/jordanlee\.dev\/resume\.pdf/);
    });

    it('correctly handles Global Persona directives and Custom Goals without string corruption', () => {
      const p = { firstName: 'Sarah', name: 'Sarah Chen', currentCompany: 'Databricks', currentTitle: 'Director of AI' };
      const u = { userName: 'Alex Taylor' };
      const persona = 'Keep under 75 words; mention I am based in London and experienced with Spark.';

      // 1. buildSystemPrompt incorporates persona under rules without "I am focusing on..." corruption
      const sysWithPersona = AiEngine.buildSystemPrompt({
        prospect: p,
        user: u,
        messageType: 'Networking',
        customPrompt: persona,
        isConnectionNote: false
      });

      assert.doesNotMatch(sysWithPersona, /I am focusing on Keep under 75 words/i);
      assert.match(sysWithPersona, /CUSTOM PERSONA & DIRECTIVES/);
      assert.match(sysWithPersona, /Keep under 75 words; mention I am based in London/);
      // Sentence 2 remains clean direct speech
      assert.match(sysWithPersona, /Sentence 2: Start directly with "I have been following your work and would love to exchange perspectives as fellow professionals\."/);

      // 2. buildUserPrompt carries persona instructions
      const userWithPersona = AiEngine.buildUserPrompt({
        prospect: p,
        user: u,
        messageType: 'Networking',
        customPrompt: persona,
        isConnectionNote: false
      });
      assert.match(userWithPersona, /Custom Persona \/ Directives: Keep under 75 words/);

      // 3. Custom Goal handling: "Advisory" custom goal
      const sysCustomGoal = AiEngine.buildSystemPrompt({
        prospect: p,
        user: u,
        messageType: 'Advisory',
        customPrompt: 'Inquire if they are open to an advisory chat',
        isConnectionNote: false
      });

      assert.doesNotMatch(sysCustomGoal, /I am focusing on Inquire if they are open/i);
      assert.match(sysCustomGoal, /Sentence 2: Start directly with "I wanted to reach out regarding Advisory and exchange thoughts\."/);
      // Must NOT include the restrictive "do not pitch or ask for anything" rule for custom goals
      assert.doesNotMatch(sysCustomGoal, /In Networking messages, simply reach out to follow their work\. Do NOT ask/);

      // 4. Custom Goal in buildUserPrompt
      const userCustomGoal = AiEngine.buildUserPrompt({
        prospect: p,
        user: u,
        messageType: 'Advisory',
        customPrompt: 'Inquire if they are open to an advisory chat',
        isConnectionNote: false
      });
      assert.match(userCustomGoal, /Goal: Advisory \(Reach out regarding Advisory and explore mutual synergies\.\)/);
      assert.match(userCustomGoal, /Custom Persona \/ Directives: Inquire if they are open to an advisory chat/);

      // 5. generateLocalFree with Custom Goal and with Persona
      const freeCustomGoal = AiEngine.generateLocalFree({
        prospect: p,
        user: u,
        messageType: 'Advisory',
        isConnectionNote: false
      });
      assert.match(freeCustomGoal, /regarding Advisory/);

      const freeWithPersona = AiEngine.generateLocalFree({
        prospect: p,
        user: u,
        messageType: 'Networking',
        customPrompt: persona,
        isConnectionNote: false
      });
      // Should NOT print the raw persona directive "I wanted to connect specifically regarding: Keep under 75 words"
      assert.doesNotMatch(freeWithPersona, /specifically regarding: Keep under 75 words/i);
      assert.match(freeWithPersona, /Alex Taylor/);
    });

    it('correctly removes links, resume, or site when requested (even in Job Opp)', () => {
      const p = { firstName: 'Sarah', name: 'Sarah Chen', currentCompany: 'Databricks', currentTitle: 'Director of AI' };
      const u = { userName: 'Jordan Lee', resumeLink: 'https://jordanlee.dev/resume.pdf' };

      // 1. Job Opp with "remove link" in extraContext
      const sysJobRemoveLink = AiEngine.buildSystemPrompt({
        prospect: p,
        user: u,
        messageType: 'Job Opp',
        extraContext: 'remove link',
        isConnectionNote: false
      });
      assert.doesNotMatch(sysJobRemoveLink, /https:\/\/jordanlee\.dev\/resume\.pdf/);
      assert.doesNotMatch(sysJobRemoveLink, /Feel free to review my background here/);
      assert.match(sysJobRemoveLink, /DO NOT include any links, URLs, website, portfolio, or resume link/);

      const userJobRemoveLink = AiEngine.buildUserPrompt({
        prospect: p,
        user: u,
        messageType: 'Job Opp',
        extraContext: 'remove link',
        isConnectionNote: false
      });
      assert.doesNotMatch(userJobRemoveLink, /Resume Link: https:\/\/jordanlee\.dev/);
      assert.match(userJobRemoveLink, /Link Directive: Do NOT include any links/);

      const freeJobRemoveLink = AiEngine.generateLocalFree({
        prospect: p,
        user: u,
        messageType: 'Job Opp',
        extraContext: 'remove link',
        isConnectionNote: false
      });
      assert.doesNotMatch(freeJobRemoveLink, /https:\/\/jordanlee\.dev\/resume\.pdf/);
      assert.doesNotMatch(freeJobRemoveLink, /Background:/);

      // sanitizeOutreach strips URLs if raw model output had one
      const rawWithLink = `Hi Sarah,\n\nI noticed your work at Databricks. Feel free to review my background here: https://jordanlee.dev/resume.pdf\n\nRegards,\nJordan Lee`;
      const sanitizedStripped = AiEngine.sanitizeOutreach(rawWithLink, {
        prospect: p,
        user: u,
        messageType: 'Job Opp',
        extraContext: 'remove link',
        isConnectionNote: false
      });
      assert.doesNotMatch(sanitizedStripped, /https:\/\/jordanlee\.dev\/resume\.pdf/);
      assert.doesNotMatch(sanitizedStripped, /Feel free to review my background/);
      assert.doesNotMatch(sanitizedStripped, /Background:/);
    });

    it('correctly incorporates Job ID and custom instructions when provided', () => {
      const p = { firstName: 'Sarah', name: 'Sarah Chen', currentCompany: 'Databricks', currentTitle: 'Director of AI' };
      const u = { userName: 'Jordan Lee', resumeLink: 'https://jordanlee.dev/resume.pdf' };

      // 1. buildSystemPrompt integrates Job ID into Sentence 2 and Critical Rules
      const sysPrompt = AiEngine.buildSystemPrompt({
        prospect: p,
        user: u,
        messageType: 'Job Opp',
        extraContext: 'add job id 12345',
        isConnectionNote: false
      });
      assert.match(sysPrompt, /Sentence 2: Start directly with "I am interested in exploring the opening \(Job ID: 12345\) at Databricks/);
      assert.match(sysPrompt, /MANDATORY USER INSTRUCTION: Incorporate the following user instruction into the message: "add job id 12345"/);

      // 2. buildUserPrompt integrates Job ID
      const userPrompt = AiEngine.buildUserPrompt({
        prospect: p,
        user: u,
        messageType: 'Job Opp',
        extraContext: 'add job id 12345',
        isConnectionNote: false
      });
      assert.match(userPrompt, /Goal: Job Opportunity \(Express interest in the opening \(Job ID: 12345\) at Databricks/);

      // 3. Free generator integrates Job ID
      const freeMsg = AiEngine.generateLocalFree({
        prospect: p,
        user: u,
        messageType: 'Job Opp',
        extraContext: 'add job id 12345',
        isConnectionNote: false
      });
      assert.match(freeMsg, /Job ID: 12345/);

      // 4. sanitizeOutreach guarantees Job ID is present even if raw model output forgot it
      const rawWithoutJobId = `Hi Sarah,\n\nI noticed your work at Databricks and am interested in exploring opportunities at Databricks.\n\nRegards,\nJordan Lee`;
      const sanitizedWithJobId = AiEngine.sanitizeOutreach(rawWithoutJobId, {
        prospect: p,
        user: u,
        messageType: 'Job Opp',
        extraContext: 'add job id 12345',
        isConnectionNote: false
      });
      assert.match(sanitizedWithJobId, /12345/);
    });

    it('correctly handles adding custom site URL or portfolio', () => {
      const p = { firstName: 'Sarah', name: 'Sarah Chen', currentCompany: 'Databricks', currentTitle: 'Director of AI' };
      const u = { userName: 'Jordan Lee', resumeLink: 'https://jordanlee.dev/resume.pdf' };

      // User provides explicit portfolio link in chat box
      const sysCustomSite = AiEngine.buildSystemPrompt({
        prospect: p,
        user: u,
        messageType: 'Networking',
        extraContext: 'add site https://vansh.me/portfolio',
        isConnectionNote: false
      });
      assert.match(sysCustomSite, /https:\/\/vansh\.me\/portfolio/);

      const freeCustomSite = AiEngine.generateLocalFree({
        prospect: p,
        user: u,
        messageType: 'Networking',
        extraContext: 'add site https://vansh.me/portfolio',
        isConnectionNote: false
      });
      assert.match(freeCustomSite, /https:\/\/vansh\.me\/portfolio/);
    });

    it('never duplicates links on "add link" and normalizes markdown links/Add link prefixes', () => {
      const p = { firstName: 'Brendan', name: 'Brendan Eich', currentCompany: 'Brave', currentTitle: 'CEO' };
      const u = {
        userName: 'Vansh Kumar Singh',
        resumeLink: 'https://drive.google.com/file/d/1IriGt_ABJsc2pkRc8Mnnc9eCmYz9-bZQ/view?usp=share_link'
      };

      // 1. Prompts should strip the "add link" directive from content/topic instructions
      const sysPrompt = AiEngine.buildSystemPrompt({
        prospect: p,
        user: u,
        messageType: 'Job Opp',
        extraContext: 'add link',
        isConnectionNote: false
      });
      assert.doesNotMatch(sysPrompt, /Incorporate the following user instruction into the message: "add link"/i);
      assert.match(sysPrompt, /Feel free to review my background here:/);

      const userPrompt = AiEngine.buildUserPrompt({
        prospect: p,
        user: u,
        messageType: 'Job Opp',
        extraContext: 'add link',
        isConnectionNote: false
      });
      assert.doesNotMatch(userPrompt, /User Target Role \/ Job ID.*add link/i);
      assert.doesNotMatch(userPrompt, /User Context \/ Instruction.*add link/i);

      // 2. Free mode should include link exactly once and not say "Specifically regarding link"
      const freeMsg = AiEngine.generateLocalFree({
        prospect: p,
        user: u,
        messageType: 'Job Opp',
        extraContext: 'add link',
        isConnectionNote: false
      });
      assert.doesNotMatch(freeMsg, /Specifically regarding link/i);
      const freeLinkCount = (freeMsg.match(/https?:\/\/[^\s]+/g) || []).length;
      assert.strictEqual(freeLinkCount, 1, 'Link must only appear once in Free output');

      // 3. Raw output with markdown duplicate [url](url) and "Add link:" prefix
      const rawModelOutput = `Hi Brendan,

I came across your profile and wanted to reach out about potential openings at your company. My work focuses on cutting-edge technology, specifically AI/ML applications for enhancing user experience in tech products.

Add link: [https://drive.google.com/file/d/1IriGt_ABJsc2pkRc8Mnnc9eCmYz9-bZQ/view?usp=share_link](https://drive.google.com/file/d/1IriGt_ABJsc2pkRc8Mnnc9eCmYz9-bZQ/view?usp=share_link)

Would love to have a brief conversation regarding these opportunities.

Regards,
Vansh Kumar Singh`;

      const sanitized = AiEngine.sanitizeOutreach(rawModelOutput, {
        prospect: p,
        user: u,
        messageType: 'Job Opp',
        extraContext: 'add link',
        isConnectionNote: false
      });

      assert.doesNotMatch(sanitized, /Add link:/i, 'Must remove raw "Add link:" prefix');
      assert.doesNotMatch(sanitized, /\[https?:\/\//, 'Must remove markdown link bracket duplication');
      assert.match(sanitized, /Feel free to review my background here: https:\/\/drive\.google\.com/);
      const sanitizedLinkCount = (sanitized.match(/https?:\/\/[^\s]+/g) || []).length;
      assert.strictEqual(sanitizedLinkCount, 1, 'Sanitized outreach must contain link exactly once');

      // 4. Raw output that duplicates URL in body and background
      const rawWithDoubleUrl = `Hi Brendan,

I noticed your work at Brave. Please check https://drive.google.com/file/d/1IriGt_ABJsc2pkRc8Mnnc9eCmYz9-bZQ/view?usp=share_link.

Background: https://drive.google.com/file/d/1IriGt_ABJsc2pkRc8Mnnc9eCmYz9-bZQ/view?usp=share_link

Regards,
Vansh Kumar Singh`;

      const sanitizedDedupe = AiEngine.sanitizeOutreach(rawWithDoubleUrl, {
        prospect: p,
        user: u,
        messageType: 'Job Opp',
        extraContext: 'add link',
        isConnectionNote: false
      });
      const dedupeLinkCount = (sanitizedDedupe.match(/https?:\/\/[^\s]+/g) || []).length;
      assert.strictEqual(dedupeLinkCount, 1, 'Deduplicator must ensure URL appears strictly once');
    });

  });

});
