# Hubloop Outreach AI (v3.1.0)

An AI-powered LinkedIn outreach assistant that continuously maintains a user-approved professional context and generates authentic, personalized networking messages.

Supports:
- **Free Local Mode**: 100% private, deterministic slot-synthesis heuristics running on-device. Zero setup, zero server cost.
- **WebLLM (Local WebGPU)**: Real on-device neural model inference directly in your browser via WebGPU, supporting models like Qwen 2.5 0.5B, 1.5B, Coder 1.5B, and 3B. No background server or CLI required.
- **Anthropic Claude**: Direct browser API access (BYOK) using active model `claude-haiku-4-5-20251001` (Claude Haiku 4.5).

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
│  - Grouped experience card extraction & tenure suffix stripping        │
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
│   - Serialized async queue prevents race conditions                    │
│   - Restores pending badges across browser restarts and installations  │
│   - Provenance tracking: protects resume-sourced entries from deletion │
└───────────────────┬────────────────────────────────┬───────────────────┘
                    │                                │
                    ▼                                ▼
┌───────────────────────────────────┐  ┌─────────────────────────────────┐
│     utils/profileSync.js          │  │       utils/pdfParser.js        │
│  - SHA-256 canonical hashing      │  │  - Mozilla PDF.js engine        │
│  - Stable entry ID generation     │  │  - Two-column spatial layout    │
│  - Seniority-aware title matcher  │  │  - Kerning-aware spacing        │
│  - Duration normalization & sync  │  │  - Structured resume JSON       │
│  - Graduation year preservation   │  │  - Validation without fakes     │
└───────────────────┬───────────────┘  └────────────────┬────────────────┘
                    │                                   │
                    └─────────────────┬─────────────────┘
                                      │
                                      ▼
┌────────────────────────────────────────────────────────────────────────┐
│                     utils/aiEngine.js (AI Dispatcher)                  │
│                                                                        │
│   ┌──────────────────────┬──────────────────────┬──────────────────┐   │
│   │    Lite Engine       │   WebLLM Local LLM   │  Anthropic Claude│   │
│   │  (Instant, Private)  │ (WebGPU In-Browser)  │(Claude Haiku 4.5)│   │
│   └──────────────────────┴──────────────────────┴──────────────────┘   │
│                                                                        │
│   - Contextual Hook Mining (Posts, role synergy, domain alignment)     │
│   - Automatic Intent & Tone Recommendation with Manual Override        │
│   - Zero em dashes, zero AI cliches ("I hope this finds you well")     │
│   - Intelligent connection note trimming (<= 200 characters)           │
│   - Transparent engine provenance & error reporting                    │
└──────────────────────────────────┬─────────────────────────────────────┘
                                   │
                                   ▼
┌────────────────────────────────────────────────────────────────────────┐
│                        popup.html & popup.js                           │
│  - Compact pastel/custom theme UI (Nordic, Sand, Sage, Dark modes)     │
│  - Single-action per-change review, editing, and approval workflow     │
│  - Concurrency locks preventing conflicting Quick & Deep generation    │
│  - CSP-compliant History rendering with safe error event listeners    │
│  - Real-time generation streaming and clipboard history               │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 🔒 Privacy & API Key Storage (BYOK)

Hubloop Outreach AI is designed with strict client-side privacy:
- **Zero Company Servers**: All data remains on your machine. Lite Engine runs locally, WebLLM runs entirely in your browser via WebGPU, and Claude requests are sent directly to Anthropic's API endpoint.
- **Bring Your Own Key (BYOK)**: If you choose Anthropic Claude, your personal API key (`sk-ant-...`) is stored **strictly locally on your device** in Chrome's `chrome.storage.local`. It is never uploaded to any intermediary server.
- **No Telemetry / Tracking**: All user data, resume contents, and generated messages are stored in client-side storage.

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
# Run all tests:
npm test
```

### Test Coverage Summary:
- **`tests/profileSync.test.js`**:
  - Reproducible SHA-256 canonical fingerprinting.
  - Seniority-aware title matching and promotion detection (`Software Engineer` vs `Senior Software Engineer`).
  - Duration normalization ignoring tenure suffixes (`· 5 yrs 9 mos`).
  - Non-empty patch building preserving graduation years on education UPDATEs.
  - Sibling role isolation during DELETE operations.
  - Provenance protection: resume-sourced items protected from auto-deletion.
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
  - Anthropic Claude Haiku 4.5 active model API calls.
  - Intelligent connection note trimming (<= 200 characters).
  - WebLLM cache management and complete cache deletion.
  - Strict sanitization (em dashes and en dashes eliminated).
- **`tests/extensionLifecycle.test.js`**:
  - Chrome storage integration and pending badge restoration.
  - Single-listener approval dispatch without duplicate event handling.
  - Generation concurrency locking between Quick and Deep flows.
  - Settings reset restoring defaults without corrupting WebLLM configuration.
  - CSP-compliant image fallback without inline handlers.
