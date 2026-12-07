# OutreachPilot (v3.1.0)

**OutreachPilot** is a privacy-first Chrome extension for personalized LinkedIn outreach. It continuously maintains your user-approved professional context and generates tailored connection request notes and direct messages using **in-browser WebGPU AI (WebLLM)**, **deterministic local heuristics (Lite Engine)**, or **Anthropic Claude (BYOK)**.

| Feature Walkthrough | Theme Palette Showcase |
| :---: | :---: |
| <img src="docs/screenshots/demo.gif" alt="OutreachPilot Walkthrough" width="380" /> | <img src="docs/screenshots/themes.gif" alt="OutreachPilot Theme Showcase" width="380" /> |

---

## Key Capabilities

- **3 Interchangeable AI Engines**:
  - **Lite Engine (Instant & Offline)**: Deterministic slot-synthesis heuristics with zero setup and zero network calls.
  - **WebLLM (Local WebGPU AI)**: Hardware-accelerated neural inference running **100% inside your browser** via WebGPU, with no local server, Python daemon, or API key required.
  - **Anthropic Claude (BYOK)**: Direct browser-to-API integration (`claude-haiku-4-5-20251001`) using your own local API key.
- **Smart Goal Modes & Custom Goals**: Built-in **Networking**, **Job Opp**, **Referral**, and **Collab** modes, plus up to 4 customizable goal buttons with dedicated AI instructions.
- **Command-Aware Context Box**: Type natural instructions right before generating, such as `Job ID: 12345`, `add link`, `add site https://...`, or `remove link` (even overriding default links in Job Opp/Referral).
- **Profile & Resume Sync**: Parses your PDF resume locally via **Mozilla PDF.js**, tracks your LinkedIn profile via **SHA-256 fingerprinting**, and lets you review/approve structured diffs before updating your context.
- **Multi-Theme UI**: Nordic Pastel (default), Dark Slate, Midnight, Ember, Warm Paper, Calm Sage, and Electric Lavender.

---

## Screenshots

| Main Workspace (Light) | Main Workspace (Dark · Midnight) |
| :---: | :---: |
| <img src="docs/screenshots/main-workspace.png" alt="Main Outreach Workspace" width="360" /> | <img src="docs/screenshots/dark-theme.png" alt="Midnight Dark Theme" width="360" /> |

| WebLLM & Engine Settings | Profile & Resume Sync | Recent Drafts History |
| :---: | :---: | :---: |
| <img src="docs/screenshots/settings-webllm.png" alt="Settings and WebLLM Configuration" width="250" /> | <img src="docs/screenshots/profile-resume.png" alt="Profile and Resume Manager" width="250" /> | <img src="docs/screenshots/recent-history.png" alt="Recent Drafts History" width="250" /> |

---

## Architecture & Data Flow

```mermaid
flowchart TD
    DOM["LinkedIn DOM & Profile Page"] --> CS["content_script.js (Section Scraper & Own-Profile Detector)"]
    CS -->|"Observed Profile + Post Hooks"| BG["background.js (Service Worker & Async Queue)"]

    BG -->|"Diff & SHA-256 Fingerprints"| PS["utils/profileSync.js"]
    PDF["Local PDF Resume"] -->|"Mozilla PDF.js Spatial Parser"| PP["utils/pdfParser.js"]
    PP -->|"Structured Resume JSON"| ST["chrome.storage.local"]
    PS -->|"Pending ADD / UPDATE / DELETE Diffs"| ST

    ST --> UI["popup.html & popup.js (Workspace, Goals, Settings, History)"]
    UI -->|"Prospect + Context + Goal + Directives"| AE["utils/aiEngine.js (AI Dispatcher)"]

    AE -->|"Offline Instant"| LITE["Lite Engine (Slot Synthesis Heuristics)"]
    AE -->|"Local WebGPU"| WEB["WebLLM (Qwen 2.5 MLC Models)"]
    AE -->|"BYOK HTTPS"| CLAUDE["Anthropic Claude (claude-haiku-4-5-20251001)"]

    LITE --> SAN["sanitizeOutreach() + Length & URL Guardrails"]
    WEB --> SAN
    CLAUDE --> SAN
    SAN --> UI
```

### Outreach Generation & Sanitization Pipeline

```mermaid
flowchart LR
    IN["Inputs: Goal + Extra Context + Global Persona + Prospect"] --> LINK["resolveOutreachLink() & stripLinkDirectives()"]
    LINK -->|"Job ID / Topic / Link Directive"| ENG{"Active Engine"}
    ENG -->|"Lite"| H["generateLocalFree()"]
    ENG -->|"WebLLM"| W["buildWebLlmPrompts() -> WebGPU Stream"]
    ENG -->|"Claude"| C["buildSystemPrompt() / buildUserPrompt() -> API"]
    H --> POST["sanitizeOutreach()"]
    W --> POST
    C --> POST
    POST -->|"700-char Cap, Link Dedupe, Cliche Strip, Sign-off"| OUT["Ready-to-Send LinkedIn Draft"]
```

---

## In-Browser WebLLM (WebGPU Neural Inference)

OutreachPilot bundles **MLC WebLLM** (`lib/webllm/webllm.min.js`) to run quantized Qwen 2.5 instruction models directly on your GPU inside Chrome, with **no external backend, no Ollama/CLI daemon, and no telemetry**.

### Supported Quantized Models (`q4f16_1-MLC`)

