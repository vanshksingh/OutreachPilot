'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const ProfileSync = require('../utils/profileSync.js');

describe('ProfileSync & Fingerprinting Test Suite', () => {

  const baseApproved = {
    name: 'Sarah Connor',
    userName: 'Sarah Connor',
    headline: 'Senior Cloud Architect',
    about: 'Specializing in resilient distributed architectures.',
    userBio: 'Specializing in resilient distributed architectures.',
    experienceEntries: [
      {
        title: 'Senior Cloud Architect',
        company: 'Cyberdyne Systems',
        duration: 'Jan 2021 - Present',
        bullets: ['Led cloud transformation across 5 regions.'],
        source: 'linkedin'
      },
      {
        title: 'Systems Engineer',
        company: 'Skynet Solutions',
        duration: 'Mar 2018 - Dec 2020',
        bullets: ['Maintained high-availability telemetry pipelines.'],
        source: 'linkedin'
      }
    ],
    educationEntries: [
      {
        degree: 'B.S. in Computer Science',
        institution: 'California Institute of Technology',
        year: '2014 - 2018'
      }
    ],
    skills: ['AWS', 'Kubernetes', 'Go', 'Distributed Systems']
  };

  it('calculates reproducible SHA-256 fingerprints over canonical professional data', async () => {
    const hash1 = await ProfileSync.calculateProfessionalFingerprint(baseApproved);
    const hash2 = await ProfileSync.calculateProfessionalFingerprint({ ...baseApproved });
    assert.equal(typeof hash1, 'string');
    assert.equal(hash1.length, 64, 'SHA-256 fingerprint should be 64 hex characters');
    assert.equal(hash1, hash2, 'Identical canonical data should produce identical hash');

    // Ephemeral fields should not change fingerprint
    const withEphemeral = {
      ...baseApproved,
      timestamp: Date.now(),
      avatarUrl: 'https://media.licdn.com/dms/image/1234',
      isOwnProfile: true
    };
    const hash3 = await ProfileSync.calculateProfessionalFingerprint(withEphemeral);
    assert.equal(hash1, hash3, 'Fingerprint must ignore ephemeral DOM & timestamp metadata');
  });

  it('maintains separate fingerprints for professional information vs recent activity', async () => {
    const profHash = await ProfileSync.calculateProfessionalFingerprint(baseApproved);
    const dataWithPosts = {
      ...baseApproved,
      recentPosts: ['Excited to launch our new distributed tracing benchmark!']
    };
    const profHash2 = await ProfileSync.calculateProfessionalFingerprint(dataWithPosts);
    assert.equal(profHash, profHash2, 'Professional fingerprint must ignore recent activity/posts');

    const activityHash1 = await ProfileSync.calculateActivityFingerprint(baseApproved);
    const activityHash2 = await ProfileSync.calculateActivityFingerprint(dataWithPosts);
    assert.notEqual(activityHash1, activityHash2, 'Activity fingerprint must change when posts change');
  });

  it('detects a new career position (ADD) in historical or current experience', () => {
    const observed = {
      ...baseApproved,
      experienceEntries: [
        {
          title: 'VP of Infrastructure',
          company: 'NextGen Cloud',
          duration: 'Jan 2024 - Present',
          bullets: ['Overseeing infrastructure operations.']
        },
        ...baseApproved.experienceEntries
      ]
    };

    const diffs = ProfileSync.computeProfileDiff(baseApproved, observed, {
      sectionMeta: { experience: { status: 'extracted', confidence: 0.95 } }
    });

    const addExp = diffs.find(d => d.section === 'experience' && d.type === 'ADD');
    assert.ok(addExp, 'Should detect new experience entry');
    assert.match(addExp.newVal, /VP of Infrastructure at NextGen Cloud/);
    assert.equal(addExp.status, 'pending');
  });

  it('detects modifications to an existing position (UPDATE)', () => {
    const observed = {
      ...baseApproved,
      experienceEntries: [
        {
          title: 'Senior Cloud Architect',
          company: 'Cyberdyne Systems',
          duration: 'Jan 2021 - Dec 2023', // Duration updated
          bullets: baseApproved.experienceEntries[0].bullets
        },
        baseApproved.experienceEntries[1]
      ]
    };

    const diffs = ProfileSync.computeProfileDiff(baseApproved, observed, {
      sectionMeta: { experience: { status: 'extracted', confidence: 0.95 } }
    });

    const updExp = diffs.find(d => d.section === 'experience' && d.type === 'UPDATE');
    assert.ok(updExp, 'Should detect updated experience duration');
    assert.equal(updExp.newVal, 'Jan 2021 - Dec 2023');
  });

  it('detects confirmed position removal (DELETE) ONLY when extraction confidence is high', () => {
    // Cyberdyne Systems was removed from observed profile
    const observed = {
      ...baseApproved,
      experienceEntries: [
        baseApproved.experienceEntries[1]
      ]
    };

    // Case 1: Extraction succeeded with high confidence (confirmed removal)
    const diffsHighConf = ProfileSync.computeProfileDiff(baseApproved, observed, {
      sectionMeta: { experience: { status: 'extracted', confidence: 0.92 } }
    });
    const delExp = diffsHighConf.find(d => d.section === 'experience' && d.type === 'DELETE');
    assert.ok(delExp, 'Should detect confirmed deletion with high extraction confidence');
    assert.match(delExp.label, /Cyberdyne Systems/);

    // Case 2: Extraction status is failed or confidence is low (MUST NOT DELETE)
    const diffsLowConf = ProfileSync.computeProfileDiff(baseApproved, observed, {
      sectionMeta: { experience: { status: 'failed', confidence: 0.3 } }
    });
    const falseDel = diffsLowConf.find(d => d.section === 'experience' && d.type === 'DELETE');
    assert.equal(falseDel, undefined, 'Low confidence extraction MUST NOT be interpreted as deletion');
  });

  it('detects new education entry (ADD)', () => {
    const observed = {
      ...baseApproved,
      educationEntries: [
        {
          degree: 'M.S. in Software Engineering',
          institution: 'Stanford University',
          year: '2019 - 2021'
        },
        ...baseApproved.educationEntries
      ]
    };

    const diffs = ProfileSync.computeProfileDiff(baseApproved, observed, {
      sectionMeta: { education: { status: 'extracted', confidence: 0.9 } }
    });

    const addEdu = diffs.find(d => d.section === 'education' && d.type === 'ADD');
    assert.ok(addEdu, 'Should detect new education entry');
    assert.match(addEdu.newVal, /Stanford University/);
  });

  it('handles missing sections without false deletions when extraction fails', () => {
    const observedEmpty = {
      name: baseApproved.name,
      headline: baseApproved.headline,
      experienceEntries: [],
      educationEntries: [],
      skills: []
    };

    // When sections are not_found or extraction failed
    const diffs = ProfileSync.computeProfileDiff(baseApproved, observedEmpty, {
      sectionMeta: {
        experience: { status: 'not_found', confidence: 0.0 },
        education: { status: 'failed', confidence: 0.2 },
        skills: { status: 'not_found', confidence: 0.0 }
      }
    });

    assert.equal(diffs.length, 0, 'No false deletion diffs should be generated for missing/failed sections');
  });

  it('applies approved changes to BOTH approvedProfile and structured resumeJson', () => {
    const initialResume = {
      name: baseApproved.name,
      headline: baseApproved.headline,
      summary: baseApproved.about,
      experience: [...baseApproved.experienceEntries],
      education: [...baseApproved.educationEntries],
      skills: [...baseApproved.skills]
    };

    const newPosition = {
      title: 'Principal Architect',
      company: 'OmniCorp',
      duration: '2024 - Present',
      bullets: ['Spearheading cloud migration.']
    };

    const change = {
      id: 'exp_omnicorp_principal_architect',
      type: 'ADD',
      section: 'experience',
      label: 'New Career Position Detected',
      newVal: 'Principal Architect at OmniCorp',
      entry: newPosition,
      status: 'pending'
    };

    const { approvedProfile, resumeJson } = ProfileSync.applyApprovedChange(
      baseApproved,
      initialResume,
      change
    );

    // Verify approved profile received update
    assert.equal(approvedProfile.experienceEntries.length, 3);
    assert.equal(approvedProfile.experienceEntries[0].company, 'OmniCorp');

    // Verify structured resumeJson received update
    assert.equal(resumeJson.experience.length, 3);
    assert.equal(resumeJson.experience[0].title, 'Principal Architect');
    assert.equal(resumeJson.experience[0].company, 'OmniCorp');
  });

  it('supports editing a pending change before approving it', () => {
    const initialResume = {
      headline: baseApproved.headline,
      experience: [...baseApproved.experienceEntries]
    };

    const change = {
      id: 'field_headline',
      type: 'UPDATE',
      section: 'headline',
      label: 'Headline Changed',
      newVal: 'Staff Architect & AI Specialist',
      status: 'pending'
    };

    // User edits the proposed headline to a custom value
    const customUserEdit = 'VP of AI & Systems Architecture';

    const { approvedProfile, resumeJson } = ProfileSync.applyApprovedChange(
      baseApproved,
      initialResume,
      change,
      customUserEdit
    );

    assert.equal(approvedProfile.headline, 'VP of AI & Systems Architecture');
    assert.equal(resumeJson.headline, 'VP of AI & Systems Architecture');
  });

  it('supports rejecting changes and avoids repeatedly nagging unless source changes again', () => {
    const change = {
      id: 'field_headline',
      type: 'UPDATE',
      section: 'headline',
      label: 'Headline Changed',
      newVal: 'Looking for exciting new roles',
      status: 'pending'
    };

    // User rejects the change
    const dismissedMap = ProfileSync.recordDismissedChange({}, change);
    assert.ok(dismissedMap['field_headline'], 'Dismissed change hash should be recorded');

    // On subsequent profile visit with the same headline:
    const observedSame = {
      ...baseApproved,
      headline: 'Looking for exciting new roles'
    };
    const diffs1 = ProfileSync.computeProfileDiff(baseApproved, observedSame, {
      dismissedChanges: dismissedMap
    });
    assert.equal(diffs1.length, 0, 'Dismissed change should NOT be reported again while value remains unchanged');

    // If source headline changes to a NEW value:
    const observedNew = {
      ...baseApproved,
      headline: 'Distinguished Fellow at OpenTech'
    };
    const diffs2 = ProfileSync.computeProfileDiff(baseApproved, observedNew, {
      dismissedChanges: dismissedMap
    });
    assert.equal(diffs2.length, 1, 'New change must be reported if source updates to a new value');
    assert.equal(diffs2[0].newVal, 'Distinguished Fellow at OpenTech');
  });

  it('produces zero diffs on unchanged profiles (idempotency)', () => {
    const diffs = ProfileSync.computeProfileDiff(baseApproved, baseApproved, {
      sectionMeta: {
        experience: { status: 'extracted', confidence: 0.95 },
        education: { status: 'extracted', confidence: 0.90 }
      }
    });
    assert.equal(diffs.length, 0, 'Unchanged profile must produce zero diffs');
  });

  it('invalidates prospect generation cache when any of the 6 inputs change', async () => {
    const prospectFingerprint = 'p_hash_1111111111111111111111111111111111111111111111111111111111111111';
    const approvedFingerprint = 'u_hash_2222222222222222222222222222222222222222222222222222222222222222';
    const intent = 'Networking';
    const tone = 'Formal';
    const mode = 'free';
    const templateVersion = 'v3.1.0';

    const baseKey = await ProfileSync.generateGenerationCacheKey({
      prospectFingerprint,
      approvedFingerprint,
      intent,
      tone,
      mode,
      templateVersion
    });

    // 1. Prospect profile changed
    const keyChangedProspect = await ProfileSync.generateGenerationCacheKey({
      prospectFingerprint: 'p_hash_changed',
      approvedFingerprint,
      intent,
      tone,
      mode,
      templateVersion
    });
    assert.notEqual(baseKey, keyChangedProspect, 'Changing prospect profile must invalidate cache');

    // 2. User approved context version changed
    const keyChangedUser = await ProfileSync.generateGenerationCacheKey({
      prospectFingerprint,
      approvedFingerprint: 'u_hash_updated',
      intent,
      tone,
      mode,
      templateVersion
    });
    assert.notEqual(baseKey, keyChangedUser, 'Updating user context must invalidate cache');

    // 3. Intent changed
    const keyChangedIntent = await ProfileSync.generateGenerationCacheKey({
      prospectFingerprint,
      approvedFingerprint,
      intent: 'Job Opp',
      tone,
      mode,
      templateVersion
    });
    assert.notEqual(baseKey, keyChangedIntent, 'Changing intent must invalidate cache');

    // 4. Tone changed
    const keyChangedTone = await ProfileSync.generateGenerationCacheKey({
      prospectFingerprint,
      approvedFingerprint,
      intent,
      tone: 'Casual',
      mode,
      templateVersion
    });
    assert.notEqual(baseKey, keyChangedTone, 'Changing tone must invalidate cache');

    // 5. Engine mode changed
    const keyChangedMode = await ProfileSync.generateGenerationCacheKey({
      prospectFingerprint,
      approvedFingerprint,
      intent,
      tone,
      mode: 'claude',
      templateVersion
    });
    assert.notEqual(baseKey, keyChangedMode, 'Changing engine mode must invalidate cache');

    // 6. Template version changed
    const keyChangedTmpl = await ProfileSync.generateGenerationCacheKey({
      prospectFingerprint,
      approvedFingerprint,
      intent,
      tone,
      mode,
      templateVersion: 'v3.2.0'
    });
    assert.notEqual(baseKey, keyChangedTmpl, 'Changing template version must invalidate cache');
  });

  it('strictly rejects hiring advertisements and feed posts from being captured as bio/about diffs', async () => {
    const approved = {
      name: 'Vansh Kumar Singh',
      headline: 'Software Engineer',
      about: 'Full-stack developer building developer tools and web applications.',
      experience: []
    };

    const scrapedWithJobSpam = {
      name: 'Vansh Kumar Singh',
      headline: 'Software Engineer',
      about: "🚀 Kick-start Your Career in Artificial Intelligence! Are you a recent graduate passionate about AI and emerging technologies? Here’s an exciting opportunity to begin your career with ManpowerGroup (MPG)! We’re hiring AI Engineer - Freshers. 📍 Location: Bangalore / Chennai 🎓 Eligible Batches: 2024, 2025 & 2026 💰 Stipend: ₹50,000 per month 📅 Joining: January 2027 ⏳ Duration: 1-Year Internship Who can apply? - B.E./B.Tech graduates in AI, Data Science, CSE, IT, ECE or Data Analytics. - Minimum 70% throughout academics. - Good knowledge of AI/ML concepts. - Excellent communication skills. - AI/ML certifications are an added advantage. 🌟 If you're passionate about technology, eager to learn and ready to make an impact, this opportunity is for you! 📩 Interested candidates can share their updated resumes or connect with me. Know someone who fits? Tag them or share this opportunity! #Hiring #FreshersHiring #AIJobs #ArtificialIntelligence #MachineLearning #DataScience #BangaloreJobs #ChennaiJobs #ManpowerGroup #Experis",
      experience: []
    };

    const diffs = ProfileSync.computeProfileDiff(approved, scrapedWithJobSpam);
    const aboutDiff = diffs.find(d => d.section === 'about' || d.id === 'field_about' || d.id === 'bio-about');
    assert.equal(aboutDiff, undefined, 'Hiring announcement / feed post must NEVER produce a bio/about diff');
  });

  it('guarantees dismissed changes remain dismissed across syncs using canonical fingerprints', () => {
    const approved = {
      name: 'Elena Rostova',
      headline: 'Senior Cloud Engineer',
      about: 'Cloud and distributed systems engineer.',
      experienceEntries: [
        { title: 'Software Engineer', company: 'Google', duration: '2020 - 2023' }
      ],
      educationEntries: [
        { degree: 'B.S. Computer Science', institution: 'MIT' }
      ],
      skills: ['Go', 'Kubernetes']
    };

    const observed = {
      name: 'Elena Rostova',
      headline: 'Senior Cloud Engineer',
      about: 'Cloud and distributed systems engineer with 8+ years experience.',
      experienceEntries: [
        { title: 'Staff Engineer', company: 'Stripe', duration: '2023 - Present' },
        { title: 'Software Engineer', company: 'Google', duration: '2020 - 2023' }
      ],
      educationEntries: [
        { degree: 'M.S. Distributed Systems', institution: 'Stanford' },
        { degree: 'B.S. Computer Science', institution: 'MIT' }
      ],
      skills: ['Go', 'Kubernetes', 'Rust', 'Kafka']
    };

    // First diff pass
    const initialDiffs = ProfileSync.computeProfileDiff(approved, observed);
    assert.equal(initialDiffs.length >= 4, true);

    const expDiff = initialDiffs.find(d => d.section === 'experience' && d.type === 'ADD');
    const eduDiff = initialDiffs.find(d => d.section === 'education' && d.type === 'ADD');
    const skillsDiff = initialDiffs.find(d => d.section === 'skills' && d.type === 'ADD');
    const aboutDiff = initialDiffs.find(d => d.section === 'about' && d.type === 'UPDATE');

    assert.ok(expDiff, 'Expected experience ADD diff');
    assert.ok(eduDiff, 'Expected education ADD diff');
    assert.ok(skillsDiff, 'Expected skills ADD diff');
    assert.ok(aboutDiff, 'Expected about UPDATE diff');

    // User dismisses these proposed changes
    let dismissedMap = {};
    dismissedMap = ProfileSync.recordDismissedChange(dismissedMap, expDiff);
    dismissedMap = ProfileSync.recordDismissedChange(dismissedMap, eduDiff);
    dismissedMap = ProfileSync.recordDismissedChange(dismissedMap, skillsDiff);
    dismissedMap = ProfileSync.recordDismissedChange(dismissedMap, aboutDiff);

    // Second diff pass with dismissedChanges passed
    const subsequentDiffs = ProfileSync.computeProfileDiff(approved, observed, { dismissedChanges: dismissedMap });
    assert.equal(subsequentDiffs.length, 0, 'Dismissed structured changes must remain dismissed on subsequent syncs');

    // If source genuinely changes (e.g. title changes to Principal Engineer), change reappears
    const modifiedObserved = JSON.parse(JSON.stringify(observed));
    modifiedObserved.experienceEntries[0].title = 'Principal Engineer';

    const modifiedDiffs = ProfileSync.computeProfileDiff(approved, modifiedObserved, { dismissedChanges: dismissedMap });
    const modifiedExpDiff = modifiedDiffs.find(d => d.section === 'experience' && d.type === 'ADD');
    assert.ok(modifiedExpDiff, 'Genuinely modified experience MUST reappear even after previous dismissal');
    assert.match(modifiedExpDiff.newVal, /Principal Engineer/);
  });

  it('guarantees approved experience UPDATE modifies BOTH resumeJson and approvedProfile consistently', () => {
    const currentApproved = {
      name: 'Alex Turner',
      headline: 'Tech Lead',
      about: 'Building payment networks.',
      experienceEntries: [
        { title: 'Tech Lead', company: 'Acme Corp', duration: '2021 - 2023' }
      ],
      educationEntries: [],
      skills: ['Java']
    };

    const currentResume = {
      name: 'Alex Turner',
      experience: [
        { title: 'Tech Lead', company: 'Acme Corp', duration: '2021 - 2023' }
      ]
    };

    const updateDiff = {
      id: 'upd_exp_acme_corp_tech_lead',
      type: 'UPDATE',
      section: 'experience',
      label: 'Updated Position Duration: Acme Corp',
      oldVal: '2021 - 2023',
      newVal: '2021 - Present',
      entry: { title: 'Tech Lead', company: 'Acme Corp', duration: '2021 - Present' },
      status: 'pending'
    };

    const { approvedProfile, resumeJson } = ProfileSync.applyApprovedChange(
      currentApproved,
      currentResume,
      updateDiff
    );

    // Verify dual-representation persistence
    assert.equal(resumeJson.experience[0].duration, '2021 - Present');
    assert.equal(approvedProfile.experienceEntries[0].duration, '2021 - Present');

    // Subsequent sync against observed profile with 2021 - Present produces 0 diffs (no duplicate nagging)
    const observedProfile = {
      name: 'Alex Turner',
      headline: 'Tech Lead',
      about: 'Building payment networks.',
      experienceEntries: [
        { title: 'Tech Lead', company: 'Acme Corp', duration: '2021 - Present' }
      ]
    };

    const nextDiffs = ProfileSync.computeProfileDiff(approvedProfile, observedProfile);
    assert.equal(nextDiffs.length, 0, 'Subsequent sync after approved update must produce zero diffs');
  });

  it('guarantees edited values (customNewVal) are applied to structured entities in both representations', () => {
    const currentApproved = {
      name: 'Sarah Connor',
      experienceEntries: [
        { title: 'Security Engineer', company: 'Cyberdyne', duration: '2019 - 2022' }
      ],
      educationEntries: [],
      skills: ['Python']
    };
    const currentResume = {
      experience: [
        { title: 'Security Engineer', company: 'Cyberdyne', duration: '2019 - 2022' }
      ],
      education: [],
      skills: ['Python']
    };

    // 1. User edits an ADD experience entry
    const addChange = {
      id: 'exp_skynet_lead',
      type: 'ADD',
      section: 'experience',
      newVal: 'Lead Researcher at Skynet Labs (2022 - Present)',
      entry: { title: 'Lead Researcher', company: 'Skynet Labs', duration: '2022 - Present' }
    };
    const customExpVal = 'Senior Systems Architect at Skynet Enterprise (2022 - 2025)';

    const res1 = ProfileSync.applyApprovedChange(currentApproved, currentResume, addChange, customExpVal);
    assert.equal(res1.resumeJson.experience[0].title, 'Senior Systems Architect');
    assert.equal(res1.resumeJson.experience[0].company, 'Skynet Enterprise');
    assert.equal(res1.resumeJson.experience[0].duration, '2022 - 2025');
    assert.equal(res1.approvedProfile.experienceEntries[0].title, 'Senior Systems Architect');
    assert.equal(res1.approvedProfile.experienceEntries[0].company, 'Skynet Enterprise');

    // 2. User edits an ADD skills entry
    const skillsChange = {
      id: 'skills_add_1',
      type: 'ADD',
      section: 'skills',
      newVal: 'Rust, C++, Go',
      skills: ['Rust', 'C++', 'Go']
    };
    const customSkillsVal = 'Rust, TypeScript, Cloudflare Workers';
    const res2 = ProfileSync.applyApprovedChange(res1.approvedProfile, res1.resumeJson, skillsChange, customSkillsVal);

    assert.ok(res2.resumeJson.skills.includes('TypeScript'));
    assert.ok(res2.resumeJson.skills.includes('Cloudflare Workers'));
    assert.ok(res2.approvedProfile.skills.includes('TypeScript'));
  });

  it('proposes initial ADD changes on empty profile without substituting bio for headline', () => {
    const emptyApproved = {};
    const observedProfile = {
      name: 'David Miller',
      headline: 'Founding Engineer at StartupX',
      about: 'Passionate about building scalable real-time systems.'
    };

    const diffs = ProfileSync.computeProfileDiff(emptyApproved, observedProfile);
    assert.equal(diffs.length, 3);

    const headlineDiff = diffs.find(d => d.section === 'headline');
    const nameDiff = diffs.find(d => d.section === 'name');
    const aboutDiff = diffs.find(d => d.section === 'about');

    assert.ok(headlineDiff && headlineDiff.type === 'ADD');
    assert.equal(headlineDiff.newVal, 'Founding Engineer at StartupX');
    assert.notEqual(headlineDiff.newVal, observedProfile.about, 'Headline diff must never use bio');

    assert.ok(nameDiff && nameDiff.type === 'ADD');
    assert.equal(nameDiff.newVal, 'David Miller');

    assert.ok(aboutDiff && aboutDiff.type === 'ADD');
    assert.match(aboutDiff.newVal, /Passionate about building/);
  });

  it('matches company names conservatively without false positives or duplicates', () => {
    assert.equal(ProfileSync.areCompaniesMatching('Emitrr Technologies', 'Emitrr'), true);
    assert.equal(ProfileSync.areCompaniesMatching('Emitrr', 'Emitrr Inc.'), true);
    assert.equal(ProfileSync.areCompaniesMatching('Google LLC', 'Google'), true);
    assert.equal(ProfileSync.areCompaniesMatching('Amazon Web Services, Inc.', 'Amazon Web Services'), true);

    // Unrelated companies must not match
    assert.equal(ProfileSync.areCompaniesMatching('Apple', 'Pineapple Software'), false);
    assert.equal(ProfileSync.areCompaniesMatching('Stripe', 'Square'), false);
    assert.equal(ProfileSync.areCompaniesMatching('Microsoft', 'MicroStrategy'), false);
  });

  it('preserves legitimate professional bios containing emojis while filtering spam', () => {
    const legitimateBio = 'Building distributed backend systems at scale 🚀 | Open-source enthusiast | Ex-Amazon';
    assert.equal(ProfileSync.isFeedPostOrSpam(legitimateBio), false, 'Legitimate bio with rocket emoji must NOT be classified as spam');

    const hiringSpam = 'We are hiring! 📍 Location: NYC 💰 Stipend: $5000/mo #hiring #jobalert';
    assert.equal(ProfileSync.isFeedPostOrSpam(hiringSpam), true, 'Job advertisement blast must be classified as spam');
  });

  it('proposes confirmed deletion when entire collection is removed with high confidence, but never on failed extraction', () => {
    const approved = {
      experienceEntries: [
        { title: 'Software Engineer', company: 'Apple', duration: '2020 - 2022', source: 'linkedin' },
        { title: 'Senior Engineer', company: 'Netflix', duration: '2022 - 2024', source: 'linkedin' }
      ]
    };

    // Case 1: Extraction succeeded with confidence >= 0.8 and 0 entries found (confirmed removal)
    const confirmedEmpty = { experienceEntries: [] };
    const diffsConfirmed = ProfileSync.computeProfileDiff(approved, confirmedEmpty, {
      sectionMeta: { experience: { status: 'extracted', confidence: 0.95 } }
    });
    assert.equal(diffsConfirmed.length, 2, 'Confirmed empty experience section must propose deletion of removed roles');
    assert.equal(diffsConfirmed[0].type, 'DELETE');
    assert.equal(diffsConfirmed[1].type, 'DELETE');

    // Case 2: Extraction failed or low confidence (< 0.8)
    const failedScrape = { experienceEntries: [] };
    const diffsFailed = ProfileSync.computeProfileDiff(approved, failedScrape, {
      sectionMeta: { experience: { status: 'failed', confidence: 0.2 } }
    });
    assert.equal(diffsFailed.length, 0, 'Failed extraction must NEVER propose deletion');
  });

  it('suppresses skills DELETE when skills extraction completeness cannot be established, but allows ADD', () => {
    const approved = {
      skills: [
        { name: 'Python', source: 'linkedin' },
        { name: 'Docker', source: 'linkedin' },
        { name: 'Kubernetes', source: 'resume' },
        'Go'
      ]
    };
    const observedPartial = {
      skills: ['Python', 'Rust']
    };

    const diffsPartial = ProfileSync.computeProfileDiff(approved, observedPartial, {
      sectionMeta: { skills: { status: 'extracted', confidence: 0.75, isComplete: false } }
    });
    const addSkill = diffsPartial.find(d => d.section === 'skills' && d.type === 'ADD');
    const delSkill = diffsPartial.find(d => d.section === 'skills' && d.type === 'DELETE');
    assert.ok(addSkill, 'Should detect new skill ADD even in partial scrape');
    assert.equal(delSkill, undefined, 'Must suppress skills DELETE when isComplete is false');

    const diffsComplete = ProfileSync.computeProfileDiff(approved, observedPartial, {
      sectionMeta: { skills: { status: 'extracted', confidence: 0.90, isComplete: true } }
    });
    const delSkillComplete = diffsComplete.find(d => d.section === 'skills' && d.type === 'DELETE');
    assert.ok(delSkillComplete, 'Should detect skills DELETE when extraction is certified complete');
    assert.equal(delSkillComplete.skills.length, 1);
    assert.equal(delSkillComplete.skills[0].name, 'Docker');

    // Untracked plain string skills lack individual provenance and are strictly protected against deletion
    const stringSkillsApproved = { skills: ['Python', 'Docker', 'Kubernetes'] };
    const diffsStrings = ProfileSync.computeProfileDiff(stringSkillsApproved, observedPartial, {
      sectionMeta: { skills: { status: 'extracted', confidence: 0.95, isComplete: true } }
    });
    const delStringSkill = diffsStrings.find(d => d.section === 'skills' && d.type === 'DELETE');
    assert.equal(delStringSkill, undefined, 'Must NOT propose deletion for skills lacking reliable individual provenance');
  });

  it('correctly detects Education UPDATE when scraper produces string entries and updates both representations', () => {
    const approved = {
      educationEntries: [
        { institution: 'Stanford University', degree: 'B.S. Computer Science' }
      ]
    };
    const resume = {
      education: [
        { institution: 'Stanford University', degree: 'B.S. Computer Science' }
      ]
    };
    const observed = {
      educationEntries: [
        'Stanford University - M.S. Computer Science'
      ]
    };

    const diffs = ProfileSync.computeProfileDiff(approved, observed, {
      sectionMeta: { education: { status: 'extracted', confidence: 0.9, isComplete: true } }
    });

    const upd = diffs.find(d => d.section === 'education' && d.type === 'UPDATE');
    const add = diffs.find(d => d.section === 'education' && d.type === 'ADD');
    const del = diffs.find(d => d.section === 'education' && d.type === 'DELETE');

    assert.ok(upd, 'Should generate an UPDATE for changed degree at same institution');
    assert.equal(add, undefined, 'Must NOT generate ADD when matching institution');
    assert.equal(del, undefined, 'Must NOT generate DELETE when matching institution');

    const result = ProfileSync.applyApprovedChange(approved, resume, upd);
    assert.equal(result.resumeJson.education[0].degree, 'M.S. Computer Science');
    assert.equal(result.approvedProfile.educationEntries[0].degree, 'M.S. Computer Science');
  });

  it('detects experience UPDATE when job title changes at the same company and preserves seniority words', () => {
    assert.match(ProfileSync.normalizeTitle('Principal Software Engineer'), /principal/);
    assert.match(ProfileSync.normalizeTitle('Lead Frontend Architect'), /lead/);
    assert.match(ProfileSync.normalizeTitle('Staff Infrastructure Engineer'), /staff/);

    const approved = {
      experienceEntries: [
        { title: 'Software Engineer', company: 'Stripe', duration: '2020 - 2022' },
        { title: 'Systems Analyst', company: 'Oracle', duration: '2018 - 2020' }
      ]
    };
    const resume = {
      experience: [
        { title: 'Software Engineer', company: 'Stripe', duration: '2020 - 2022' },
        { title: 'Systems Analyst', company: 'Oracle', duration: '2018 - 2020' }
      ]
    };

    const observed = {
      experienceEntries: [
        { title: 'Lead Software Engineer', company: 'Stripe', duration: '2020 - Present' },
        { title: 'Systems Analyst', company: 'Oracle', duration: '2018 - 2020' }
      ]
    };

    const diffs = ProfileSync.computeProfileDiff(approved, observed, {
      sectionMeta: { experience: { status: 'extracted', confidence: 0.95, isComplete: true } }
    });

    const upd = diffs.find(d => d.section === 'experience' && d.type === 'UPDATE');
    const add = diffs.find(d => d.section === 'experience' && d.type === 'ADD');
    const del = diffs.find(d => d.section === 'experience' && d.type === 'DELETE');

    assert.ok(upd, 'Should generate an UPDATE when title changes at the same company');
    assert.equal(add, undefined, 'Must NOT generate an ADD for title change at same company');
    assert.equal(del, undefined, 'Must NOT generate a DELETE for title change at same company');

    const res = ProfileSync.applyApprovedChange(approved, resume, upd);
    assert.equal(res.resumeJson.experience[0].title, 'Lead Software Engineer');
    assert.equal(res.resumeJson.experience[0].duration, '2020 - Present');
    assert.equal(res.approvedProfile.experienceEntries[0].title, 'Lead Software Engineer');
    assert.equal(res.approvedProfile.experienceEntries[0].duration, '2020 - Present');
    assert.equal(res.resumeJson.experience.length, 2);
    assert.equal(res.resumeJson.experience[1].company, 'Oracle');
  });

  it('does NOT automatically merge two distinct positions at the same company when dates are missing', () => {
    const approved = {
      experienceEntries: [
        { title: 'Software Engineer', company: 'Google', duration: '' }
      ]
    };
    const observed = {
      experienceEntries: [
        { title: 'Product Manager', company: 'Google', duration: '' }
      ]
    };

    const diffs = ProfileSync.computeProfileDiff(approved, observed, {
      sectionMeta: { experience: { status: 'extracted', confidence: 0.95, isComplete: true } }
    });

    const upd = diffs.find(d => d.section === 'experience' && d.type === 'UPDATE');
    const add = diffs.find(d => d.section === 'experience' && d.type === 'ADD');

    assert.equal(upd, undefined, 'Must NOT merge distinct roles with missing dates as an UPDATE');
    assert.ok(add, 'Different role without date evidence must be treated as an ADD');
    assert.match(add.newVal, /Product Manager at Google/);
  });

  it('detects education degree addition when the old value is empty and updates both representations', () => {
    // 1. Structured object representation with empty degree
    const approvedObj = {
      educationEntries: [
        { institution: 'Harvard University', degree: '' }
      ]
    };
    const resumeObj = {
      education: [
        { institution: 'Harvard University', degree: '' }
      ]
    };
    const observedScraper = {
      educationEntries: [
        'Harvard University - B.A. Economics'
      ]
    };

    const diffs = ProfileSync.computeProfileDiff(approvedObj, observedScraper, {
      sectionMeta: { education: { status: 'extracted', confidence: 0.90, isComplete: true } }
    });

    const upd = diffs.find(d => d.section === 'education' && d.type === 'UPDATE');
    const add = diffs.find(d => d.section === 'education' && d.type === 'ADD');
    assert.ok(upd, 'Should produce an UPDATE when an empty degree becomes populated');
    assert.equal(add, undefined, 'Must not produce an ADD when the institution already exists');
    assert.match(upd.label, /Added Degree: Harvard University/);
    assert.equal(upd.newVal, 'B.A. Economics at Harvard University');

    // Applying approved update synchronizes both representations
    const res = ProfileSync.applyApprovedChange(approvedObj, resumeObj, upd);
    assert.equal(res.resumeJson.education[0].degree, 'B.A. Economics');
    assert.equal(res.approvedProfile.educationEntries[0].degree, 'B.A. Economics');

    // 2. String representation in approved profile without degree: "Harvard University"
    const approvedStr = {
      educationEntries: [
        'Harvard University'
      ]
    };
    const diffsStr = ProfileSync.computeProfileDiff(approvedStr, observedScraper, {
      sectionMeta: { education: { status: 'extracted', confidence: 0.90, isComplete: true } }
    });
    const updStr = diffsStr.find(d => d.section === 'education' && d.type === 'UPDATE');
    assert.ok(updStr, 'Should produce an UPDATE when old string education lacked a degree');

    const resStr = ProfileSync.applyApprovedChange(approvedStr, resumeObj, updStr);
    assert.equal(resStr.resumeJson.education[0].degree, 'B.A. Economics');
    assert.equal(resStr.approvedProfile.educationEntries[0], 'Harvard University - B.A. Economics');

    // 3. Unchanged or equally empty degrees must NOT produce diffs
    const diffsNoChange = ProfileSync.computeProfileDiff(resStr.approvedProfile, observedScraper, {
      sectionMeta: { education: { status: 'extracted', confidence: 0.90, isComplete: true } }
    });
    assert.equal(diffsNoChange.length, 0, 'Unchanged degree must produce zero diffs');
  });

  it('properly checks hasMeaningfulDurationEvidence to require non-empty dates and positive continuity', () => {
    // Missing dates must return false
    assert.equal(ProfileSync.hasMeaningfulDurationEvidence('', ''), false);
    assert.equal(ProfileSync.hasMeaningfulDurationEvidence('2020 - 2022', ''), false);
    assert.equal(ProfileSync.hasMeaningfulDurationEvidence('', '2020 - Present'), false);
    assert.equal(ProfileSync.hasMeaningfulDurationEvidence(null, undefined), false);

    // Explicit disjoint years must return false
    assert.equal(ProfileSync.hasMeaningfulDurationEvidence('2015 - 2017', '2021 - 2023'), false);

    // Overlapping or shared years must return true
    assert.equal(ProfileSync.hasMeaningfulDurationEvidence('2020 - 2022', '2020 - Present'), true);
    assert.equal(ProfileSync.hasMeaningfulDurationEvidence('Jan 2021 - Present', 'Jan 2021 - Present'), true);
    assert.equal(ProfileSync.hasMeaningfulDurationEvidence('Present', 'Current'), true);
  });

  describe('v26 Profile Sync Durations, Title Matching & Data Integrity', () => {
    it('areDurationsEqual correctly ignores tenure suffixes and extracts date ranges', () => {
      assert.equal(ProfileSync.areDurationsEqual('Jan 2020 - Present', 'Jan 2020 - Present · 5 yrs 9 mos'), true);
      assert.equal(ProfileSync.areDurationsEqual('2021 - 2023', '2021 - 2023 · 2 yrs'), true);
      assert.equal(ProfileSync.areDurationsEqual('2019 - 2020', '2021 - 2023'), false);
      assert.equal(ProfileSync.areDurationsEqual('', null), true);
    });

    it('areTitlesMatching preserves seniority modifiers and distinguishes promotions', () => {
      // Promotions must NOT match as identical roles
      assert.equal(ProfileSync.areTitlesMatching('Software Engineer', 'Senior Software Engineer'), false);
      assert.equal(ProfileSync.areTitlesMatching('Associate Director', 'Director'), false);
      assert.equal(ProfileSync.areTitlesMatching('Junior Developer', 'Lead Developer'), false);

      // Short acronyms AI and ML must be preserved and distinguished
      assert.equal(ProfileSync.areTitlesMatching('AI Engineer', 'ML Engineer'), false);
      assert.equal(ProfileSync.areTitlesMatching('AI Engineer', 'AI Engineer'), true);
      assert.equal(ProfileSync.areTitlesMatching('VP of Engineering', 'Director of Engineering'), false);

      // Common title synonyms should match
      assert.equal(ProfileSync.areTitlesMatching('Sr. Software Engineer', 'Senior Software Engineer'), true);
      assert.equal(ProfileSync.areTitlesMatching('VP of Product', 'Vice President of Product'), true);
      assert.equal(ProfileSync.areTitlesMatching('Frontend Dev', 'Front End Engineer'), true);
    });

    it('buildNonEmptyPatch preserves existing graduation year on education update', () => {
      const existing = { institution: 'Stanford University', degree: 'B.S. CS', year: '2024' };
      const incoming = { institution: 'Stanford University', degree: 'Bachelor of Science in Computer Science', year: '' };

      const patch = ProfileSync.buildNonEmptyPatch(existing, incoming);
      assert.equal(patch.degree, 'Bachelor of Science in Computer Science');
      assert.equal(patch.year, '2024', 'Graduation year must be preserved if incoming is blank');
    });

    it('findBestExperienceIndex isolates single target without deleting sibling roles at same company', () => {
      const existingEntries = [
        { title: 'Software Engineer', company: 'Google', duration: '2020 - 2022' },
        { title: 'Senior Software Engineer', company: 'Google', duration: '2022 - Present' },
        { title: 'Staff Engineer', company: 'Google', duration: '2024 - Present' }
      ];

      const idx = ProfileSync.findBestExperienceIndex(existingEntries, {
        title: 'Senior Software Engineer',
        company: 'Google',
        duration: '2022 - Present'
      });
      assert.equal(idx, 1, 'Must find exact match at index 1');

      // Applying DELETE only removes that single role
      const approved = { experienceEntries: [...existingEntries] };
      const deleteDiff = {
        section: 'experience',
        type: 'DELETE',
        targetIndex: 1,
        entry: existingEntries[1],
        oldVal: existingEntries[1]
      };

      const result = ProfileSync.applyApprovedChange(approved, { experience: [...existingEntries] }, deleteDiff);
      assert.equal(result.approvedProfile.experienceEntries.length, 2);
      assert.equal(result.approvedProfile.experienceEntries[0].title, 'Software Engineer');
      assert.equal(result.approvedProfile.experienceEntries[1].title, 'Staff Engineer');
    });

    it('protects resume-sourced entries from LinkedIn auto-deletion diffs', () => {
      const approved = {
        experienceEntries: [
          { title: 'Research Assistant', company: 'MIT Media Lab', duration: '2019 - 2020', source: 'resume' },
          { title: 'Software Engineer', company: 'Acme Corp', duration: '2020 - Present', source: 'linkedin' }
        ]
      };

      // LinkedIn scraper only observed Acme Corp
      const observed = {
        experienceEntries: [
          { title: 'Software Engineer', company: 'Acme Corp', duration: '2020 - Present' }
        ]
      };

      const diffs = ProfileSync.computeProfileDiff(approved, observed, {
        sectionMeta: { experience: { status: 'extracted', confidence: 0.95, isComplete: true } }
      });

      const deleteDiffs = diffs.filter(d => d.section === 'experience' && d.action === 'DELETE');
      assert.equal(deleteDiffs.length, 0, 'Resume-sourced entries must NEVER be proposed for deletion');
    });
  });

  describe('v29 Approval Atomicity, Provenance & Target Resolution Suite', () => {
    it('applyApprovedChange rejects UPDATE with TARGET_MISSING when target cannot be resolved and leaves data untouched', () => {
      const approved = {
        experienceEntries: [
          { title: 'Software Engineer', company: 'Acme Corp', duration: '2020 - 2022', source: 'linkedin' }
        ]
      };
      const resume = {
        experience: [
          { title: 'Software Engineer', company: 'Acme Corp', duration: '2020 - 2022' }
        ]
      };

      const diff = {
        id: 'diff-missing',
        section: 'experience',
        action: 'UPDATE',
        type: 'UPDATE',
        targetIndex: 99,
        targetEntry: { title: 'Staff Architect', company: 'NonExistent Corp' },
        entry: { title: 'Principal Architect', company: 'NonExistent Corp', duration: '2023 - Present' },
        newVal: 'Principal Architect at NonExistent Corp'
      };

      const result = ProfileSync.applyApprovedChange(approved, resume, diff);
      assert.equal(result.success, false);
      assert.equal(result.applied, false);
      assert.equal(result.errorCode, 'TARGET_MISSING');
      // Must not mutate or unshift at index 0
      assert.equal(result.approvedProfile.experienceEntries.length, 1);
      assert.equal(result.approvedProfile.experienceEntries[0].title, 'Software Engineer');
      assert.equal(result.resumeJson.experience.length, 1);
      assert.equal(result.resumeJson.experience[0].title, 'Software Engineer');
    });

    it('applyApprovedChange rejects UPDATE with TARGET_AMBIGUOUS when multiple indistinguishable roles match', () => {
      const approved = {
        experienceEntries: [
          { title: 'Consultant', company: 'Deloitte', duration: '' },
          { title: 'Consultant', company: 'Deloitte', duration: '' }
        ]
      };
      const resume = {
        experience: [
          { title: 'Consultant', company: 'Deloitte', duration: '' },
          { title: 'Consultant', company: 'Deloitte', duration: '' }
        ]
      };

      const diff = {
        id: 'diff-ambiguous',
        section: 'experience',
        action: 'UPDATE',
        type: 'UPDATE',
        targetIndex: 0,
        targetEntry: { title: 'Consultant', company: 'Deloitte', duration: '' },
        entry: { title: 'Senior Consultant', company: 'Deloitte', duration: '2022 - 2024' }
      };

      const result = ProfileSync.applyApprovedChange(approved, resume, diff);
      assert.equal(result.success, false);
      assert.equal(result.applied, false);
      assert.equal(result.errorCode, 'TARGET_AMBIGUOUS');
      // Neither entry is mutated
      assert.equal(result.approvedProfile.experienceEntries[0].title, 'Consultant');
      assert.equal(result.approvedProfile.experienceEntries[1].title, 'Consultant');
    });

    it('findBestExperienceIndex successfully disambiguates same company and title using duration', () => {
      const list = [
        { title: 'Software Engineer', company: 'Meta', duration: 'Jan 2019 - Dec 2020' },
        { title: 'Software Engineer', company: 'Meta', duration: 'Jan 2021 - Present' }
      ];

      const matchIdx = ProfileSync.findBestExperienceIndex(list, {
        title: 'Software Engineer',
        company: 'Meta',
        duration: 'Jan 2021 - Present'
      });
      assert.equal(matchIdx, 1, 'Must disambiguate by matching duration');
    });

    it('applyApprovedChange rejects DELETE when target entry is missing from resume representation', () => {
      const approved = {
        experienceEntries: [
          { title: 'Designer', company: 'Figma', duration: '2021 - 2023', source: 'linkedin' }
        ]
      };
      // Target does not exist in resume
      const resume = {
        experience: []
      };

      const diff = {
        id: 'diff-del-missing',
        section: 'experience',
        action: 'DELETE',
        type: 'DELETE',
        targetIndex: 0,
        targetEntry: { title: 'Designer', company: 'Figma', duration: '2021 - 2023' }
      };

      const result = ProfileSync.applyApprovedChange(approved, resume, diff);
      assert.equal(result.success, false);
      assert.equal(result.applied, false);
      assert.equal(result.errorCode, 'TARGET_MISSING');
      // Atomicity: approvedProfile was NOT modified either
      assert.equal(result.approvedProfile.experienceEntries.length, 1);
    });

    it('applyApprovedChange ADD prevents duplicate insertions if identical entry already exists', () => {
      const approved = {
        experienceEntries: [
          { title: 'Lead Engineer', company: 'Stripe', duration: '2021 - Present' }
        ]
      };
      const resume = {
        experience: [
          { title: 'Lead Engineer', company: 'Stripe', duration: '2021 - Present' }
        ]
      };

      const diff = {
        id: 'diff-add-dup',
        section: 'experience',
        action: 'ADD',
        type: 'ADD',
        entry: { title: 'Lead Engineer', company: 'Stripe', duration: '2021 - Present' }
      };

      const result = ProfileSync.applyApprovedChange(approved, resume, diff);
      assert.equal(result.success, false);
      assert.equal(result.errorCode, 'ALREADY_EXISTS');
      assert.equal(result.approvedProfile.experienceEntries.length, 1);
      assert.equal(result.resumeJson.experience.length, 1);
    });

    it('computeProfileDiff strictly protects unprovenanced (missing source / resume / manual) entries from deletion', () => {
      const approved = {
        experienceEntries: [
          { title: 'Founder', company: 'Stealth Startup', duration: '2018 - 2020' }, // missing source
          { title: 'Advisor', company: 'Angel Fund', duration: '2020 - Present', source: 'manual' }, // manual source
          { title: 'Intern', company: 'Old Co', duration: '2017 - 2018', source: 'resume' }, // resume source
          { title: 'Engineer', company: 'Current Co', duration: '2021 - Present', source: 'linkedin' } // linkedin source
        ],
        skills: ['JavaScript', 'System Architecture', 'Go']
      };

      // LinkedIn only observed 'Current Co' and skill 'Go'
      const observed = {
        experienceEntries: [
          { title: 'Engineer', company: 'Current Co', duration: '2021 - Present' }
        ],
        skills: ['Go']
      };

      const diffs = ProfileSync.computeProfileDiff(approved, observed, {
        sectionMeta: {
          experience: { status: 'extracted', confidence: 0.95, isComplete: true },
          skills: { status: 'extracted', confidence: 0.95, isComplete: true }
        }
      });

      const expDeletes = diffs.filter(d => d.section === 'experience' && d.action === 'DELETE');
      // None of the 3 non-linkedin roles should be deleted
      assert.equal(expDeletes.length, 0, 'Non-linkedin entries must never be proposed for DELETE');

      const skillDeletes = diffs.filter(d => d.section === 'skills' && d.action === 'DELETE');
      // Skills lacking individual linkedin provenance should be protected
      assert.equal(skillDeletes.length, 0, 'Untracked string skills must not be proposed for DELETE');
    });

    it('applyAllApprovedChanges returns structured batch result and keeps failed changes intact', () => {
      const approved = {
        experienceEntries: [
          { title: 'Backend Dev', company: 'Shopify', duration: '2020 - Present', source: 'linkedin' }
        ]
      };
      const resume = {
        experience: [
          { title: 'Backend Dev', company: 'Shopify', duration: '2020 - Present' }
        ]
      };

      const diffs = [
        {
          id: 'diff-valid-upd',
          section: 'experience',
          action: 'UPDATE',
          targetIndex: 0,
          targetEntry: { title: 'Backend Dev', company: 'Shopify', duration: '2020 - Present' },
          entry: { title: 'Senior Backend Dev', company: 'Shopify', duration: '2020 - Present' },
          newVal: 'Senior Backend Dev at Shopify'
        },
        {
          id: 'diff-invalid-missing',
          section: 'experience',
          action: 'UPDATE',
          targetIndex: 99,
          targetEntry: { title: 'Missing Role', company: 'Ghost' },
          entry: { title: 'New Role', company: 'Ghost' },
          newVal: 'New Role at Ghost'
        }
      ];

      const res = ProfileSync.applyAllApprovedChanges(approved, resume, diffs);
      assert.equal(res.appliedCount, 1);
      assert.equal(res.appliedChangeIds.length, 1);
      assert.equal(res.appliedChangeIds[0], 'diff-valid-upd');
      assert.equal(res.failedChanges.length, 1);
      assert.equal(res.failedChanges[0].diff.id, 'diff-invalid-missing');
      assert.equal(res.failedChanges[0].result.errorCode, 'TARGET_MISSING');
      // Valid was applied
      assert.equal(res.approvedProfile.experienceEntries[0].title, 'Senior Backend Dev');
      assert.equal(res.resumeJson.experience[0].title, 'Senior Backend Dev');
    });

    it('extracts vanity handles and strictly validates own profile match vs stranger profiles', () => {
      // 1. extractLinkedInHandle
      assert.equal(ProfileSync.extractLinkedInHandle('https://www.linkedin.com/in/vansh-kumar/'), 'vansh-kumar');
      assert.equal(ProfileSync.extractLinkedInHandle('https://linkedin.com/in/vansh-kumar'), 'vansh-kumar');
      assert.equal(ProfileSync.extractLinkedInHandle('http://linkedin.com/in/vansh-kumar?miniProfileUrn=urn'), 'vansh-kumar');
      assert.equal(ProfileSync.extractLinkedInHandle('https://linkedin.com/in/jane-doe-123/recent-activity/'), 'jane-doe-123');
      assert.equal(ProfileSync.extractLinkedInHandle(''), '');
      assert.equal(ProfileSync.extractLinkedInHandle(null), '');
      assert.equal(ProfileSync.extractLinkedInHandle('https://google.com'), '');

      // 2. isOwnProfileMatch: matching handles
      const myProfile = {
        name: 'Vansh Kumar',
        profileUrl: 'https://www.linkedin.com/in/vanshkumar/'
      };
      const savedUrl = 'https://www.linkedin.com/in/vanshkumar';
      assert.equal(ProfileSync.isOwnProfileMatch(myProfile, savedUrl), true, 'Matching handles must pass');

      // 3. isOwnProfileMatch: conflicting stranger profile
      const strangerProfile = {
        name: 'Alice Stranger',
        profileUrl: 'https://www.linkedin.com/in/alicesmith/'
      };
      assert.equal(ProfileSync.isOwnProfileMatch(strangerProfile, savedUrl), false, 'Conflicting handles must be rejected');

      // 4. isOwnProfileMatch: saved URL empty, but DOM indicates own profile
      const ownProfileDom = {
        name: 'Vansh Kumar',
        profileUrl: 'https://www.linkedin.com/in/vanshkumar/',
        isOwnProfile: true
      };
      assert.equal(ProfileSync.isOwnProfileMatch(ownProfileDom, ''), true, 'isOwnProfile DOM indicator must pass when savedUrl empty');

      // 5. isOwnProfileMatch: saved URL empty, connectionStatus is self
      const ownProfileSelf = {
        name: 'Vansh Kumar',
        profileUrl: 'https://www.linkedin.com/in/vanshkumar/',
        connectionStatus: 'self'
      };
      assert.equal(ProfileSync.isOwnProfileMatch(ownProfileSelf, ''), true, 'connectionStatus=self must pass when savedUrl empty');

      // 6. isOwnProfileMatch: saved URL empty, but prospect has stranger connection status
      const strangerProspect = {
        name: 'Bob Prospect',
        profileUrl: 'https://www.linkedin.com/in/bobprospect/',
        isOwnProfile: false,
        connectionStatus: '1st'
      };
      assert.equal(ProfileSync.isOwnProfileMatch(strangerProspect, ''), false, 'Stranger prospect must be rejected when savedUrl empty');

      // 7. isOwnProfileMatch: null / invalid profile
      assert.equal(ProfileSync.isOwnProfileMatch(null, savedUrl), false);
      assert.equal(ProfileSync.isOwnProfileMatch(undefined, savedUrl), false);
    });
  });

});
