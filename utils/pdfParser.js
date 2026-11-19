'use strict';

// Client-side Text PDF Parser and Resume JSONifier
// Extracts digital text from PDF streams and converts into structured JSON fields.

const PdfResumeParser = (() => {

  /**
   * Parse a PDF File or ArrayBuffer and return structured JSON
   */
  async function parsePdf(fileOrBuffer) {
    let buffer;
    if (fileOrBuffer instanceof ArrayBuffer) {
      buffer = fileOrBuffer;
    } else if (fileOrBuffer instanceof Blob) {
      buffer = await fileOrBuffer.arrayBuffer();
    } else {
      throw new Error('Unsupported file format for PDF parsing.');
    }

    const rawText = await extractTextFromPdf(buffer);
    if (!rawText || rawText.trim().length === 0) {
      throw new Error('Could not extract text. Please ensure this is a standard digital text PDF (not a flat image scan).');
    }

    return jsonifyResumeText(rawText);
  }

  /**
   * Extract text chunks by inspecting PDF stream objects and text operators
   */
  async function extractTextFromPdf(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const latin1String = uint8ArrayToBinaryString(bytes);

    const streamRegex = /<<([^>]*?)>>\s*stream[\r\n]+([\s\S]*?)[\r\n]+endstream/g;
    let match;
    const extractedTextParts = [];

    while ((match = streamRegex.exec(latin1String)) !== null) {
      const dict = match[1];
      const streamData = match[2];
      const isFlate = dict.includes('/FlateDecode') || dict.includes('/Fl');

      let decompressed = '';
      if (isFlate) {
        try {
          const rawBytes = binaryStringToUint8Array(streamData);
          decompressed = await decompressFlate(rawBytes);
        } catch (_) {
          // Fallback if decompression fails on non-standard chunk
          decompressed = streamData;
        }
      } else {
        decompressed = streamData;
      }

      if (decompressed && (decompressed.includes('BT') || decompressed.includes('Tj') || decompressed.includes('TJ'))) {
        const textFromStream = parsePdfTextOperators(decompressed);
        if (textFromStream.trim()) {
          extractedTextParts.push(textFromStream);
        }
      }
    }

    // If stream scanning yielded good text, return joined text
    if (extractedTextParts.length > 0) {
      return extractedTextParts.join('\n');
    }

    // Direct fallback for simple uncompressed PDFs or ASCII text strings
    const fallbackLines = [];
    const directTextRegex = /\(([^)]+)\)\s*(?:Tj|'|")/g;
    let directMatch;
    while ((directMatch = directTextRegex.exec(latin1String)) !== null) {
      fallbackLines.push(cleanPdfString(directMatch[1]));
    }

    return fallbackLines.join(' ');
  }

  /**
   * Native browser decompression using DecompressionStream
   */
  async function decompressFlate(bytes) {
    if (typeof DecompressionStream === 'undefined') {
      return '';
    }

    // Strip 2-byte zlib header (usually 0x78) if deflate-raw is needed or try deflate
    try {
      const ds = new DecompressionStream('deflate');
      const writer = ds.writable.getWriter();
      writer.write(bytes);
      writer.close();
      const response = new Response(ds.readable);
      const decompressedBuffer = await response.arrayBuffer();
      return uint8ArrayToBinaryString(new Uint8Array(decompressedBuffer));
    } catch (_) {
      try {
        const rawBytes = bytes.length > 2 ? bytes.slice(2, bytes.length - 4) : bytes;
        const dsRaw = new DecompressionStream('deflate-raw');
        const writer = dsRaw.writable.getWriter();
        writer.write(rawBytes);
        writer.close();
        const response = new Response(dsRaw.readable);
        const decompressedBuffer = await response.arrayBuffer();
        return uint8ArrayToBinaryString(new Uint8Array(decompressedBuffer));
      } catch (err) {
        return '';
      }
    }
  }

  /**
   * Parse BT...ET blocks and TJ/Tj operators from PDF stream text
   */
  function parsePdfTextOperators(streamContent) {
    const textOutput = [];
    // Match text blocks
    const btRegex = /BT([\s\S]*?)ET/g;
    let block;

    while ((block = btRegex.exec(streamContent)) !== null) {
      const content = block[1];
      // Match Tj: (Text) Tj or <Hex> Tj
      // Match TJ: [(T1) 120 (T2)] TJ
      const tjRegex = /(?:\[([\s\S]*?)\]\s*TJ|\((.*?)\)\s*Tj|<([0-9a-fA-F]+)>\s*Tj)/g;
      let token;

      while ((token = tjRegex.exec(content)) !== null) {
        if (token[1] !== undefined) {
          // TJ array
          const arrayContent = token[1];
          const innerStringRegex = /\((.*?)\)|<([0-9a-fA-F]+)>/g;
          let inner;
          let combined = '';
          while ((inner = innerStringRegex.exec(arrayContent)) !== null) {
            if (inner[1] !== undefined) {
              combined += cleanPdfString(inner[1]);
            } else if (inner[2] !== undefined) {
              combined += hexToString(inner[2]);
            }
          }
          if (combined.trim()) textOutput.push(combined);
        } else if (token[2] !== undefined) {
          // (str) Tj
          const cleaned = cleanPdfString(token[2]);
          if (cleaned.trim()) textOutput.push(cleaned);
        } else if (token[3] !== undefined) {
          // <hex> Tj
          const str = hexToString(token[3]);
          if (str.trim()) textOutput.push(str);
        }
      }
      textOutput.push('\n');
    }

    return textOutput.join(' ').replace(/\n +/g, '\n').replace(/ +\n/g, '\n');
  }

  function cleanPdfString(str) {
    return str
      .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\b/g, '\b')
      .replace(/\\f/g, '\f')
      .replace(/\\([()\\])/g, '$1')
      .replace(/[\u2014\u2013]/g, '-'); // Guardrail: strictly replace em dashes
  }

  function hexToString(hex) {
    let str = '';
    for (let i = 0; i < hex.length; i += 2) {
      str += String.fromCharCode(parseInt(hex.substr(i, 2), 16));
    }
    return str.replace(/[\u2014\u2013]/g, '-');
  }

  function uint8ArrayToBinaryString(u8) {
    let str = '';
    const chunk = 8192;
    for (let i = 0; i < u8.length; i += chunk) {
      str += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
    }
    return str;
  }

  function binaryStringToUint8Array(str) {
    const bytes = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) {
      bytes[i] = str.charCodeAt(i) & 0xff;
    }
    return bytes;
  }

  /**
   * Structure raw lines of text into structured Resume JSON
   */
  function jsonifyResumeText(rawText) {
    // Normalise linebreaks and sanitize em dashes
    const cleanText = rawText
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/[\u2014\u2013]/g, '-');

    const lines = cleanText.split('\n').map(l => l.trim()).filter(Boolean);

    // Extract basic identifiers
    const emailMatch = cleanText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    const phoneMatch = cleanText.match(/(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/);
    const linkedinMatch = cleanText.match(/linkedin\.com\/in\/([a-zA-Z0-9_-]+)/i);

    let name = '';
    let headline = '';
    let email = emailMatch ? emailMatch[0] : '';
    let phone = phoneMatch ? phoneMatch[0] : '';

    // First line or non-contact line is usually the name
    for (const l of lines.slice(0, 4)) {
      if (!l.includes('@') && !l.includes('http') && !phoneMatch?.includes(l) && l.length > 2 && l.length < 50) {
        if (!name) {
          name = l;
        } else if (!headline && !l.toLowerCase().includes('experience') && !l.toLowerCase().includes('summary')) {
          headline = l;
          break;
        }
      }
    }

    // Section classification
    const sections = {
      summary: [],
      experience: [],
      education: [],
      skills: []
    };

    let currentSection = 'summary';

    const headerMap = [
      { key: 'summary', regex: /^(summary|about|profile|professional summary|objective)/i },
      { key: 'experience', regex: /^(experience|work experience|employment history|work history|professional experience)/i },
      { key: 'education', regex: /^(education|academic background|qualifications)/i },
      { key: 'skills', regex: /^(skills|technical skills|core competencies|tools & technologies)/i }
    ];

    for (const line of lines) {
      if (line === name || line === headline || (email && line.includes(email)) || (phone && line.includes(phone)) || line.includes('linkedin.com/')) continue;

      let matchedHeader = null;
      for (const h of headerMap) {
        if (h.regex.test(line)) {
          matchedHeader = h.key;
          break;
        }
      }

      if (matchedHeader) {
        currentSection = matchedHeader;
      } else {
        sections[currentSection].push(line);
      }
    }

    // Process Experience
    const experienceEntries = parseExperienceLines(sections.experience);

    // Process Skills
    const skillsList = parseSkillsLines(sections.skills);

    // Process Education
    const educationEntries = parseEducationLines(sections.education);

    return {
      name: name || 'Professional User',
      headline: headline || 'Industry Specialist',
      email,
      phone,
      linkedin: linkedinMatch ? `https://linkedin.com/in/${linkedinMatch[1]}` : '',
      summary: sections.summary.join(' ').slice(0, 600).trim(),
      experience: experienceEntries,
      education: educationEntries,
      skills: skillsList,
      rawExtractedLength: cleanText.length
    };
  }

  function parseExperienceLines(lines) {
    const entries = [];
    let currentEntry = null;

    for (const line of lines) {
      // Look for title/company or date markers
      const isDate = /\b(19\d\d|20\d\d|present|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b/i.test(line);
      const isBullet = line.startsWith('•') || line.startsWith('-') || line.startsWith('*') || line.length > 60;

      if (currentEntry && isDate && !currentEntry.duration) {
        currentEntry.duration = line;
      } else if (!isBullet && !isDate && (line.includes(' at ') || line.includes(' | ') || line.includes(' - ') || (!currentEntry && line.length < 50))) {
        if (currentEntry) entries.push(currentEntry);
        
        let title = line;
        let company = '';
        if (line.includes(' at ')) {
          const parts = line.split(' at ');
          title = parts[0].trim();
          company = parts[1].trim();
        } else if (line.includes(' - ')) {
          const parts = line.split(' - ');
          title = parts[0].trim();
          company = parts[1].trim();
        }

        currentEntry = {
          title,
          company,
          duration: '',
          bullets: []
        };
      } else if (currentEntry && isDate) {
        currentEntry.duration = line;
      } else if (currentEntry) {
        const cleanBullet = line.replace(/^[•\-*]\s*/, '').trim();
        if (cleanBullet.length > 5) {
          currentEntry.bullets.push(cleanBullet);
        }
      }
    }

    if (currentEntry) entries.push(currentEntry);

    // Default entry if parsing was too fragmented
    if (entries.length === 0 && lines.length > 0) {
      entries.push({
        title: 'Professional Role',
        company: 'Experience Record',
        duration: '',
        bullets: lines.slice(0, 5)
      });
    }

    return entries.slice(0, 5);
  }

  function parseSkillsLines(lines) {
    const allText = lines.join(', ');
    const tokens = allText
      .split(/[,•|·\n/]+/)
      .map(s => s.trim().replace(/^[-*]\s*/, ''))
      .filter(s => s.length > 1 && s.length < 35 && !/skills|competencies|proficient/i.test(s));

    return [...new Set(tokens)].slice(0, 20);
  }

  function parseEducationLines(lines) {
    const entries = [];
    for (let i = 0; i < lines.length; i += 2) {
      if (lines[i]) {
        entries.push({
          degree: lines[i],
          institution: lines[i + 1] || '',
          year: ''
        });
      }
    }
    return entries.slice(0, 3);
  }

  return {
    parsePdf,
    jsonifyResumeText
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = PdfResumeParser;
}
