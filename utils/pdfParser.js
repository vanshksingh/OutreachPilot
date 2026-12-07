'use strict';

/**
 * OutreachPilot PDF Resume Parser
 * Uses bundled Mozilla PDF.js for text extraction and spatial layout reconstruction.
 * Two-stage architecture:
 *   Stage 1: Multi-column & kerning-aware text extraction from PDF ArrayBuffer via PDF.js.
 *   Stage 2: Deterministic resume structuring into structured JSON (contact, experience, education, skills).
 *
 * Manifest V3 compatible: runs 100% locally with bundled PDF.js, zero remote CDN scripts.
 */

const PdfResumeParser = (() => {

  // Configure PDF.js worker and cMap paths
  function configurePdfJs() {
    if (typeof pdfjsLib === 'undefined') {
      if (typeof require !== 'undefined') {
        try {
          const p = require('../lib/pdfjs/pdf.min.js');
          return p;
        } catch (_) {}
      }
      return null;
    }

    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL) {
        pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('lib/pdfjs/pdf.worker.min.js');
      } else if (typeof window !== 'undefined') {
        pdfjsLib.GlobalWorkerOptions.workerSrc = './lib/pdfjs/pdf.worker.min.js';
      }
    } catch (_) {}

    return pdfjsLib;
  }

  /**
   * Main entry point: parses PDF file, Blob, or ArrayBuffer and returns structured Resume JSON
   * @param {ArrayBuffer|Blob|File|Uint8Array} fileOrBuffer
   * @returns {Promise<Object>} Structured Resume JSON
   */
  async function parsePdf(fileOrBuffer) {
    let uint8Array;
    if (fileOrBuffer instanceof Uint8Array) {
      uint8Array = fileOrBuffer;
    } else if (fileOrBuffer instanceof ArrayBuffer) {
      uint8Array = new Uint8Array(fileOrBuffer);
    } else if (typeof Blob !== 'undefined' && fileOrBuffer instanceof Blob) {
      const buf = await fileOrBuffer.arrayBuffer();
      uint8Array = new Uint8Array(buf);
    } else {
      throw new Error('Unsupported input format for PDF parsing. Please provide a File, Blob, or ArrayBuffer.');
    }

    if (!uint8Array || uint8Array.byteLength < 5) {
      throw new Error('Invalid file format. The selected file is empty or too small to have a valid PDF header.');
    }

    // Verify PDF header %PDF-
    const header = String.fromCharCode(...uint8Array.subarray(0, 5));
    if (!header.startsWith('%PDF-')) {
      throw new Error('Invalid file format. The file does not have a valid PDF header.');
    }

    // Stage 1: Extract text using PDF.js
    const extractionResult = await extractTextWithPdfJs(uint8Array);
    const rawText = extractionResult.text;

    if (!rawText || rawText.trim().length < 20) {
      throw new Error('No digital text could be extracted from this PDF. This appears to be a scanned document or image-only PDF. Please provide a PDF with selectable digital text.');
    }

    // Stage 2: Structure text into structured Resume JSON
    const structuredResume = jsonifyResumeText(rawText);
    structuredResume.rawExtractedText = rawText;
    structuredResume.rawExtractedLength = rawText.length;
    structuredResume.pageCount = extractionResult.pageCount;
    if (extractionResult.failedPages && extractionResult.failedPages.length > 0) {
      if (!structuredResume.validation) structuredResume.validation = {};
      if (!structuredResume.validation.warnings) structuredResume.validation.warnings = [];
      structuredResume.validation.warnings.push(`Extraction failed on page(s): ${extractionResult.failedPages.join(', ')}`);
      structuredResume.partialExtraction = true;
    }

    return structuredResume;
  }

  /**
   * Stage 1: Extract text from PDF using PDF.js with spatial line & column reconstruction
   * @param {Uint8Array} data
   * @returns {Promise<{ text: string, pageCount: number, failedPages: number[] }>}
   */
  async function extractTextWithPdfJs(data) {
    const lib = configurePdfJs();
    if (!lib || !lib.getDocument) {
      throw new Error('PDF.js library is not available. Please ensure lib/pdfjs/pdf.min.js is bundled.');
    }

    let cMapParams = {};
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL) {
      try {
        cMapParams = {
          cMapUrl: chrome.runtime.getURL('lib/pdfjs/cmaps/'),
          cMapPacked: true
        };
      } catch (_) {}
    }

    let doc;
    try {
      const loadingTask = lib.getDocument({
        data,
        useSystemFonts: true,
        disableFontFace: false,
        ...cMapParams
      });
      doc = await loadingTask.promise;

      const pageCount = doc.numPages || 0;
      if (pageCount === 0) {
        throw new Error('PDF document contains 0 pages.');
      }

      const pageTexts = [];
      const failedPages = [];

      for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
        try {
          const page = await doc.getPage(pageNum);
          const textContent = await page.getTextContent({
            normalizeWhitespace: false,
            disableCombineTextItems: false
          });

          const pageText = reconstructPageText(textContent.items, page.view);
          if (pageText.trim()) {
            pageTexts.push(pageText);
          }
        } catch (pageErr) {
          failedPages.push(pageNum);
        }
      }

      return {
        text: pageTexts.join('\n\n'),
        pageCount,
        failedPages
      };
    } catch (err) {
      if (err.message && err.message.includes('0 pages')) throw err;
      throw new Error(`Failed to read PDF structure: ${err.message || 'Malformed PDF document'}`);
    } finally {
      if (doc && typeof doc.destroy === 'function') {
        try {
          await doc.destroy();
        } catch (_) {}
      }
    }
  }

  /**
   * Reconstruct reading order from PDF text items with spatial layout analysis
   * Handles kerning gaps and two-column layouts.
   * @param {Array} items - PDF.js text items
   * @param {Array} view - Page viewport [x1, y1, x2, y2]
   * @returns {string} Reconstructed text
   */
  function reconstructPageText(items, view) {
    if (!items || items.length === 0) return '';

    // Filter out empty items
    const validItems = items
      .filter(item => item && typeof item.str === 'string' && item.str.length > 0)
      .map(item => {
        // transform: [scaleX, skewY, skewX, scaleY, transX, transY]
        const x = item.transform[4];
        const y = item.transform[5];
        const width = item.width || 0;
        const height = item.height || Math.abs(item.transform[3]) || 10;
        return {
          str: item.str,
          x,
          y,
          width,
          height,
          hasEOL: Boolean(item.hasEOL)
        };
      });

    if (validItems.length === 0) return '';

    const pageWidth = view && view[2] ? view[2] : 612; // default letter width

    // Detect if page has two columns
    // Check if items cluster into left and right halves with a gutter between them
    const isTwoColumn = detectTwoColumnLayout(validItems, pageWidth);

    if (isTwoColumn.detected) {
      // Split into top-header (full width / above split), left-column, and right-column
      const headerItems = [];
      const leftItems = [];
      const rightItems = [];

      const splitY = isTwoColumn.headerBottomY;
      const splitX = isTwoColumn.columnSplitX;

      for (const item of validItems) {
        if (item.y > splitY) {
          headerItems.push(item);
        } else if (item.x < splitX) {
          leftItems.push(item);
        } else {
          rightItems.push(item);
        }
      }

      const headerText = assembleLines(headerItems);
      const leftText = assembleLines(leftItems);
      const rightText = assembleLines(rightItems);

      return [headerText, leftText, rightText].filter(Boolean).join('\n\n');
    }

    // Single column reading order
    return assembleLines(validItems);
  }

  /**
   * Check if page exhibits a two-column resume layout
   */
  function detectTwoColumnLayout(items, pageWidth) {
    if (items.length < 25) return { detected: false };

    // Find candidate gutter: gap between 30% and 60% of page width
    const minX = pageWidth * 0.28;
    const maxX = pageWidth * 0.65;

    // Bucket items below top 15% of the page
    const maxY = Math.max(...items.map(i => i.y));
    const headerCutoffY = maxY - 120; // top 120pt usually reserved for header/name

    const bodyItems = items.filter(i => i.y <= headerCutoffY);
    if (bodyItems.length < 20) return { detected: false };

    // Test potential column boundary X
    let bestSplitX = 0;
    let minOverlaps = Infinity;

    for (let testX = minX; testX <= maxX; testX += 15) {
      // Count items that cross testX
      let overlaps = 0;
      let leftCount = 0;
      let rightCount = 0;

      for (const item of bodyItems) {
        const itemLeft = item.x;
        const itemRight = item.x + item.width;
        if (itemLeft < testX && itemRight > testX) {
          overlaps++;
        } else if (itemRight <= testX) {
          leftCount++;
        } else if (itemLeft >= testX) {
          rightCount++;
        }
      }

      // We want minimal cross-over and balanced left/right distribution
      if (leftCount > 5 && rightCount > 5 && overlaps < 3 && overlaps < minOverlaps) {
        minOverlaps = overlaps;
        bestSplitX = testX;
      }
    }

    if (bestSplitX > 0 && minOverlaps <= 2) {
      return {
        detected: true,
        columnSplitX: bestSplitX,
        headerBottomY: headerCutoffY
      };
    }

    return { detected: false };
  }

  /**
   * Assemble items into lines and paragraphs using vertical coordinates and horizontal spacing
   * @param {Array} items
   * @returns {string}
   */
  function assembleLines(items) {
    if (!items || items.length === 0) return '';

    // Sort items by Y descending (top to bottom), then by X ascending (left to right)
    // Group items into lines where delta Y <= 3.5pt
    const yTolerance = 3.5;

    // Sort descending by y first
    const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);

    const lines = [];
    let currentLine = [];
    let currentY = null;

    for (const item of sorted) {
      if (currentY === null) {
        currentY = item.y;
        currentLine.push(item);
      } else if (Math.abs(item.y - currentY) <= yTolerance) {
        currentLine.push(item);
      } else {
        // Finish previous line
        lines.push(buildLineString(currentLine));
        currentLine = [item];
        currentY = item.y;
      }
    }

    if (currentLine.length > 0) {
      lines.push(buildLineString(currentLine));
    }

    return lines.filter(l => l.trim().length > 0).join('\n');
  }

  /**
   * Join items on the same horizontal line, inserting spaces when kerning/gap indicates word boundary
   * @param {Array} lineItems
   * @returns {string}
   */
  function buildLineString(lineItems) {
    // Sort left to right
    lineItems.sort((a, b) => a.x - b.x);

    let lineStr = '';
    let lastXEnd = null;

    for (const item of lineItems) {
      const text = item.str;
      if (!text) continue;

      if (lastXEnd !== null) {
        const gap = item.x - lastXEnd;
        // If there is a perceptible gap (> 2pt) and neither string has space, insert a space
        const needsSpace = gap > 2.0 && !lineStr.endsWith(' ') && !text.startsWith(' ');
        if (needsSpace) {
          lineStr += ' ';
        }
      }

      lineStr += text;
      lastXEnd = item.x + item.width;
    }

    return lineStr.trim();
  }

  /**
   * Stage 2: Convert clean extracted text into structured Resume JSON
   * Extracts name, contact info, summary, experience entries, education entries, skills.
   * Does NOT fabricate names, roles, or dates.
   * @param {string} rawText
   * @returns {Object} Structured Resume Object
   */
  function jsonifyResumeText(rawText) {
    const cleanText = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = cleanText.split('\n').map(l => l.trim()).filter(Boolean);

    // 1. Extract contact information
    const emailMatch = cleanText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    const phoneMatch = cleanText.match(/(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/);
    const linkedinMatch = cleanText.match(/(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/([a-zA-Z0-9_-]+)/i);
    const githubMatch = cleanText.match(/(?:https?:\/\/)?(?:www\.)?github\.com\/([a-zA-Z0-9_-]+)/i);
    const websiteMatch = cleanText.match(/(?:https?:\/\/)?(?:www\.)?([a-zA-Z0-9-]+\.(?:io|com|org|dev|net|me|app))(?:\/[^\s]*)?/i);

    const email = emailMatch ? emailMatch[0] : '';
    const phone = phoneMatch ? phoneMatch[0] : '';
    const linkedin = linkedinMatch ? `https://linkedin.com/in/${linkedinMatch[1]}` : '';
    const website = (websiteMatch && !websiteMatch[0].includes('linkedin.com') && !websiteMatch[0].includes('github.com'))
      ? (websiteMatch[0].startsWith('http') ? websiteMatch[0] : `https://${websiteMatch[0]}`)
      : '';

    // 2. Extract Candidate Name & Headline (only from top preamble before any section header)
    let name = '';
    let headline = '';

    for (let i = 0; i < Math.min(6, lines.length); i++) {
      const line = lines[i];
      if (isSectionHeader(line)) {
        break; // Stop preamble search when first section header is reached
      }
      // Skip contact information lines or links
      if (line.includes('@') || line.includes('http') || line.includes('github.com') || line.includes('linkedin.com')) continue;
      if (phoneMatch && phoneMatch[0] && line.includes(phoneMatch[0])) continue;
      if (/^(curriculum vitae|resume|cv)$/i.test(line)) continue;

      if (!name) {
        if (isValidNameCandidate(line)) {
          name = line;
        }
      } else if (!headline) {
        if (!isSectionHeader(line) && line.length < 90 && !isDateLine(line)) {
          headline = line;
          break;
        }
      }
    }

    // 3. Section Segmentation
    const sections = {
      summary: [],
      experience: [],
      education: [],
      skills: [],
      projects: [],
      certifications: []
    };

    let currentSection = null;
    let encounteredFirstHeader = false;

    const headerMap = [
      { key: 'summary', regex: /^(summary|professional summary|executive summary|about me|about|profile|career objective|objective)\b/i },
      { key: 'experience', regex: /^(work experience|professional experience|employment history|work history|experience|career history)\b/i },
      { key: 'education', regex: /^(education|academic background|academic qualifications|academics|qualifications|degrees)\b/i },
      { key: 'skills', regex: /^(skills|technical skills|core competencies|areas of expertise|technologies|tools & technologies|tech stack)\b/i },
      { key: 'projects', regex: /^(projects|key projects|personal projects|selected projects|technical projects)\b/i },
      { key: 'certifications', regex: /^(certifications|licenses & certifications|awards|achievements|honors|publications)\b/i }
    ];

    for (const line of lines) {
      let matchedHeader = null;
      for (const h of headerMap) {
        const trimmed = line.trim();
        if (trimmed.length <= 40 && !trimmed.includes(' at ') && !trimmed.includes(' | ') && h.regex.test(trimmed)) {
          matchedHeader = h.key;
          break;
        }
      }

      if (matchedHeader) {
        encounteredFirstHeader = true;
        currentSection = matchedHeader;
        continue;
      }

      if (!encounteredFirstHeader) {
        // Preamble before any section header
        if (line === name || line === headline || (email && line.includes(email)) || (phone && line.includes(phone))) {
          continue;
        }
        if (line.includes('linkedin.com/') || line.includes('github.com/')) {
          continue;
        }
        if (line.length > 50 && !isDateLine(line)) {
          sections.summary.push(line);
        }
        continue;
      }

      // Inside an identified section
      if (currentSection) {
        sections[currentSection].push(line);
      }
    }

    // 4. Parse Structured Subsections
    const experienceEntries = parseExperienceSection(sections.experience);
    const educationEntries = parseEducationSection(sections.education);
    const skillsList = parseSkillsSection(sections.skills);
    const certificationsList = parseSimpleBulletSection(sections.certifications);
    const summaryText = sections.summary.join(' ').replace(/\s+/g, ' ').trim();

    // 5. Build validation summary
    const missingFields = [];
    if (!name) missingFields.push('name');
    if (!email) missingFields.push('email');
    if (experienceEntries.length === 0) missingFields.push('experience');
    if (educationEntries.length === 0) missingFields.push('education');
    if (skillsList.length === 0) missingFields.push('skills');

    const warnings = [];
    if (!headline) warnings.push('No professional headline found');
    if (!phone) warnings.push('No phone number found');

    return {
      name: name || '',
      headline: headline || '',
      email,
      phone,
      linkedin,
      website,
      summary: summaryText,
      experience: experienceEntries,
      education: educationEntries,
      skills: skillsList,
      certifications: certificationsList,
      validation: {
        isValid: Boolean(name || email || experienceEntries.length > 0),
        missingFields,
        warnings
      }
    };
  }

  function isValidNameCandidate(str) {
    if (!str || typeof str !== 'string') return false;
    const t = str.trim();
    if (t.length < 2 || t.length > 55) return false;
    if (isSectionHeader(t)) return false;
    // Names generally consist of letters, spaces, hyphens, periods, or apostrophes
    if (!/^[a-zA-ZÀ-ÿ\s\.\-'\(\)]+$/.test(t)) return false;
    const words = t.split(/\s+/);
    return words.length >= 1 && words.length <= 5;
  }

  function isSectionHeader(line) {
    if (!line || typeof line !== 'string') return false;
    const s = line.trim().toLowerCase();
    if (s.length > 40 || s.includes(' at ') || s.includes(' | ')) return false;
    return /^(summary|about|experience|work experience|employment|education|skills|technical skills|projects|certifications|awards|interests|languages|publications)\b/i.test(s);
  }

  /**
   * Safe Date Line Detector:
   * Avoids matching standalone English words like "may" or "mar" inside general text.
   * Requires 4-digit year or unambiguous date patterns.
   */
  function isDateLine(line) {
    if (!line || typeof line !== 'string') return false;
    const s = line.trim().toLowerCase();

    // Must contain a 4-digit year, or "present" / "current"
    const hasYear = /\b(19\d\d|20\d\d)\b/.test(s);
    const hasPresent = /\b(present|current|now)\b/i.test(s);
    if (!hasYear && !hasPresent) return false;

    // Check date range forms:
    // "May 2021 - Present", "06/2020 - 08/2022", "2019 - 2023", "Jan 2020 to Dec 2021"
    const dateRangePattern = /(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+)?(?:\d{4}|\d{1,2}\/\d{4})\s*(?:[-–—]|to)\s*(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+)?(?:\d{4}|\d{1,2}\/\d{4}|present|current|now)/i;
    if (dateRangePattern.test(s)) return true;

    // Single date pattern: "May 2022", "2021"
    const singleDatePattern = /^(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+)?(19\d\d|20\d\d)$/i;
    if (singleDatePattern.test(s)) return true;

    // Line starts or ends with date range
    if (/^[\(\[]?(?:19\d\d|20\d\d)[\)\]]?\s*[-–—]/.test(s)) return true;

    return false;
  }

  function isBulletLine(line) {
    if (!line) return false;
    const trimmed = line.trim();
    return /^[•\-*–—▪▫◦]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed);
  }

  function cleanBullet(line) {
    return line.replace(/^[•\-*–—▪▫◦]\s*/, '').replace(/^\d+\.\s*/, '').trim();
  }

  function cleanEntityName(str) {
    if (!str || typeof str !== 'string') return '';
    return str
      .replace(/\.pdf\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Parse Experience Section into structured role objects
   * Handles multi-line headers, company names, titles, date ranges, and achievement bullets.
   * Does NOT convert standalone company names into bullets.
   */
  function parseExperienceSection(lines) {
    const entries = [];
    let currentEntry = null;
    let currentCompanyHeader = '';

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;

      const isDate = isDateLine(line);
      const isBullet = isBulletLine(line);

      // Check for standalone company header before roles (e.g. "Stripe", "Google", "Amazon")
      // A short non-bullet line followed by a line with role markers or followed by another title
      const nextLine = (i + 1 < lines.length) ? lines[i + 1].trim() : '';
      const lineAfterNext = (i + 2 < lines.length) ? lines[i + 2].trim() : '';

      if (!isBullet && !isDate && line.length < 60 && nextLine && !isBulletLine(nextLine)) {
        // If next line contains " at " + line, or next line is a role with date after it
        if (nextLine.toLowerCase().includes(` at ${line.toLowerCase()}`) ||
            nextLine.toLowerCase().includes(` | ${line.toLowerCase()}`) ||
            (isDateLine(lineAfterNext) && !isDateLine(nextLine))) {
          currentCompanyHeader = line;
          // If next line already includes the full title/company, we simply advance and continue
          if (nextLine.toLowerCase().includes(` at ${line.toLowerCase()}`)) {
            continue;
          }
        }
      }

      // Check for Title + Company on single line: "Software Engineer at Google" or "Google | Software Engineer"
      if (!isBullet && !isDate && (line.includes(' at ') || line.includes(' | ') || line.includes(' - ') || line.includes(' – '))) {
        let title = '';
        let company = '';

        if (line.includes(' at ')) {
          const parts = line.split(' at ');
          title = parts[0].trim();
          company = parts[1].trim();
        } else if (line.includes(' | ')) {
          const parts = line.split(' | ');
          title = parts[0].trim();
          company = parts[1].trim();
        } else if (line.includes(' - ')) {
          const parts = line.split(' - ');
          title = parts[0].trim();
          company = parts[1].trim();
        } else if (line.includes(' – ')) {
          const parts = line.split(' – ');
          title = parts[0].trim();
          company = parts[1].trim();
        }

        // If next line is a date line, attach it
        let duration = '';
        if (i + 1 < lines.length && isDateLine(lines[i + 1])) {
          duration = lines[i + 1].trim();
          i++;
        }

        if (currentEntry) entries.push(currentEntry);
        currentEntry = {
          title: cleanEntityName(title),
          company: cleanEntityName(company || currentCompanyHeader),
          duration,
          location: '',
          bullets: []
        };
        continue;
      }

      // Check if this line is a date line for the current entry
      if (isDate && currentEntry && !currentEntry.duration) {
        currentEntry.duration = line;
        continue;
      }

      // Check if line is a standalone Role or Company line (short, non-bullet, followed by date)
      if (!isBullet && !isDate && line.length < 75) {
        // Case A: Line 1 = Title, Line 2 = Company, Line 3 = Date
        if (nextLine && !isBulletLine(nextLine) && isDateLine(lineAfterNext)) {
          if (currentEntry) entries.push(currentEntry);
          currentEntry = {
            title: cleanEntityName(line),
            company: cleanEntityName(nextLine),
            duration: lineAfterNext,
            location: '',
            bullets: []
          };
          i += 2;
          continue;
        }

        // Case B: Line 1 = Title, Line 2 = Date
        if (nextLine && isDateLine(nextLine)) {
          if (currentEntry) entries.push(currentEntry);
          currentEntry = {
            title: cleanEntityName(line),
            company: cleanEntityName(currentCompanyHeader),
            duration: nextLine,
            location: '',
            bullets: []
          };
          i++;
          continue;
        }

        // Case C: Role line followed by bullets (missing date)
        if (nextLine && isBulletLine(nextLine)) {
          if (currentEntry) entries.push(currentEntry);
          currentEntry = {
            title: cleanEntityName(line),
            company: cleanEntityName(currentCompanyHeader),
            duration: '',
            location: '',
            bullets: []
          };
          continue;
        }
      }

      // Bullet line
      if (currentEntry && isBullet) {
        const cleaned = cleanBullet(line);
        if (cleaned.length > 4) {
          currentEntry.bullets.push(cleaned);
        }
      } else if (currentEntry && !isDate && line.length > 5) {
        // Non-bullet line following existing entry: could be continuation or bullet without prefix
        const cleaned = cleanBullet(line);
        if (cleaned.length > 4) {
          currentEntry.bullets.push(cleaned);
        }
      }
    }

    if (currentEntry) {
      entries.push(currentEntry);
    }

    return entries;
  }

  /**
   * Parse Education section into structured degree/institution entries
   */
  function parseEducationSection(lines) {
    const entries = [];
    let currentEntry = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;

      const isDate = isDateLine(line);

      if (isDate && currentEntry && !currentEntry.year) {
        currentEntry.year = line;
        continue;
      }

      // Check if line contains both degree and institution (e.g. "B.S. in Computer Science - Stanford University")
      if (line.includes(' - ') || line.includes(' | ') || line.includes(', ')) {
        const sep = line.includes(' - ') ? ' - ' : (line.includes(' | ') ? ' | ' : ', ');
        const parts = line.split(sep);
        let degree = parts[0].trim();
        let institution = parts.slice(1).join(sep).trim();

        // Swap if first part looks like university/college
        if (/university|college|institute|school|academy/i.test(degree) && !/university|college|institute|school|academy/i.test(institution)) {
          const temp = degree; degree = institution; institution = temp;
        }

        let year = '';
        if (i + 1 < lines.length && isDateLine(lines[i + 1])) {
          year = lines[i + 1].trim();
          i++;
        }

        entries.push({ degree: cleanEntityName(degree), institution: cleanEntityName(institution), location: '', year });
        currentEntry = null;
        continue;
      }

      // Multi-line education: Line 1 = Degree, Line 2 = Institution
      if (!currentEntry) {
        currentEntry = {
          degree: cleanEntityName(line),
          institution: '',
          location: '',
          year: ''
        };
      } else if (!currentEntry.institution) {
        currentEntry.institution = cleanEntityName(line);
        entries.push(currentEntry);
        currentEntry = null;
      }
    }

    if (currentEntry) {
      currentEntry.degree = cleanEntityName(currentEntry.degree);
      currentEntry.institution = cleanEntityName(currentEntry.institution);
      entries.push(currentEntry);
    }

    return entries;
  }

  /**
   * Parse Skills section into clean token list
   */
  function parseSkillsSection(lines) {
    const skills = [];
    for (const line of lines) {
      // Split on commas, bullets, pipes, or semicolons
      const tokens = line
        .split(/[,•|·;/\n]+/)
        .map(s => s.trim().replace(/^[-*]\s*/, ''))
        .filter(s => {
          if (s.length < 2 || s.length > 45) return false;
          // Filter out category labels like "Languages:", "Frameworks:"
          if (/^(languages|frameworks|tools|technologies|databases|skills|proficiencies):?$/i.test(s)) return false;
          return true;
        });

      tokens.forEach(tok => {
        // Strip trailing colons or category prefixes (e.g. "Languages: Python" -> "Python")
        const cleanTok = tok.replace(/^[a-zA-Z\s]+:\s*/, '').trim();
        if (cleanTok && !skills.includes(cleanTok)) {
          skills.push(cleanTok);
        }
      });
    }

    return skills;
  }

  function parseSimpleBulletSection(lines) {
    return lines
      .map(cleanBullet)
      .filter(l => l.length > 3);
  }

  return {
    parsePdf,
    extractTextWithPdfJs,
    jsonifyResumeText,
    isDateLine
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = PdfResumeParser;
}
