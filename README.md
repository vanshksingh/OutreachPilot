# OutreachPilot (v3.1.0)

**OutreachPilot** is a privacy-first Chrome extension for personalized LinkedIn outreach. It continuously maintains your user-approved professional context and generates tailored connection request notes and direct messages using **in-browser WebGPU AI (WebLLM)**, **deterministic local heuristics (Lite Engine)**, or **Anthropic Claude (BYOK)**.

<p align="center">
  <img src="docs/screenshots/demo.gif" alt="OutreachPilot Walkthrough" width="420" />
</p>

---

## ✨ Key Capabilities

- **3 Interchangeable AI Engines**:
  - **Lite Engine (Instant & Offline)**: Deterministic slot-synthesis heuristics with zero setup and zero network calls.
  - **WebLLM (Local WebGPU AI)**: Hardware-accelerated neural inference running **100% inside your browser** via WebGPU—no local server, Python daemon, or API key required.
  - **Anthropic Claude (BYOK)**: Direct browser-to-API integration (`claude-haiku-4-5-20251001`) using your own local API key.
- **Smart Goal Modes & Custom Goals**: Built-in **Networking**, **Job Opp**, **Referral**, and **Collab** modes, plus up to 4 customizable goal buttons with dedicated AI instructions.
- **Command-Aware Context Box**: Type natural instructions right before generating—such as `Job ID: 12345`, `add link`, `add site https://...`, or `remove link` (even overriding default links in Job Opp/Referral).
- **Profile & Resume Sync**: Parses your PDF resume locally via **Mozilla PDF.js**, tracks your LinkedIn profile via **SHA-256 fingerprinting**, and lets you review/approve structured diffs before updating your context.
- **Multi-Theme UI**: Nordic Pastel (default), Dark Slate, Midnight, Ember, Warm Paper, Calm Sage, and Electric Lavender.

---

## 📸 Screenshots

| Main Workspace (Light) | Main Workspace (Dark · Midnight) |
| :---: | :---: |
| <img src="docs/screenshots/main-workspace.png" alt="Main Outreach Workspace" width="360" /> | <img src="docs/screenshots/dark-theme.png" alt="Midnight Dark Theme" width="360" /> |

| WebLLM & Engine Settings | Profile & Resume Sync | Recent Drafts History |
| :---: | :---: | :---: |
| <img src="docs/screenshots/settings-webllm.png" alt="Settings and WebLLM Configuration" width="250" /> | <img src="docs/screenshots/profile-resume.png" alt="Profile and Resume Manager" width="250" /> | <img src="docs/screenshots/recent-history.png" alt="Recent Drafts History" width="250" /> |

---

## ⚡ How In-Browser WebLLM (WebGPU) Works

OutreachPilot bundles **MLC WebLLM** (`lib/webllm/webllm.min.js`) to run quantized Qwen 2.5 instruction models directly on your GPU inside Chrome—with **no external backend, no Ollama/CLI daemon, and no telemetry**.

### Architecture & Execution Flow
1. **Model Selection**: Choose a quantized MLC model in **Settings → Provider configuration**:
   - **Qwen 2.5 0.5B Instruct** (~350 MB): Ultra-fast, lightweight footprint for constrained GPUs.
   - **Qwen 2.5 1.5B Instruct (Recommended)** (~980 MB): Balanced speed, reasoning, and natural phrasing.
   - **Qwen 2.5 Coder 1.5B Instruct** (~980 MB): Tailored for engineering and technical outreach.
   - **Qwen 2.5 3B Instruct (Best Quality)** (~1.8 GB): Highest coherence and nuanced personalization.
2. **One-Time Cached Download**: Weights are fetched once directly from Hugging Face and stored persistently in Chrome's `CacheStorage` (with `unlimitedStorage` permission). You can pre-load via **Download / Load Model** or let it auto-download on first generation with live progress feedback.
3. **WebGPU Streaming & Recovery**: Tokens stream directly into the draft editor. Built-in lifecycle locks, WebGPU `device.lost` recovery, and automatic cache-busting handle corrupted checkpoints or sleep/wake resets cleanly.
4. **Post-Generation Sanitization**: Every draft—whether from WebLLM, Claude, or Lite Engine—passes through `sanitizeOutreach()` to strip AI clichés, enforce the 700-character LinkedIn limit, deduplicate URLs, and guarantee requested Job IDs or link removals are respected.

> **Requirements:** Google Chrome / Chromium with WebGPU enabled (default on modern macOS, Windows, and ChromeOS; on Linux, enable `chrome://flags/#enable-unsafe-webgpu`).

---

## 🔒 Privacy & BYOK Security

- **Zero Intermediary Servers**: Lite Engine and WebLLM execute 100% locally on your device.
- **Bring Your Own Key (BYOK)**: If you enable Anthropic Claude, your API key (`sk-ant-...`) is saved strictly in `chrome.storage.local` and sent only to `https://api.anthropic.com`.
- **Own-Profile Guardrails**: Structural own-profile detection prevents accidental outreach generation on your own LinkedIn profile and restricts profile-sync actions to your verified profile handle.

---

## 🏗️ Architecture & Data Flow

```
LinkedIn DOM / Profile
   │
   ▼
content_script.js (Section Scraper, Post Extractor & Own-Profile Detector)
   │
   ▼
background.js (Service Worker, Async Queue & Pending Diff Coordinator)
   ├── utils/profileSync.js  (SHA-256 Fingerprints, Title/Duration Diffing)
   ├── utils/pdfParser.js    (Local Mozilla PDF.js Resume Structuring)
   └── utils/aiEngine.js     (Lite Engine / WebLLM WebGPU / Claude Haiku 4.5)
         │
         ▼
popup.html & popup.js (Workspace, Custom Goals, Settings & Draft History)
```

---

## 🚀 Loading the Extension in Chrome

1. Clone or download this repository.
2. Open Google Chrome and navigate to `chrome://extensions/`.
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select this repository folder.
5. Pin **OutreachPilot** to your toolbar and open any LinkedIn profile or messaging thread.

---

## 🧪 Automated Test Suite

The repository includes 11 test suites covering AI prompt parity, link/Job ID handling, WebLLM lifecycle recovery, PDF resume parsing, profile diffing, and extension UI/storage behavior:

```bash
npm test
```

---

## 📜 License

**Proprietary — All Rights Reserved.**  
See [LICENSE](LICENSE) for full terms. Viewing this repository is permitted for personal evaluation only; copying, modifying, redistributing, or publishing this software (in whole or in part) without prior written permission from the Author is strictly prohibited.
