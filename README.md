# Hubloop Outreach AI (v3.1.0)

An AI-powered LinkedIn outreach assistant that continuously maintains a user-approved professional context and generates authentic, personalized networking messages.

Supports:
- **Free Local Mode**: 100% private, deterministic slot-synthesis heuristics running on-device. Zero setup, zero server cost.
- **Ollama (Local LLM)**: Real on-device neural model inference via Ollama (`http://localhost:11434`), supporting models like Llama 3.2, Mistral, and Qwen.
- **Anthropic Claude**: Direct browser API access (BYOK) using Claude 3.5 Haiku.

---

## 🏗️ Architecture & Data Flow

```
┌────────────────────────────────────────────────────────────────────────┐
│                        LinkedIn DOM / Profile                          │
└──────────────────────────────────┬─────────────────────────────────────┘
                                   │
                                   ▼
┌────────────────────────────────────────────────────────────────────────┐
│             content_script.js (Section Scraper & Observer)              │
│  - Extracts Name, Headline, About, Experience, Education, Skills, Posts │
│  - Section extraction status ('extracted'|'not_found'|'failed')         │
│  - Section confidence score (0.0 - 1.0)                                │
│  - Structural Own-Profile Detection (zero hardcoded names)             │
└──────────────────────────────────┬─────────────────────────────────────┘
                                   │
                                   ▼
┌────────────────────────────────────────────────────────────────────────┐
│                background.js (Service Worker Coordinator)               │
│                                                                        │
│   ┌────────────────────────────────────────────────────────────────┐   │
│   │ Three Distinct Representations:                                │   │
│   │ 1. Observed Profile: Latest raw LinkedIn profile data          │   │
│   │ 2. Approved Profile: User-accepted professional context        │   │
│   │ 3. Pending Changes: Structured ADD / UPDATE / DELETE diffs     │   │
│   └────────────────────────────────────────────────────────────────┘   │
│                                                                        │
│   - SHA-256 Web Crypto Fingerprints (Core Career vs Recent Posts)      │
│   - Guards against silent overwrites on own-profile visits             │
│   - Missing sections are distinguished from confirmed deletions        │
└───────────────────┬────────────────────────────────┬───────────────────┘
                    │                                │
                    ▼                                ▼
┌───────────────────────────────────┐  ┌─────────────────────────────────┐
│     utils/profileSync.js          │  │       utils/pdfParser.js        │
│  - SHA-256 canonical hashing      │  │  - Mozilla PDF.js engine        │
│  - Stable entry ID generation     │  │  - Two-column spatial layout    │
│  - Selective approval & rejection │  │  - Kerning-aware spacing        │
│  - Syncs to approved resumeJson   │  │  - Structured resume JSON       │
│  - Generation cache invalidation  │  │  - Validation without fakes     │
└───────────────────┬───────────────┘  └────────────────┬────────────────┘
                    │                                   │
                    └─────────────────┬─────────────────┘
                                      │
                                      ▼
┌────────────────────────────────────────────────────────────────────────┐
│                     utils/aiEngine.js (AI Dispatcher)                  │
│                                                                        │
│   ┌──────────────────────┬──────────────────────┬──────────────────┐   │
│   │    Free Heuristic    │   Ollama Local LLM   │  Anthropic Claude│   │
│   │  (Instant, Private)  │ (http://localhost)   │  (Claude 3.5)    │   │
│   └──────────────────────┴──────────────────────┴──────────────────┘   │
│                                                                        │
│   - Contextual Hook Mining (Posts, role synergy, domain alignment)     │
│   - Automatic Intent & Tone Recommendation with Manual Override        │
│   - Zero em dashes, zero AI cliches ("I hope this finds you well")     │
│   - Transparent engine provenance & error reporting                    │
└──────────────────────────────────┬─────────────────────────────────────┘
                                   │
                                   ▼
┌────────────────────────────────────────────────────────────────────────┐
│                        popup.html & popup.js                           │
│  - Compact pastel/custom theme UI                                      │
│  - Per-change review, editing, and approval workflow                   │
│  - Editable resume context and raw JSON validator                      │
│  - Real-time generation streaming and clipboard history               │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 🔒 Privacy & API Key Storage (BYOK)

Hubloop Outreach AI is designed with strict client-side privacy:
- **Zero Company Servers**: The extension communicates directly with LinkedIn DOM, your local Ollama instance, or the Anthropic API.
- **Bring Your Own Key (BYOK)**: If you choose Anthropic Claude, your personal API key (`sk-ant-...`) is stored **strictly locally on your device** in Chrome's `chrome.storage.local`. It is never uploaded to any intermediary server.
- **No Telemetry / Tracking**: All fake simulation telemetry and delays have been completely removed.

---

## 🚀 Loading the Extension into Chrome

1. Open Google Chrome.
2. Navigate to `chrome://extensions/`.
3. In the top-right corner, toggle **Developer mode** to **ON**.
4. In the top-left corner, click **Load unpacked**.
5. Select this project directory (`/Users/vks/Downloads/linkedin extention`).
6. The **Hubloop Outreach AI** icon will appear in your Chrome toolbar.
7. Pin the extension to your toolbar for easy access.