| Model Label | Model ID | Download Size | Best Use Case |
| :--- | :--- | :--- | :--- |
| **Qwen 2.5 0.5B** | `Qwen2.5-0.5B-Instruct-q4f16_1-MLC` | ~350 MB | Ultra-fast drafts & low-VRAM devices |
| **Qwen 2.5 1.5B (Recommended)** | `Qwen2.5-1.5B-Instruct-q4f16_1-MLC` | ~980 MB | Balanced speed, reasoning & natural tone |
| **Qwen 2.5 Coder 1.5B** | `Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC` | ~980 MB | Engineering, infra & technical outreach |
| **Qwen 2.5 3B** | `Qwen2.5-3B-Instruct-q4f16_1-MLC` | ~1.8 GB | Maximum nuance & phrasing quality |

### How WebLLM Execution & Recovery Work
1. **WASM + WebGPU Execution**: Extension pages use `script-src 'self' 'wasm-unsafe-eval'` in `manifest.json` so WebLLM can compile WebGPU compute shaders and run tokenizer/runtime WASM binaries locally.
2. **One-Time Cached Weights**: Model shards download once directly from Hugging Face and persist in Chrome's `CacheStorage` (backed by the `unlimitedStorage` permission). You can pre-load weights via **Download / Load Model** or let them auto-download on first generation with live progress reporting.
3. **Structured Prompting & Streaming**: `buildWebLlmPrompts()` enforces strict sender-vs-recipient perspective rules, sentence-level structure for small models, and token streaming directly into the popup textarea.
4. **Concurrency Locks & Fault Recovery**:
   - `_activeInferences` and `_currentLifecycleEpoch` serialize model loads/unloads so switching models or triggering Deep Upgrade mid-stream never corrupts GPU state.
   - If the OS sleeps and invalidates the GPU device (`device.lost`), OutreachPilot automatically resets the engine handle and re-initializes cleanly on the next run.
   - If a cached shard fails CRC verification, `bustAndReloadModelCache()` clears the corrupted model cache and retries cleanly.
5. **Deep Upgrade Mode**: `buildDeepPrompts()` synthesizes up to 5 context hooks (about summary, recent post, prior companies, skills, education) to refine an initial quick draft using neural inference.

> **Requirements:** Google Chrome / Chromium with WebGPU enabled (default on modern macOS, Windows, and ChromeOS; on Linux, enable `chrome://flags/#enable-unsafe-webgpu`).

---

## Lite Engine (Deterministic Heuristic Synthesis)

When **Lite Engine** is active (or when a neural engine is unavailable and fallback is enabled), `generateLocalFree()` in `utils/aiEngine.js` builds personalized messages instantaneously with zero external dependencies:

1. **Tone-Matched Framing**: Selects greetings (`Dear` / `Hello` / `Hi` / `Hey`) and sign-offs (`Sincerely` / `Kind regards` / `Warm regards` / `Best` / `Cheers`) matched to `Formal`, `Neutral`, or `Casual` tone, rotating phrasing across calls via `variationSeed`.
2. **Hook Prioritization (`isRealPost`)**: Checks the prospect's recent LinkedIn posts first (filtering out hiring flyers, automated work-anniversary/certificate milestones, and duplicated headlines). When a genuine post exists and the goal is not `Job Opp` / `Referral`, it opens with a post-grounded hook; otherwise it synthesizes a role + company opener (`currentTitle`, `currentCompany`) while avoiding invalid date strings or generic fallbacks.
3. **Command & Context Integration**:
   - `extractJobId()` detects Job IDs (such as `Job ID: 12345`, `Req #1092`) and weaves them directly into the opening/ask.
   - `stripLinkDirectives()` separates meta-commands (`add link`, `remove link`, `add site ...`) from topical context so commands are executed rather than echoed as prose.
   - `resolveOutreachLink()` respects explicit link additions, custom URLs, or removal overrides (`remove link` suppresses links even in `Job Opp` and `Referral` modes).
4. **Goal-Specific Asks**: Generates tailored asks for `Job Opp`, `Referral`, `Collab`, `Networking` (differentiating short connection notes from full DMs), and user-defined custom goals.
5. **Unified Post-Processing**: Passes the assembled draft through `sanitizeOutreach()` to guarantee consistent sign-offs, zero em/en dashes, zero duplicate URLs, and strict compliance with the 700-character LinkedIn limit.

---

## Privacy & BYOK Security

- **Zero Intermediary Servers**: Lite Engine and WebLLM execute 100% locally on your device.
- **Bring Your Own Key (BYOK)**: If you enable Anthropic Claude, your API key (`sk-ant-...`) is saved strictly in `chrome.storage.local` and sent only to `https://api.anthropic.com`.
- **Own-Profile Guardrails**: Structural own-profile detection prevents accidental outreach generation on your own LinkedIn profile and restricts profile-sync actions to your verified profile handle.

---

## Loading the Extension in Chrome

1. Clone or download this repository.
2. Open Google Chrome and navigate to `chrome://extensions/`.
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select this repository folder.
5. Pin **OutreachPilot** to your toolbar and open any LinkedIn profile or messaging thread.

---

## Automated Test Suite

The repository includes 11 test suites covering AI prompt parity, link/Job ID handling, WebLLM lifecycle recovery, PDF resume parsing, profile diffing, and extension UI/storage behavior:

```bash
npm test
```

---

## License

**Proprietary - All Rights Reserved.**  
See [LICENSE](LICENSE) for full terms. Viewing this repository is permitted for personal evaluation only; copying, modifying, redistributing, or publishing this software (in whole or in part) without prior written permission from the Author is strictly prohibited.
