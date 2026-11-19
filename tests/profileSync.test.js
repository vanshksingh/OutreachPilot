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
        bullets: ['Led cloud transformation across 5 regions.']
      },
      {
        title: 'Systems Engineer',
        company: 'Skynet Solutions',
        duration: 'Mar 2018 - Dec 2020',
        bullets: ['Maintained high-availability telemetry pipelines.']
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

});