---

## ⚡ In-Browser WebLLM (Hardware-Accelerated WebGPU)

To use real on-device neural models without running any external servers or background daemons:
1. Open the Hubloop extension **Settings** (gear icon).
2. Under **AI Provider & Engine Selection**, choose **WebLLM (Local WebGPU)**.
3. Select your desired on-device model from the dropdown (ordered from smallest to largest):
   - **Qwen 2.5 0.5B Instruct**: Ultra-fast and lightweight for low-resource environments (~350 MB download).
   - **Qwen 2.5 1.5B Instruct (Recommended)**: Pro-grade reasoning and natural synthesis (~980 MB download).
   - **Qwen 2.5 Coder 1.5B Instruct**: Specialized engineering & technical systems vocabulary (~980 MB download).
   - **Qwen 2.5 3B Instruct (Best Quality)**: Highest nuance and conversational coherence (~1.8 GB download).
4. Models download once directly from HuggingFace and cache permanently in browser CacheStorage.
5. You can pre-download the weights using the **Download / Load Model** button, or simply generate your first message and the model will auto-download on demand with live progress reporting. No terminal commands, no background servers, 100% private and on-device.

---

## 🧪 Automated Test Suite

A complete unit and integration test suite is included in `tests/`:

```bash
# Run all 48 tests across 4 test suites:
npm test
```

### Test Coverage Summary:
- **`tests/profileSync.test.js`**:
  - Reproducible SHA-256 canonical fingerprinting.
  - Separate professional vs activity fingerprints.
  - ADD, UPDATE, and DELETE operations.
  - Prevention of false deletions on extraction failures.
  - Selective approval, per-change editing, and dismissal memory.
  - Multi-factor generation cache invalidation.
- **`tests/pdfParser.test.js`**:
  - Single-column and two-column resume parsing.
  - Prevention of standalone company names becoming achievement bullets.
  - Multi-position company grouping.
  - Safe date parsing (no matching "may" or "mar" inside bullet prose).
  - Malformed and scanned/image-only PDF rejection.
  - Rejection of fabricated placeholders ("Professional User", "Industry Specialist").
- **`tests/aiEngine.test.js`**:
  - Free heuristic generation without fake delays.
  - Manual intent and tone overrides.
  - Claude and Ollama integration (mocked endpoints).
  - Missing and invalid key handling (transparent error reporting, no silent fallback).
  - Strict sanitization (em dashes and en dashes eliminated).
- **`tests/extensionLifecycle.test.js`**:
  - Chrome storage integration.
  - Prevention of silent overwrite on own-profile detection.
  - Atomic approval consistency across sequential updates.
  - State restoration on popup reopening.
  - Preservation of manually entered resume links.
