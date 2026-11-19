'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const PdfParser = require('../utils/pdfParser.js');

describe('PDF Parser & Resume Structuring Test Suite', () => {

  it('correctly structures conventional single-column resume text', () => {
    const resumeText = `Marcus Vance
Senior Backend Engineer
marcus.vance@example.com | (415) 555-0199 | linkedin.com/in/marcusvance

PROFESSIONAL SUMMARY
Results-driven backend engineer with 8+ years building resilient microservices in Go and Python.

WORK EXPERIENCE
Lead Infrastructure Engineer at Datadog
January 2021 - Present
• Designed distributed rate-limiting pipeline handling 500k RPS with sub-millisecond p99.
• Spearheaded migration from legacy monolith to Kubernetes clusters.

Senior Software Engineer at Square
June 2017 - December 2020
• Developed core payments settlement service processing $2B in monthly volume.
• Mentored 6 junior and mid-level engineers.

EDUCATION
B.S. in Computer Science - University of Washington
2013 - 2017

SKILLS
Go, Python, Kubernetes, PostgreSQL, Redis, Kafka, Docker, Terraform
`;

    const parsed = PdfParser.jsonifyResumeText(resumeText);

    assert.equal(parsed.name, 'Marcus Vance');
    assert.equal(parsed.headline, 'Senior Backend Engineer');
    assert.equal(parsed.email, 'marcus.vance@example.com');
    assert.equal(parsed.phone, '(415) 555-0199');
    assert.equal(parsed.linkedin, 'https://linkedin.com/in/marcusvance');
    assert.match(parsed.summary, /Results-driven backend engineer/);

    assert.equal(parsed.experience.length, 2);
    assert.equal(parsed.experience[0].title, 'Lead Infrastructure Engineer');
    assert.equal(parsed.experience[0].company, 'Datadog');
    assert.equal(parsed.experience[0].duration, 'January 2021 - Present');
    assert.equal(parsed.experience[0].bullets.length, 2);

    assert.equal(parsed.education.length, 1);
    assert.equal(parsed.education[0].institution, 'University of Washington');

    assert.ok(parsed.skills.includes('Go'));
    assert.ok(parsed.skills.includes('Kubernetes'));
    assert.equal(parsed.validation.isValid, true);
    assert.equal(parsed.validation.missingFields.length, 0);
  });

  it('handles two-column layout content without scrambling reading order', () => {
    // In a two-column resume, Left Column = Skills & Education, Right Column = Experience
    const twoColText = `Elena Rostova
AI Research Scientist
elena.rostova@example.com | linkedin.com/in/elenarostova

EDUCATION
Ph.D. in Computer Science - MIT
2018 - 2022
B.S. in Mathematics - Carnegie Mellon
2014 - 2018

SKILLS
PyTorch, JAX, CUDA, Distributed Training, Transformers

WORK EXPERIENCE
Staff AI Researcher at Cohere
October 2022 - Present
• Researched retrieval-augmented generation architectures for enterprise knowledge bases.
• Reduced model serving memory footprint by 35% using selective quantization.

Research Fellow at OpenAI
June 2021 - September 2022
• Co-authored 3 papers on alignment and instruction tuning.
`;

    const parsed = PdfParser.jsonifyResumeText(twoColText);

    assert.equal(parsed.name, 'Elena Rostova');
    assert.equal(parsed.headline, 'AI Research Scientist');
    assert.equal(parsed.education.length, 2);
    assert.equal(parsed.education[0].institution, 'MIT');
    assert.equal(parsed.experience.length, 2);
    assert.equal(parsed.experience[0].company, 'Cohere');
    assert.equal(parsed.experience[1].company, 'OpenAI');
    assert.ok(parsed.skills.includes('PyTorch'));
  });

  it('does NOT convert standalone company names into achievement bullets', () => {
    const resumeText = `David Chen
david.chen@example.com

EXPERIENCE
Staff Engineer
Google
May 2020 - Present
• Built real-time indexing pipeline for YouTube search.
• Reduced indexing latency by 60%.

Senior Engineer
Uber
January 2017 - April 2020
• Architected dispatch routing microservice.
`;

    const parsed = PdfParser.jsonifyResumeText(resumeText);
    assert.equal(parsed.experience.length, 2);

    // Google must be recognized as company, not bullet
    assert.equal(parsed.experience[0].title, 'Staff Engineer');
    assert.equal(parsed.experience[0].company, 'Google');
    assert.equal(parsed.experience[0].bullets.length, 2);
    assert.ok(!parsed.experience[0].bullets.includes('Google'), 'Company name must not be in bullets');

    assert.equal(parsed.experience[1].title, 'Senior Engineer');
    assert.equal(parsed.experience[1].company, 'Uber');
    assert.ok(!parsed.experience[1].bullets.includes('Uber'), 'Company name must not be in bullets');
  });

  it('correctly parses multiple positions at the same company', () => {
    const resumeText = `Liam Gallagher
liam@example.com

EXPERIENCE
Stripe
Lead Engineer at Stripe
2022 - Present
• Leading billing platform expansion.

Senior Software Engineer at Stripe
2019 - 2022
• Built fraud scoring models.
`;

    const parsed = PdfParser.jsonifyResumeText(resumeText);
    assert.equal(parsed.experience.length, 2);
    assert.equal(parsed.experience[0].title, 'Lead Engineer');
    assert.equal(parsed.experience[0].company, 'Stripe');
    assert.equal(parsed.experience[1].title, 'Senior Software Engineer');
    assert.equal(parsed.experience[1].company, 'Stripe');
  });

  it('safely distinguishes dates from common English words like "may" and "mar"', () => {
    // Bullet with "may" as a verb: "This project may reduce cost"
    const nonDate1 = 'This architecture may lead to higher throughput under load.';
    const nonDate2 = 'Improved gross margin across all European markets.';
    const realDate1 = 'May 2021 - Present';
    const realDate2 = 'March 2019 to December 2021';
    const realDate3 = '05/2018 - 09/2020';

    assert.equal(PdfParser.isDateLine(nonDate1), false, 'Verb "may" must NOT match as date');
    assert.equal(PdfParser.isDateLine(nonDate2), false, '"margin" or "market" must NOT match as date');
    assert.equal(PdfParser.isDateLine(realDate1), true, '"May 2021 - Present" must match as date');
    assert.equal(PdfParser.isDateLine(realDate2), true, '"March 2019 to Dec 2021" must match as date');
    assert.equal(PdfParser.isDateLine(realDate3), true, '"05/2018 - 09/2020" must match as date');
  });

  it('handles missing dates gracefully without crashing or fabricating dates', () => {
    const textWithoutDates = `Rachel Green
rachel@example.com

EXPERIENCE
Head of Marketing at Ralph Lauren
• Directed omni-channel global campaigns.
• Scaled social acquisition by 120%.

Buyer at Bloomingdale's
• Managed retail catalog selections.
`;

    const parsed = PdfParser.jsonifyResumeText(textWithoutDates);
    assert.equal(parsed.experience.length, 2);
    assert.equal(parsed.experience[0].duration, '');
    assert.equal(parsed.experience[0].company, 'Ralph Lauren');
  });

  it('handles missing sections gracefully and flags them in validation report', () => {
    const sparseText = `John Solo
john.solo@example.com

SUMMARY
Passionate technology enthusiast looking for networking opportunities.
`;

    const parsed = PdfParser.jsonifyResumeText(sparseText);
    assert.equal(parsed.name, 'John Solo');
    assert.equal(parsed.experience.length, 0);
    assert.equal(parsed.education.length, 0);
    assert.ok(parsed.validation.missingFields.includes('experience'));
    assert.ok(parsed.validation.missingFields.includes('education'));
    assert.ok(parsed.validation.missingFields.includes('skills'));
  });

  it('fails loudly on malformed PDF buffers', async () => {
    const corruptedBuffer = new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04]);
    await assert.rejects(
      async () => {
        await PdfParser.parsePdf(corruptedBuffer);
      },
      /Invalid file format|valid PDF header/,
      'Must reject invalid file header'
    );
  });

  it('fails loudly on scanned / empty image-only PDFs', async () => {
    // Minimal valid PDF structure with empty text content
    const emptyPdf = '%PDF-1.4\n' +
      '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n' +
      '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n' +
      '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >> endobj\n' +
      '4 0 obj << /Length 0 >> stream\n' +
      'endstream\n' +
      'endobj\n' +
      'xref\n' +
      '0 5\n' +
      '0000000000 65535 f \n' +
      '0000000010 00000 n \n' +
      '0000000060 00000 n \n' +
      '0000000117 00000 n \n' +
      '0000000216 00000 n \n' +
      'trailer << /Size 5 /Root 1 0 R >>\n' +
      'startxref\n' +
      '265\n' +
      '%%EOF';

    const buffer = new TextEncoder().encode(emptyPdf);
    await assert.rejects(
      async () => {
        await PdfParser.parsePdf(buffer);
      },
      /No digital text could be extracted|scanned document/,
      'Must fail loudly when PDF has no selectable digital text'
    );
  });

  it('never fabricates fake placeholder strings like "Professional User" or "Industry Specialist"', () => {
    const textWithNoName = `contact@developer.org
(555) 987-6543

SUMMARY
Software engineer with 5 years experience.
`;

    const parsed = PdfParser.jsonifyResumeText(textWithNoName);
    assert.notEqual(parsed.name, 'Professional User');
    assert.notEqual(parsed.headline, 'Industry Specialist');
    assert.equal(parsed.name, '');
    assert.ok(parsed.validation.missingFields.includes('name'));
  });

  it('strictly strips .pdf filename artifacts from extracted experience and education entities', () => {
    const resumeText = `Vansh Kumar Singh
AI Engineer
vansh@example.com

WORK EXPERIENCE
Head of Project and Research at MUJ ACM SIGBED Team Heads 2023-24.pdf
Feb 2023 - Apr 2023
• Led research division and coordinated team milestones.

Projects and research working team member at Working teams list.pdf
Feb 2023 - Apr 2023
• Contributed to core project implementation.

EDUCATION
B.Tech in Computer Science - Manipal University Jaipur.pdf
2020 - 2024

SKILLS
Python, JavaScript, PyTorch
`;

    const parsed = PdfParser.jsonifyResumeText(resumeText);
    assert.equal(parsed.experience[0].title, 'Head of Project and Research');
    assert.equal(parsed.experience[0].company, 'MUJ ACM SIGBED Team Heads 2023-24');
    assert.equal(parsed.experience[1].company, 'Working teams list');
    assert.equal(parsed.education[0].institution, 'Manipal University Jaipur');
  });

});
