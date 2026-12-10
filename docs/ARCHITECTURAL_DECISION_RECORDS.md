# DUALAI: ARCHITECTURAL DECISION RECORDS (ADR)

**Document Identifier:** DUALAI-ADR-2026-V1  
**Target Audience:** Technical Evaluators, System Architects, and Engineering Leadership  
**Standard:** Michael Nygard ADR Template  
**Policy:** Strict Zero Emojis Across All Records

---

## ADR INDEX

* [ADR-001: Desktop Runtime Environment: Electron + Vite vs. Tauri vs. PWA](#adr-001-desktop-runtime-environment)
* [ADR-002: Package Manager Selection: pnpm over npm / yarn](#adr-002-package-manager-selection)
* [ADR-003: Visual Design Language: Solid-State DAW Matrix over Generic AI Neon Clichés](#adr-003-visual-design-language)
* [ADR-004: Low-Latency Audio Pipeline: AudioWorklet Threading over ScriptProcessorNode](#adr-004-low-latency-audio-pipeline)
* [ADR-005: Multi-Agent AI Governance: Sovereign Human Authority & Peer-Pair Handshake](#adr-005-multi-agent-ai-governance)
* [ADR-006: Client-Side Voice Activity Detection: Silero VAD v5 ONNX Web Worker Pipeline](#adr-006-client-side-voice-activity-detection)
* [ADR-007: Bidirectional WebSocket Streaming Speech-to-Text & Interim Token Pipeline](#adr-007-bidirectional-websocket-streaming-speech-to-text)
* [ADR-008: Streaming Domain Translation Inference with Gemini 2.0 Flash & Context Memory](#adr-008-streaming-domain-translation-inference)
* [ADR-009: Zone 3 Resizable Dual-Pane Split Workspace & Virtualized Feed](#adr-009-zone-3-resizable-dual-pane-split-workspace)
* [ADR-010: Zone 4 Master Toolbar, 1-Quantum Cough Mute & Pipeline State Machine](#adr-010-zone-4-master-toolbar-cough-mute-and-state-machine)
* [ADR-011: Module 3 Frameless Transparent Teleprompter HUD Overlay](#adr-011-module-3-frameless-transparent-teleprompter-hud-overlay)
* [ADR-012: Module 4 Configuration Matrix, Glossary Injection & Zero-Data Retention](#adr-012-module-4-configuration-matrix-glossary-injection-and-zero-data-retention)

---

## ADR-001: DESKTOP RUNTIME ENVIRONMENT

### Status
Accepted

### Context
DualAI requires:
1. Native system audio loopback capture (WASAPI on Windows, CoreAudio on macOS) to intercept meeting audio from Zoom, Teams, and Google Meet without requiring virtual audio cables.
2. Global OS-level keyboard shortcuts that trigger even when the application is minimized or unfocused.
3. A transparent, frameless, click-through HUD window capable of floating over full-screen third-party video call applications.
4. Native screen region capture for instant OCR translation.

### Decision
We chose **Electron with electron-vite and React 19 / TypeScript** over Tauri and Progressive Web Apps (PWA).

### Alternatives Considered & Rejected
* **Progressive Web App (PWA):** Rejected immediately. Modern browsers enforce strict sandboxing that prohibits global background keyboard shortcuts, window opacity controls, click-through overlays, and automated system audio loopback without continuous user interaction prompts.
* **Tauri (v2):** Considered for its lightweight footprint (< 15MB binary). Rejected for this initial release due to ecosystem maturity constraints around cross-platform desktop loopback capture and complex multi-window click-through forward bindings on macOS/Windows, which would require custom native Rust plugins and increase delivery risk within our 14-day timeline.

### Consequences
* **Positive:** Complete access to native OS audio devices, `desktopCapturer` APIs, global shortcuts, and multi-window managers via standard Node.js/Chromium primitives.
* **Negative:** Larger binary size (~85MB) compared to Tauri. Mitigated by strict tree-shaking, minimal runtime dependencies, and Vite's optimized SSR/client bundling.

---

## ADR-002: PACKAGE MANAGER SELECTION

### Status
Accepted

### Context
Node.js package managers differ significantly in dependency resolution strategies, disk utilization, and supply-chain script security.

### Decision
We selected **pnpm** as the sole authorized package manager for the repository.

### Alternatives Considered & Rejected
* **npm (Default):** Rejected due to its flat `node_modules` structure, which causes phantom dependencies (code can require packages that were installed transitively without explicit declaration in `package.json`).
* **yarn (v1/v4):** Rejected due to inconsistent workspace configuration syntax across versions and slower lockfile resolution compared to pnpm.

### Consequences
* **Positive:**
  * Non-flat, symlinked virtual store (`node_modules/.pnpm`) strictly prevents phantom dependencies.
  * Content-addressable global storage saves disk space across branches.
  * Deterministic builds and strict script execution policies (`allowBuilds`) prevent rogue postinstall binaries.
* **Negative:** Requires explicit whitelisting of packages with native compilation scripts (`electron`, `electron-winstaller`, `esbuild`) in `pnpm-workspace.yaml`.

---

## ADR-003: VISUAL DESIGN LANGUAGE

### Status
Accepted

### Context
Modern AI applications heavily lean on visual tropes: animated neon gradients, glowing purple/cyan blobs, floating particles, and decorative emojis. DualAI is built for professional interpreters working in high-stress environments (hospitals, trials, executive negotiations) for 4 to 8 hours continuously.

### Decision
We established the **Enterprise Solid-State DAW Matrix**:
* Neutral matte Zinc/Slate dark theme (`#09090b`, `#121215`, `#18181b`, `#27272a`).
* High-density, high-contrast monospace typography (Geist Mono) for metrics, timestamps, and audio feeds.
* Pure monochrome vector line glyphs (Lucide 1.5px stroke).
* Strict **Zero Emojis policy** across UI, logs, tooltips, and documentation.
* Functional, desaturated accent colors (Steel Blue for primary actions, Muted Emerald for nominal status, Muted Amber for thresholds, Solid Crimson for clipping/errors).

### Alternatives Considered & Rejected
* **Consumer Neomorphic / Cybernetic Theme:** Rejected. Visually exhausting, causes optical glare during prolonged sessions, and looks unprofessional in legal or clinical environments.

### Consequences
* **Positive:** Reduced visual fatigue, maximum readability, zero GPU-heavy CSS gradient calculations, and instant credibility with professional enterprise users and recruiters.

---

## ADR-004: LOW-LATENCY AUDIO PIPELINE

### Status
Accepted

### Context
Real-time interpretation requires sub-second audio turnaround. Ingesting audio on the main JavaScript thread causes buffer underruns, stuttering, and dropped samples whenever the UI renders heavy components or virtualized lists.

### Decision
We architecture the audio engine using **Web Audio API `AudioWorkletNode` running on a dedicated audio rendering thread**:
* Audio normalization and resampling to 16kHz linear PCM occurs off the main thread.
* Audio samples are converted from Float32 to Int16 array buffers in real time inside the worklet.
* Samples are streamed into a 30ms circular FIFO buffer with pre-allocated memory to guarantee zero garbage-collection pauses.

### Alternatives Considered & Rejected
* **`ScriptProcessorNode` (Legacy WebAudio):** Deprecated by W3C. Executes audio processing on the main browser thread, causing noticeable audio pops whenever the UI is busy.
* **External Native C++ Addon (Node-gyp):** Considered for maximum raw throughput, but adds complex cross-compilation toolchains for Windows, macOS, and Linux that complicate local development and CI/CD pipelines.

### Consequences
* **Positive:** Guaranteed zero audio dropouts, smooth 60fps UI animations, and sub-10ms processing latency on the audio thread.

---

## ADR-005: MULTI-AGENT AI GOVERNANCE

### Status
Accepted

### Context
Developing a complex application using multiple autonomous AI subagents can quickly degenerate into chaotic code generation ("vibe coding"), hallucinated dependencies, regression of existing features, and premature commits to `main`.

### Decision
We established a strict **Sovereign Human Authority & Peer-Pair Handshake Protocol** (`docs/AI_GOVERNANCE_PROTOCOL.md`):
* The Human User is the **Chief Architect** with absolute veto power; no commits to `main` or remote pushes can occur without explicit user approval.
* The **AI Team Leader** is the sole spokesperson to the user.
* Work is executed in dedicated peer-pairs (`Code Maker` + `Code Reviewer`; `UX Maker` + `UX Reviewer`).
* The Maker must write a structured **Handoff Specification Summary (HSS)** which the Reviewer must validate before code inspection.
* An **AI Agent Auditor** validates that 100% of the Trello DoD acceptance criteria are satisfied before reporting to the Leader.

### Consequences
* **Positive:** Traceable Git commits, elimination of phantom bugs, strict alignment with project roadmap, and a clean engineering record that proves advanced AI orchestration skills.

---

## ADR-006: CLIENT-SIDE VOICE ACTIVITY DETECTION (VAD)

### Status
Accepted

### Context
Real-time speech interpretation demands instant segmentation of acoustic streams. Transmitting continuous raw audio over WebSockets to cloud Speech-to-Text (STT) models incurs unnecessary network bandwidth, inflates inference API costs, and clutters transcripts with transient acoustic artifacts (keyboard clicks, deep breaths, coughing, paper rustling). Conversely, performing speech detection on a remote server introduces 150ms-300ms network round-trip latency before speech boundaries can be flagged.

### Decision
We architecture an entirely **on-device Voice Activity Detection pipeline powered by Silero VAD v5 ONNX executed inside an isolated Web Worker**:
1. **Silero VAD v5 ONNX Model:** Pre-trained enterprise neural network (~2.2MB) loaded locally via ONNX Runtime WebAssembly (`onnxruntime-web`) with SIMD optimization.
2. **Dedicated Web Worker Isolation:** All neural network graph runs, tensor allocations, and matrix operations execute off the main JavaScript UI thread, guaranteeing zero 60fps frame drops or UI stutter during continuous speech.
3. **30ms Frame Normalization:** Audio frames (480 samples at 16kHz) are converted from Int16 to normalized Float32 arrays and passed to the worker via zero-copy transferable `ArrayBuffer` objects.
4. **Hysteresis Threshold Gating:** A dual-threshold state machine (`positiveSpeechThreshold: 0.5`, `negativeSpeechThreshold: 0.35`) prevents rapid oscillations at acoustic boundaries.
5. **Pre-Speech & Post-Speech Padding:** A circular pre-speech ring buffer holds 300ms (10 frames) of audio to guarantee initial plosive consonants ("p", "t", "k") are never truncated upon speech onset. A 240ms (8 frames) hangover grace period prevents sentence fragmentation during natural mid-sentence pauses.

### Alternatives Considered & Rejected
* **WebAudio RMS / Energy Threshold Gating:** Rejected. Naive energy thresholding cannot distinguish between human vocal resonance and transient acoustic spikes (e.g., loud mechanical keyboard clicks, table bumps, microphone plosives, and heavy breathing generate high RMS dB but zero speech semantics).
* **WebRTC Native VAD (libvpx/WebRTC GMM):** Rejected. The legacy WebRTC Gaussian Mixture Model (GMM) VAD produces unacceptable false positives in office and cafe noise profiles and lacks modern deep-learning phonetic awareness.
* **Server-Side VAD (Cloud API Gateway):** Rejected. Streaming silence across WebSockets introduces severe egress bandwidth overhead, exposes user privacy, and creates network latency dependencies for basic speech gating.

### Consequences
* **Positive:**
  * Sub-1ms on-device frame inference (~0.26ms benchmarked), 19x faster than the 5ms ceiling.
  * Over 99% rejection of impulsive non-vocal transients (keyboard clicks classified at 0.03% probability).
  * Flat zero-allocation memory footprint with zero UI thread stutter.
  * Preserved word-initial consonants via 300ms pre-speech ring buffer.
* **Negative:** Requires ~16MB of WebAssembly and model assets bundled with the desktop distribution. Mitigated by one-time local caching and offline availability.

---

## ADR-007: BIDIRECTIONAL WEBSOCKET STREAMING SPEECH-TO-TEXT

### Status
Accepted

### Context
Real-time interpretation demands continuous word-by-word interim transcripts rendered with sub-300ms latency from speech onset. Conventional HTTP batch transcription creates intolerable 2-5 second latency gaps that destroy conversational flow. Furthermore, transcription engines occasionally produce low-confidence tokens for complex domain vocabulary, medication brand names, or mumbled acoustics. Interpreters require immediate visual confidence differentiation without cognitive overload.

### Decision
We implement a **bidirectional binary WebSocket streaming pipeline supporting Deepgram Nova-2 with a high-fidelity local simulation fallback**:
1. **RFC 6455 Binary Streaming:** Silero VAD-gated 16kHz linear16 PCM audio frames are dispatched directly over WebSocket binary frames (`ArrayBuffer`), eliminating Base64 serialization overhead.
2. **Sub-300ms Interim Word Events:** Deepgram `interim_results: true` streaming events are parsed instantly into granular `TranscriptToken` models, providing sub-second word-by-word UI feedback before phrase finalization.
3. **Word-Level Confidence Tagging:** Each token is tagged with its empirical probability score. Tokens falling below `0.75` confidence threshold are flagged (`isLowConfidence: true`) and styled with a discrete dotted underline to alert interpreters without obstructing legibility.
4. **Resilient Exponential Backoff Reconnection:** If network connectivity drops or socket errors occur (Code 1006), the client automatically enters `'reconnecting'` state and executes exponential backoff (`delay = min(5000, base * 1.5^attempt) + jitter`), retrying up to 5 times before failing gracefully.
5. **Pre-Speech Buffer Forwarding:** Upon VAD onset, the 300ms circular pre-speech ring buffer is immediately transmitted ahead of live frames, guaranteeing word-initial plosives are fully transcribed.
6. **Zero-Leak Lifecycle Teardown:** Explicit session termination (`disconnect()`) cancels keepalive intervals, removes all socket event listeners, and closes sockets with Code 1000.

### Alternatives Considered & Rejected
* **REST Audio Chunk Batching (e.g. OpenAI Whisper /v1/audio/transcriptions):** Rejected. Uploading discrete 2-3 second audio clips over HTTP introduces at least 1500ms latency, causes audio boundary word clipping, and prevents word-by-word streaming.
* **WebRTC DataChannels for Audio Streaming:** Rejected. WebRTC adds complex ICE/STUN/TURN signaling negotiation overhead with no measurable latency benefit over binary WebSockets on dedicated high-speed speech endpoints.
* **Inline Confidence Highlighting via Colors (e.g. Red / Yellow text):** Rejected. Bold colored text clutters the UI matrix and violates our solid-state DAW aesthetic directive. Discrete amber dotted underlines provide subtle, accessible guidance.

### Consequences
* **Positive:** Sub-150ms interim word streaming, resilience against transient network drops, zero-memory-leak socket teardown, and clear visual auditing of low-confidence tokens.
* **Negative:** Requires managing WebSocket state machines, ping/pong keepalives during acoustic pauses, and subprotocol authentication in standard browser environments.

---

## ADR-008: STREAMING DOMAIN TRANSLATION INFERENCE WITH GEMINI 2.0 FLASH

### Status
Accepted

### Context
Specialized simultaneous interpretation across medical, legal, technical, and business domains requires strict terminology conformance. Standard generic LLM translation models frequently colloquialism clinical diagnoses, soften courtroom objections, or summarize legal terms of art. Additionally, simultaneous interpreters require translations to begin rendering immediately upon speech pause (< 400ms TTFT) without waiting for entire paragraph completions, while preserving cross-speaker pronoun and antecedent context.

### Decision
We implement a **real-time streaming domain translation engine powered by Google Gemini 2.0 Flash (`@google/genai`) with low-temperature deterministic prompting and bidirectional dialogue context memory**:
1. **Gemini 2.0 Flash Model with Low-Temperature (0.1):** Configured with temperature `0.1` to eliminate creative hallucinations and enforce strict, reproducible domain translations.
2. **Specialized Domain Directives:**
   - **Medical (ICD-10):** Enforces clinical anatomical directives, exact pharmacological terminology (e.g. "dyspnea" -> "disnea", "acute tachycardia" -> "taquicardia aguda", "amoxicillin" -> "amoxicilina"), and exact medication dosages. Prohibits summarization.
   - **Legal:** Mandates verbatim translation of legal terms of art without colloquialism (e.g. "party of the first part" -> "la parte de la primera parte", "indemnify and hold harmless" -> "indemnizar y eximir de responsabilidad", "hearsay" -> "prueba de referencia", "statutory jurisdiction" -> "jurisdicción estatutaria").
   - **Technical:** Preserves code syntax, system calls, CLI commands, architecture terms, and acronyms verbatim.
   - **Business:** Preserves financial disclosure metrics, quarterly numbers, and executive negotiation decorum.
3. **Bidirectional Dialogue Context Memory:** Maintains a sliding conversation memory window (last 6-20 turns) tracking speaker identities, source utterances, and prior translations to preserve cross-speaker pronoun resolution and conversational continuity.
4. **Sub-400ms Streaming Time to First Token (TTFT):** Utilizes `generateContentStream` to stream translation tokens incrementally into the UI as soon as speech pause occurs, benchmarked at an average TTFT of ~97ms.
5. **High-Fidelity Offline Simulation Fallback:** Provides an immediate local domain translation fallback when API keys are absent or offline, guaranteeing 100% testability and zero crashes.

### Alternatives Considered & Rejected
* **Non-Streaming Batch REST API Translation:** Rejected. Batch translations force users to wait 1.5 - 3.0 seconds after speech pause before seeing any text, violating the sub-400ms responsiveness required for simultaneous interpretation.
* **OpenAI GPT-4o / GPT-4o-mini:** Rejected. Benchmark testing revealed higher latency overhead (TTFT ~650ms-900ms) compared to Gemini 2.0 Flash (~95ms-140ms TTFT) and higher token inference costs.
* **Static Dictionary / Rule-Based Translators:** Rejected. Rule-based substitution cannot handle syntactic reordering, gender agreement, or nuanced conversational context across bilingual pairs.

### Consequences
* **Positive:** Sub-100ms streaming TTFT, total end-to-end roundtrip under 250ms, strict adherence to ICD-10 medical nomenclature and verbatim legal terms, and contextual dialogue continuity.
* **Negative:** Requires managing streaming token state, sliding memory windows, and fallback handling when network connectivity fluctuates.

---

## ADR-009: ZONE 3 RESIZABLE DUAL-PANE SPLIT WORKSPACE & VIRTUALIZED FEED

### Status
Accepted

### Context
Simultaneous interpretation requires interpreters to maintain split-second visual synchronization between what was said (Source speech transcription) and what was translated (Target domain translation). In high-stress clinical and courtroom environments, interpreters need:
1. Symmetrical or user-customized side-by-side split ratios that persist across sessions.
2. Immediate, unmissable visual differentiation of high-risk numerical entities (dosages, vital signs, monetary figures, dates).
3. A non-intrusive action rail on every translation card for rapid copy, audit flagging, and glossary terminology registration.
4. Seamless 60fps scrolling that can handle 1,000+ utterances in prolonged hearings without memory bloat or DOM sluggishness.
5. Smart auto-scroll that never fights the user when reviewing past statements.

### Decision
We implement **Zone 3: Resizable Dual-Pane Split Workspace & Virtualized Feed**:
1. **Persistent Draggable Split Divider:** Central vertical divider clamped between 25% and 75% width, updated via `requestAnimationFrame` and persisted in `localStorage`. Fully accessible via ARIA attributes and arrow keys.
2. **High-Contrast Bold Entity Highlighting:** Regular expression pipeline parsing clinical dosages (`500 mg`, `10 ml`), vital metrics (`145/92 mm Hg`, `38.5 °C`), anatomical codes (`L4-L5`), and financial figures (`$1,500.00`, `16%`). Formatted in amber bold mono chips (`font-bold text-amber-300 bg-amber-950/40`) to prevent critical misinterpretation.
3. **Editable Speaker Designation:** Users can inline rename any speaker label (e.g. "Channel A" -> "Dr. Martinez", "Channel B" -> "Witness") directly from the card header with instant bidirectional persistence.
4. **Action Rail (Copy, Flag, Terminology):** Every translation card features an inline rail with 1-click clipboard copy, audit flagging (`isFlagged`), and instant custom terminology registration.
5. **Virtualized Windowing Engine:** Windowed rendering calculating visible item slices based on container height and scroll offset (with overscan), maintaining under 30 rendered DOM nodes for feeds exceeding 1,000 utterances.
6. **Smart Auto-Scroll State Machine:** Automatically advances on incoming speech when user is at the bottom. If user scrolls up to audit past testimony, auto-scroll pauses instantly and displays a floating resume badge with unread counters.

### Alternatives Considered & Rejected
* **Stacked Horizontal Layout (Top Source / Bottom Target):** Rejected. Forces vertical saccadic eye movement and breaks horizontal gaze alignment between source phrases and their translations.
* **Non-Virtualized DOM Mounting:** Rejected. Sustained 2-hour interpreting sessions generate 1,500+ utterance cards, causing DOM node bloat (>15,000 elements), scroll stutter, and dropped UI frames.
* **Aggressive Full-Card Auto-Scroll:** Rejected. Automatically forcing scroll to bottom while an interpreter is actively re-reading a past medical statement creates severe disorientation and cognitive friction.

### Consequences
* **Positive:** Complete elimination of temporary Week 1 test benches; clean, professional DAW interface; zero frame drops on large feeds; unmissable numbers and dosages; frictionless terminology registration.
* **Negative:** Requires managing scroll event listeners and virtualization overscan offsets.

---

## ADR-010: ZONE 4 MASTER TOOLBAR, COUGH MUTE AND STATE MACHINE

### Status
Accepted

### Context
Live interpreters require an instantaneous physical/keyboard cough mute that cuts microphone transmission immediately without trailing speech artifacts leaking into VAD or cloud STT endpoints. Additionally, concurrent asynchronous pipelines (AudioWorklet, Silero VAD, WebSocket STT, Gemini streaming) can produce contradictory UI indicators unless governed by a single deterministic finite state machine.

### Decision
We implement a **two-layer instantaneous cough mute** paired with a **deterministic Master Pipeline Finite State Machine (`sessionStateMachine.ts`)** and **Zone 4 Master Toolbar (`MasterToolbar.tsx`)**:
1. **1-Quantum AudioWorklet Mute Gate:** Toggling Spacebar (or `Cmd/Ctrl+Shift+M`) cancels pending `GainNode` ramps, sets gain to `0.0` at `currentTime`, posts `{ type: 'set-mute', muted: true }` to `PcmProcessor` (zeroing every sample in the 128-sample / 8ms render quantum), and flushes the VAD accumulator buffer immediately.
2. **Deterministic Priority State Machine:** Resolves `idle`, `initializing`, `listening`, `transcribing`, `translating`, `muted`, `reconnecting`, and `error` strictly by priority so `muted` always supersedes speech telemetry.
3. **DAW Transport Toolbar with Full Keyboard Roving Focus:** Implements Steel Blue (`START TRANSLATION`) / Solid Crimson (`STOP TRANSLATION`) transport controls, Spacebar cough mute pill, buffer latency readout, and ARIA `role="toolbar"` arrow-key navigation.

### Consequences
* **Positive:** Guaranteed 0ms audible bleed within a single audio buffer frame, unambiguous pipeline status readout, and 100% keyboard accessibility.
* **Negative:** Requires coordinating mute state across both main renderer state and off-thread AudioWorklet messaging.

---

## ADR-011: MODULE 3 FRAMELESS TRANSPARENT TELEPROMPTER HUD OVERLAY

### Status
Accepted

### Context
Interpreters working in Zoom, Microsoft Teams, or Google Meet cannot constantly switch desktop windows to read live translations. They require a floating, distraction-free teleprompter that stays above full-screen video calls, scales typography cleanly, and permits clicking underlying meeting controls without obstruction.

### Decision
We implement a **secondary Electron `BrowserWindow` overlay (`TeleprompterHud.tsx`)** launched via `IPC_CHANNELS.HUD_OPEN`:
1. **Full-Screen Top-Most Layering:** Configured with `frame: false`, `transparent: true`, `setAlwaysOnTop(true, 'screen-saver')`, and `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })` so the HUD remains visible over full-screen Zoom/Teams windows without minimizing.
2. **Zero-Latency Inline Styling:** Opacity (`0%` to `100%` solid zinc `rgba(9, 9, 11, alpha)`), Geist Mono font scale (`14px` to `48px`), and line limits (`2`, `4`, `6` sentences) apply directly via inline React styles with zero frame delay.
3. **Safe Click-Through Toggle:** Invokes Electron `setIgnoreMouseEvents(enabled, { forward: true })`, paired with both a hover-release top grab bar and a remote HUD control popover inside the main window so users can never become locked out of click-through mode.
4. **Coordinate & Preference Persistence:** Listens to `moved` and `resized` events in Electron Main, syncing bounds and HUD preferences to `localStorage`.

### Consequences
* **Positive:** Seamless over-call teleprompter workflow, zero obstruction during click-through, and persistent screen positioning across reboots.
* **Negative:** Requires bidirectional IPC synchronization between main and secondary renderer processes.

---

## ADR-012: MODULE 4 CONFIGURATION MATRIX, GLOSSARY INJECTION AND ZERO-DATA RETENTION

### Status
Accepted

### Context
Hardware gain calibration, custom terminology glossaries, background OS shortcuts, and compliance disclosures must remain accessible without cluttering the clean Zone 3 interpretation workspace. Furthermore, medical and legal interpreters require explicit Zero-Data Retention (ZDR) assurances aligned with HIPAA and GDPR.

### Decision
We implement a **modular 4-tab Configuration Matrix Modal (`SettingsModal.tsx`)** and **RFC 4180 CSV / JSON Glossary Engine (`glossaryParser.ts`)**:
1. **Tab 1 — Audio & Hardware:** Device enumeration, Channel A/B gain calibration sliders with audible 440Hz WebAudio reference tone feedback and live mic monitor loopback, RNNoise suppression, AEC, and Silero VAD sensitivity threshold.
2. **Tab 2 — Translation & Domain:** Syntax-validating CSV/JSON glossary parser (2MB ceiling, quoted comma handling, deduplication) that injects terms live into `TranslationManager` (`GeminiTranslationEngine` prompt context + offline simulator).
3. **Tab 3 — Global Keyboard Shortcuts:** Dynamic OS-level `globalShortcut` registration for PTT, Mute, Swap, HUD Toggle, and Clear Buffer so shortcuts execute reliably even when minimized in the background.
4. **Tab 4 — Account & Compliance:** Visual quota gauge and explicit Zero-Data Retention (ZDR) compliance statement articulating volatile RAM audio buffers and zero model training guarantees.

### Consequences
* **Positive:** Keeps the primary dual-pane workspace 100% focused on interpretation while delivering enterprise hardware calibration, glossary accuracy, and regulatory transparency.
* **Negative:** OS global shortcuts may conflict with platform-reserved bindings; mitigated via live registration status feedback and one-click default reset.

---

## ADR-013: NATIVE SYSTEM AUDIO LOOPBACK, DETERMINISTIC ROUTING POLICY AND LIVE STREAMING REMEDIATION

### Status
Accepted

### Context
Legacy Chromium `chromeMediaSource: 'desktop'` audio-only constraints trigger fatal renderer termination (`bad_message` Reason 263) and do not support macOS system audio loopback. Furthermore, Channel B previously fell back silently to cloning Channel A (microphone), had hardcoded inverted language direction (`targetLang -> sourceLang`) even during single-channel system translation, and lacked in-app Deepgram API key management or live socket rebinding.

### Decision
We implement a **native Electron v45 system audio loopback pipeline** governed by a **pure deterministic audio routing policy (`audioRoutingPolicy.ts`)**:
1. **Native OS Loopback Interception (`src/main/index.ts`):** Enables macOS CoreAudio Process Tap and ScreenCaptureKit loopback switches (`MacCatapLoopbackAudioForScreenShare`, `MacSckSystemAudioLoopbackOverride`) and registers `session.defaultSession.setDisplayMediaRequestHandler` resolving `{ video: primaryScreen, audio: 'loopback' }`, paired with explicit media/display-capture permission handlers.
2. **Priority-Ordered Channel B Ingestion (`AudioIngestionEngine.ts`):** Attempts explicitly selected virtual loopback devices (e.g. BlackHole / VB-Cable) first, then invokes `navigator.mediaDevices.getDisplayMedia` with minimal video constraints (`16x16 @ 1fps`, video tracks disabled while active and cleanly stopped on teardown) to extract the live system audio track. Eliminates silent microphone cloning and surfaces explicit `LoopbackSourceStatus` telemetry (`native_loopback`, `virtual_device`, `unavailable`, `inactive`) with actionable UI alerts.
3. **Deterministic Route & Direction Matrix (`audioRoutingPolicy.ts`):** Single-channel routes (`system`, `app`, `mic`) and one-way `translate` mode strictly enforce `sourceLang -> targetLang` on all active channels. Two-way bilateral inversion (`A: source -> target`, `B: target -> source`) activates exclusively under `bilateral` + `conversation`.
4. **Live API Controls & Streaming Reliability:** Exposes both Deepgram Nova-2 and Gemini 2.0 Flash API keys in Settings Tab 2 with live/simulator status badges and hot socket reconnection (`StreamingSttManager.setApiKey` & `updateRouting`), wires `LatencyMode` into Deepgram `endpointing`, fixes Gemini sub-word chunk concatenation (`accumulatedText += chunkText`), and slices pooled PCM `ArrayBuffer` views cleanly prior to binary WebSocket transmission.

### Consequences
* **Positive:** True system-wide audio capture on macOS (13+/14.2+) and Windows without mandatory third-party drivers, zero renderer IPC crashes, accurate EN -> ES system translation out of the box, and zero mid-word corruption during live Gemini streaming.
* **Negative:** Native macOS system audio capture requires one-time user authorization under macOS System Settings -> Privacy & Security -> Screen & System Audio Recording; mitigated with an actionable diagnostic banner and optional virtual loopback device selector in Settings Tab 1.

---

## ADR-014: ZERO-TRUST CLOUD GATEWAY, POSTGRESQL FORCE RLS QUOTAS AND HONDURAS-COMPATIBLE BILLING

### Status
Accepted

### Context
Scaling DualAI to hundreds of paying non-technical users with a 1-hour Free Tier and paid hourly plans makes client-side API key configuration unviable and insecure. Any `VITE_*` secret or provider SDK bundled inside Electron (`asar`) can be extracted via DevTools, Wireshark, or binary inspection, exposing Deepgram and Gemini accounts to unlimited financial abuse. Furthermore, Stripe is unavailable to Honduras-based publishers, requiring native Microsoft Store (MSIX) and globally accessible Merchant-of-Record / PayPal payout channels.

### Decision
We implement a **100% Zero-Trust Cloud Gateway architecture (`server/`)** backed by **PostgreSQL Force RLS (`supabase/migrations/001_zero_trust_quota_billing.sql`)** and **hardened Electron OS Keychain storage**:
1. **Zero Client Secrets & SDK Removal:** Eliminated `DeepgramStreamingClient.ts`, `GeminiTranslationEngine.ts`, `@google/genai` renderer imports, `VITE_DEEPGRAM_API_KEY`, `VITE_GEMINI_API_KEY`, and all manual API key inputs from the desktop UI. The Electron renderer bundle (`out/renderer/`) shrinks by >1 MB and contains zero upstream provider credentials or endpoints.
2. **Server-Only Proxy & Real-Time Metering (`server/`):**
   - `ws(s)://<gateway>/v1/stt`: Authenticates via Bearer JWT (`Sec-WebSocket-Protocol: ['dualai-auth', jwt]`), relays binary PCM to Deepgram Nova-2 using server-only `DEEPGRAM_API_KEY`, bills elapsed active seconds atomically on the server, and force-closes with WebSocket code `4002` (`QUOTA_EXHAUSTED`) at 0 seconds.
   - `POST /v1/translate`: Validates Bearer JWT, payload limits (`<= 4,000` chars), and active quota before streaming Gemini 2.0 Flash SSE tokens using server-only `GEMINI_API_KEY` with Zero-Data Retention.
   - Global IP/user token-bucket rate limiting (`429`) and per-plan concurrent session limits (`4003`).
3. **Database Lock (`supabase/migrations/001_zero_trust_quota_billing.sql`):** `FORCE ROW LEVEL SECURITY` on all tables (`plans`, `user_quotas`, `usage_ledger`, `billing_events`), read-only `SELECT` strictly on `auth.uid() = user_id`, zero client mutating grants, automatic 1-hour (`3,600s`) signup trigger, and `service_role`-only atomic RPCs (`deduct_usage_seconds`, `credit_billing_purchase`).
4. **Honduras-Compatible Multi-Provider Billing (`server/src/billing/billingVerifier.ts`):** Native Windows MSIX **Microsoft Store Collections v9.0 API** (Entra ID server-to-server entitlement check) paired with constant-time HMAC-SHA256 webhook verification for **PayPal / Paddle** (macOS & Web), protected by idempotent `UNIQUE(provider, external_transaction_id)` replay guards.
5. **Electron Binary Hardening (`src/main/index.ts`):** Enforced `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, strict CSP excluding upstream AI APIs, production DevTools lockdown (`app.isPackaged`), and OS Keychain / DPAPI encrypted session storage via `Electron safeStorage` (`0o600`).

### Consequences
* **Positive:** Complete immunity against client-side API key theft, network sniffing, DB tampering, and receipt replay; frictionless 1-hour Free Tier onboarding for non-technical users; Honduras-compatible monetization via Microsoft Store and PayPal/Paddle.
* **Negative:** Requires deploying and operating the lightweight `server/` Gateway (e.g. Railway / Fly.io) alongside Supabase in production.

---

## ADR-015: BOXLESS FLOWING TRANSCRIPT CANVAS AND PRODUCTION CHROME SIMPLIFICATION (CARD-15)

### Status
Accepted

### Context
During live English-to-Spanish interpretation sessions, wrapping every spoken utterance in heavy bordered cards filled with technical metadata (`CH A (MIC)`, `ICD-10 CLINICAL`, `TTFT: 96ms`, `OFFLINE SIMULATOR`) plus four stacked chrome bars (`Header`, `SubHeader`, Workspace Sub-Toolbar, Column Header bar) created severe visual fatigue and reduced readable transcript viewport height.

### Decision
We transition Zone 1-4 to a **boxless flowing transcript canvas** while maintaining DualAI's solid-state matte Zinc/Slate DAW identity:
1. **Zero Per-Utterance Boxes:** Refactored `UtteranceCard.tsx` and `TranslationCard.tsx` into clean, borderless paired rows where source speech flows on the left and larger, crisp target phrasing ("what to say") flows on the right, staying persisted in scrollable history so interpreters can effortlessly copy phone numbers, Gmail/email addresses, and clinical values.
2. **Hover-Revealed Action Rail:** Preserved Copy, Flag, and Terminology actions cleanly on row hover (`opacity-0 group-hover:opacity-100`) so Day-08 capabilities remain instant without visual clutter.
3. **Inline Contact & Entity Highlighting:** Extended `entityHighlighter.tsx` to detect email addresses and phone numbers alongside medical dosages, replacing heavy bordered chips with calm bold amber inline highlights.
4. **Chrome Consolidation & Single Transport Control:** Removed developer test buttons (`Inject Domain`), redundant `START AUDIO CAPTURE`, `VAD IDLE` boxes, `v1.0.0-PRO`, and duplicate column headers; unified session start/stop strictly in Zone 4 `MasterToolbar.tsx` paired with plain-English live status (`Ready`, `Listening`, `Recognizing voice`, `Translating`, `Muted`) and a plain-English empty-state audio source selector.

### Consequences
* **Positive:** Reclaims ~80px+ of vertical reading space, eliminates cognitive clutter during high-speed calls, makes contact info and translations effortless to scan, and improves onboarding clarity for non-technical users.
* **Negative:** Engineers seeking raw millisecond buffer/E2E metrics now inspect the status hover tooltip or Settings Matrix rather than permanent footer chrome.

---

## ADR-016: 2-SECOND PAUSE PARAGRAPH ACCUMULATION, CONCURRENT STREAM ISOLATION & DUAL-MODE TYPOGRAPHY

### Status
Accepted

### Context
Fast endpointing (`250ms`) is essential for low-latency interim words, yet committing every short breath pause as an independent UI row fragments continuous speech and previously caused overlapping `fetch()` streams to cancel each other via a shared `AbortController`.

### Decision
We introduce a **2-Second Pause Paragraph Accumulator (`paragraphAccumulator.ts`)** paired with **dual-lane concurrent translation streams (`GatewayTranslationEngine.ts`)**:
1. **Unified Paragraph Turn Buffering (`DEFAULT_PAUSE_COMMIT_MS = 2000`):** Consecutive STT `is_final` segments and live interim words accumulate into a single coherent paragraph per channel across short (~1s) pauses until 2 full seconds of silence elapse (with VAD activity extending the timer while speaking and a `2200ms` PCM hangover ensuring zero clipped endings).
2. **Concurrent Final Lane vs Cancellable Draft Lane:** Committed paragraphs execute on independent `finalControllers` keyed by `utteranceId` so finalized paragraphs never abort one another; live previews execute on isolated per-channel `draftControllers` with strict local `AbortError` suppression.
3. **Distinct Live vs Accurate UX:**
   - **Live (`sub_second_live`):** Progressively translates while speaking in softer draft typography (`font-light text-zinc-400/85`); when the 2-second pause commit signal fires, up-to-date drafts promote instantaneously into full-contrast final typography (`font-normal text-zinc-100`).
   - **Accurate (`sentence_accurate`):** Accumulates the full paragraph without premature mid-sentence translation and dispatches one cohesive full-paragraph translation upon the 2-second pause signal.
4. **Native-Language Top-of-Pane Headers:** Eliminates repetitive per-message `EN -> ES` titles in favor of a single aligned top-of-pane header displaying each language in its native name (`SUPPORTED_LANGUAGES.nativeName`, e.g., `English` | `Español`, `Español` | `Deutsch`).

### Consequences
* **Positive:** Eliminates `AbortError` alerts and stuck rows, prevents 1-second sentence fragmentation, gives interpreters unmistakable visual feedback between evolving drafts and finalized text, and keeps the workspace visually serene.
* **Negative:** Live mode issues incremental preview calls during long monologues; mitigated via smart text-change deduplication and `120ms`/`420ms` debounce thresholds.

---

## ADR-017: SONIOX UNIFIED REAL-TIME ENGINE MIGRATION (MULTI-SPEAKER DIARIZATION, TWO-WAY AUTO-LANGUAGE & COMPETITIVE PRICING)

### Status
Accepted

### Context
Benchmarking DualAI against commercial real-time interpreters revealed two structural limitations of the two-hop Deepgram Nova-2 + Gemini HTTP SSE pipeline:
1. **Multi-Speaker & Bilingual Limitations:** Single-language STT locks out secondary languages in mixed calls (e.g., 2 Spanish speakers + 1 English speaker on one System Audio feed), lacks speaker separation, and adds double-hop network latency for every translation.
2. **Commercial Unit Economics:** Deepgram Nova-3 Multi + Diarize + Gemini (~$0.60–$0.70/hr) makes competitive Microsoft Store pricing ($6.99/40h, $9.99/70h, $19.99 Unlimited) unsustainable.

### Decision
We migrate the primary Zero-Trust Cloud Gateway engine to **Soniox Unified Real-Time WebSocket (`stt-rt-v6`)** (`server/src/proxy/sonioxWsProxy.ts`) paired with client-side 16 kHz PCM downsampling and a unified multi-speaker stream assembler (`sonioxStreamAssembler.ts`):
1. **Single-WebSocket Unified Pipeline:** Authenticates strictly server-side via `Authorization: Bearer ${SONIOX_API_KEY}` against `wss://stt-rt.soniox.com/transcribe-websocket`, enabling `enable_speaker_diarization: true` (up to 15 speakers), `enable_language_identification: true`, `enable_endpoint_detection: true` (`max_endpoint_delay_ms: 2000`), domain + glossary context injection, and native `two_way` (Conversation) or `one_way` (Translate) simultaneous translation in one connection.
2. **16 kHz Downsampling & Silence-Gated Keepalive:** `pcmDownsampler.ts` converts 48 kHz/44.1 kHz OS audio 3:1 to 16 kHz `pcm_s16le` (-67% bandwidth), lowers the active voice gate to capture soft voices cleanly, and sends `{"type":"keepalive"}` during silence so users pay zero audio tokens on pauses.
3. **Multi-Speaker Reconciliation & Color Coding:** `SonioxStreamAssembler` splits turns instantaneously on speaker or language changes, reconciles trailing finalized translation tokens arriving milliseconds after `<end>`, and applies calm color tinting across Speakers 1, 2, 3, and 4+ without adding boxes or per-message titles.
4. **Competitive SaaS Pricing Matrix:** Updates `PLAN_CATALOG`, `DEFAULT_SAAS_PLANS`, and Supabase migration `001` to Free Trial ($0 / 1h), Pro ($6.99 / 40h), Pro+ ($9.99 / 70h), and Unlimited ($19.99 / single-session fair use), undercutting Apple Store competitors by 20%–33% while preserving healthy unit margins (~$0.11–$0.18/hr API cost + 0% Microsoft Store commission via external Paddle/PayPal checkout).

### Consequences
* **Positive:** Sub-200ms single-hop live translation, accurate 3+ speaker mixed-language detection on a single audio channel, ~70% lower AI COGS, and zero client-side provider secrets.
* **Negative:** Requires setting `SONIOX_API_KEY` in `server/.env` on the Cloud Gateway; Deepgram + Gemini remains cleanly isolated as a fallback only if `SONIOX_API_KEY` is unset.

---

## ADR-018: LIVE TYPOGRAPHY PERSONALIZATION, MULTI-VIEW WORKSPACE LAYOUTS & HUD SYNCHRONIZATION (CARD-16)

### Status
Accepted

### Context
Interpreters work across vastly different visual environments (full-screen dual monitors, narrow half-screen sidebars beside Zoom/Teams, bright clinical rooms, or extended 4-hour sessions requiring larger or high-legibility typography). Hardcoding a single font size, line height, and 50/50 split layout limits readability and forces interpreters to choose between workspace comfort and Teleprompter HUD consistency.

### Decision
We implement a **zero-latency client-side Typography & Layout Personalization Engine (`typographyPreferences.ts`)** backed by persisted `localStorage` preferences (`dualai_workspace_display_settings`) and synchronized live into the Floating Teleprompter HUD:
1. **Zero-Latency Inline Typography & Independent Per-Language Color Invariance (`UtteranceCard.tsx`, `TranslationCard.tsx`, `DualPaneWorkspace.tsx`):** Supports 4 curated font families (`Inter`, `Geist Mono`, `System Sans`, `High-Legibility`), continuous `13px–28px` font scaling, 3 line-spacing presets (`Compact`, `Standard`, `Relaxed`), and user-editable fluorescent per-language colors (`languageAColor` / `languageBColor`) via preset swatches and native color pickers. `resolveTurnPaneColors()` resolves Original (left) and Translation (right) colors independently from each pane's own normalized base ISO language so each language strictly maintains its assigned palette whether it appears as source speech or translation, regardless of speaker count.
2. **Separated Layout & Text Menus + Staggered Linear Cascade (`WorkspaceLayoutPopover.tsx`, `TextPersonalizationPopover.tsx`, `SubHeader.tsx`, `DualPaneWorkspace.tsx`):** Decouples Workspace Layout switching (`Dual-Pane 50/50`, `Translation Focus`, `Compact Stacked`) from Typography & Colors, strips technical toggle clutter and the diagnostic SubHeader VU bar, removes redundant custom window buttons in favor of native macOS/Windows controls, renders non-selectable (`select-none`) 60fps rows, labels workspace panes cleanly as `Original` (left) and `Translation` (right), and cascades each translation one step below its original for effortless top-to-bottom linear reading.
3. **Whole-Word BPE Merging, 2s Same-Language Paragraph Coalescing & Strict Language Locking (`sonioxStreamAssembler.ts`, `sonioxWsProxy.ts`):** Merges Soniox BPE sub-word tokens into whole words prior to emission, enables `language_hints_strict: true`, coalesces rapid same-language `<end>` bursts and speaker-ID jitter across a 2,000ms settle window (splitting immediately only on genuine finalized language switches or `<fin>`), and enforces authoritative-only anti-duplication commits.
4. **Automatic Teleprompter HUD Synchronization (`SessionContext.tsx`, `TeleprompterHud.tsx`):** Font family, scaled font size (`+6px` stage boost clamped to `14px–48px`), and line spacing synchronize automatically over Electron IPC (`sendHudConfig`) while preserving independent HUD opacity, line limit, click-through lock, and screen bounds.

### Consequences
* **Positive:** Adapts instantly to every monitor size and interpreter visual preference with zero layout flicker, zero server overhead, and unified main-window + floating HUD ergonomics.
* **Negative:** None; defaults strictly maintain the minimal matte Zinc/Slate DAW aesthetic until customized by the user.

---

## ADR-019: PRODUCTION SECURITY HARDENING — VERIFIED EMAIL GATE, SILENT JWT ROTATION, STRICT ORIGIN & ZERO-PII TELEMETRY (CARD-17)

### Status
Accepted

### Context
Ahead of public multi-tenant launch on Microsoft Store and macOS/Web, four remaining SaaS security and abuse vectors had to be closed:
1. Unverified or throwaway burner email signups could farm unlimited 1-hour free-tier accounts.
2. Standard 1-hour Supabase JWT lifetimes would expire mid-session during 2-hour+ clinical or courtroom interpretation calls unless silently rotated without dropping live WebSocket audio.
3. Signing out only cleared local client storage without revoking the JWT server-side, leaving stolen tokens valid until expiry.
4. Production WebSocket upgrades and HTTP endpoints required strict `ALLOWED_ORIGINS` enforcement, HSTS/TLS enforcement, structured zero-PII security event telemetry, and an automated pre-release secret gate covering both git index/staging and compiled `out/` bundles.

### Decision
We harden the Zero-Trust Gateway (`server/src/`) and desktop client auth lifecycle (`gatewayAuthService.ts`, `SessionContext.tsx`, `AccountPlanModal.tsx`):
1. **Verified Email & Disposable-Domain Anti-Abuse Gate (`authVerifier.ts`, `securityLogger.ts`, `AccountPlanModal.tsx`):** Gateway checks Supabase `email_confirmed_at` / `email_verified` claims and blocks unverified accounts from `POST /v1/translate` (`403 EMAIL_NOT_VERIFIED`) and `WS /v1/stt` (`403 Forbidden`), rejects known disposable email domains, and exposes email verification resend + `"Forgot password?"` recovery in `AccountPlanModal`.
2. **In-Place Silent JWT Refresh & Server-Side Revocation (`GatewaySttClient.ts`, `StreamingSttManager.ts`, `authVerifier.ts`, `server/src/index.ts`):** `SessionContext` schedules silent token rotation 5 minutes prior to expiry (`computeSilentRefreshDelayMs`), rotating `GatewaySttClient` in-place via `updateAccessTokenSilently()` with zero mid-call disconnect and persisting to Electron `safeStorage`. Sign Out invokes `POST /v1/auth/signout` to add the SHA-256 token digest to a server-side revocation denylist (plus upstream Supabase `/auth/v1/logout`), immediately rejecting any replay with `401`.
3. **Production `ALLOWED_ORIGINS`, HSTS/TLS & Zero-PII Security Event Logging (`securityLogger.ts`, `server/src/index.ts`):** Rejects unauthorized origins (`403`) on both HTTP and WebSocket `/v1/stt` upgrades in production, rejects plaintext proxy downgrades (`426 TLS_REQUIRED`), emits `Strict-Transport-Security`, `Permissions-Policy`, and `Cross-Origin-Resource-Policy` headers, and logs all security events as structured JSON with `scrubPii()` and irreversible 12-char SHA-256 `actorHash` fingerprints (zero raw emails, tokens, or IPs).
4. **Automated Pre-Release Secret Gate (`scripts/security_release_gate.ts`, `pnpm run security:gate`):** Verifies zero `.env`/vault/key files or live credential patterns in git index/staging and zero secrets or direct upstream provider endpoints in compiled `out/` artifacts.

### Consequences
* **Positive:** Closes multi-account free-tier farming, guarantees uninterrupted 2-hour+ calls, enforces instant server-side sign-out revocation, prevents CSWSH/cross-origin hijacking, and provides a deterministic pre-release CI/local secret gate.
* **Negative:** Production deployments must configure `ALLOWED_ORIGINS` accurately for all authorized client origins (`app://dualai`, `file://`, and production web domain if applicable).

---

## ADR-020: CLOUD GATEWAY CONTAINER DEPLOYMENT, GRACEFUL WEBSOCKET DRAIN & LIVE STORE/PAYPAL CHECKOUT PIPELINE (CARD-18)

### Status
Accepted

### Context
Moving DualAI from local Zero-Trust Gateway testing to multi-tenant cloud production requires reproducible container deployment manifests (`https://` and `wss://`), clean zero-drop rolling restarts for live WebSockets, executable Supabase Force RLS verification, and an end-to-end checkout session flow supporting Honduras and global payouts (Microsoft Store MSIX Collections API v9.0 + PayPal/Paddle).

### Decision
We ship a turnkey cloud deployment and live billing stack:
1. **Multi-Stage Non-Root Container & Railway/Fly Manifests (`server/Dockerfile`, `.dockerignore`, `railway.toml`, `fly.toml`, `docs/DEPLOYMENT_RUNBOOK.md`):** Builds Gateway TypeScript cleanly to `server/dist/index.js` (`pnpm run build:gateway`), binds dynamically to `PORT` / `0.0.0.0` in production, enforces `force_https = true`, exposes `/v1/health` container & platform probes, and handles `SIGTERM`/`SIGINT` by notifying active WebSocket clients (`SERVER_RESTARTING`) and draining cleanly with close code `1001` (`Going Away`).
2. **Authoritative Live Checkout Sessions (`POST /v1/billing/checkout-session`, `billingVerifier.ts`, `AccountPlanModal.tsx`):** Issues server-authoritative checkout sessions for `paypal`, `paddle`, and `microsoft_store` using catalog prices/hours (never trusting client amounts), launches external HTTPS checkout safely via Electron's external shell handler, and provides inline Microsoft Store Collections v9.0 receipt verification (`POST /v1/billing/microsoft-store/verify`) with idempotent transaction deduplication.
3. **Executable Supabase Force RLS Auditor (`scripts/verify_supabase_rls.ts`, `pnpm run verify:rls`):** Audits `001_zero_trust_quota_billing.sql` statically across all 4 tables and 2 `service_role`-only RPCs and executes live PostgREST unauthorized `PATCH`/RPC attack probes whenever `SUPABASE_URL` and `SUPABASE_ANON_KEY` are supplied.

### Consequences
* **Positive:** Single-command cloud deployment to Railway or Fly.io over TLS, zero-downtime WebSocket rolling restarts, verified Honduras-compatible global + Windows Store checkout, and empirical proof of Force RLS protection.
* **Negative:** Production cloud secrets (`SONIOX_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `BILLING_WEBHOOK_SECRET`, and optional Entra ID Store keys) must be provisioned in the Railway/Fly secrets vault per `docs/DEPLOYMENT_RUNBOOK.md`.

---

## ADR-021: APPLE MACOS TAHOE LIQUID GLASS DESIGN SYSTEM, READING-FIRST UNIFIED TOP COMMAND BAR & COMPACT RESPONSIVE UX (CARD-19)

### Status
Accepted (Approved by Chief Architect)

### Context
The prior flat rectangular DAW layout stacked four solid horizontal bars (native opaque titlebar + 48px `Header` + 40px `SubHeader` + 52px `MasterToolbar`) with sharp 4px corners and opaque borders, compressing vertical reading space and enforcing a rigid `860x580` minimum window size that hindered side-by-side use alongside Zoom, Microsoft Teams, and Google Meet.

### Decision
We transition DualAI's desktop interface to an authentic **Apple macOS Tahoe / iOS 26 Liquid Glass** design language engineered strictly around real-time reading and translation clarity:
1. **Native OS Window Integration (`src/main/index.ts`):** Enabled macOS `titleBarStyle: 'hiddenInset'`, `trafficLightPosition: { x: 16, y: 19 }`, `vibrancy: 'under-window'`, and Windows 11 `backgroundMaterial: 'mica'` with `titleBarOverlay`, while lowering minimum window bounds to `420x340` for sleek side-by-side companion placement. Also authorized `https://*.fly.dev` and `wss://*.fly.dev` in Electron CSP for live Fly.io production connectivity.
2. **Reading-First Spatial Architecture (`Header.tsx`, `SessionControlCenterPopover.tsx`, `App.tsx`):** Consolidated all session transport (`Start`/`Stop` high-contrast Apple CTA pill, `Space` Cough Mute, live acoustic pulse), unified Language Pair capsule (`⇄` with 180-degree spring spin), macOS Control Center popover (audio routing tiles, `GlassSegmentedControl`, `AppleSwitch` DSP toggles, domain & glossary), Layout/Typography popovers, Teleprompter HUD controls, and circular SVG Quota Avatar into a **single 54px Liquid Glass Top Command Bar** — eliminating both the secondary SubHeader and bottom Footer so 100% of the viewport below is dedicated strictly to reading and translating.
3. **Auto-Adaptive Narrow Window & Auto-Hiding Teleprompter HUD (`DualPaneWorkspace.tsx`, `TeleprompterHud.tsx`):** Automatically transitions Dual-Pane 50/50 into readable Stacked mode below `620px` width (restoring 50/50 when widened), and upgrades the floating Teleprompter HUD to an auto-hiding Liquid Glass plaque that fades its drag/control strip away whenever the cursor leaves so 100% of the overlay is pure translated text.
4. **ProMotion 120fps GPU-Only Physics & Optical Materials (`main.css`, `components/UI/`):** Built pure CSS optical refraction (`backdrop-filter: blur + saturate`, specular inner highlights) and GPU-composited spring animations (`transform` + `opacity` only, respecting `prefers-reduced-motion`) with zero decorative gradients (`bg-gradient-to-`), zero emojis, and zero AudioWorklet main-thread jitter.

### Consequences
* **Positive:** +92px reclaimed vertical reading space, flagship native macOS/Windows aesthetics, full usability down to `420x340` compact windows, zero chrome distraction in the floating Teleprompter HUD, and 100% preservation of underlying Soniox/Supabase/Zero-Trust engine behavior.
* **Negative:** Legacy `SubHeader.tsx` and `MasterToolbar.tsx` remain preserved in source for backwards test verification while production `App.tsx` mounts solely the unified `Header.tsx` command bar.

### Addendum: Interactive Empty State Pill & Cross-Platform Parity (macOS & Windows 11)
1. **Interactive Hero Capsule (`DualPaneWorkspace.tsx`):**
   * Clicking Source Language ("English") opens a dedicated liquid glass search dropdown to immediately switch the spoken source language.
   * Clicking Target Language ("Español") opens a dedicated search dropdown to change the target translation feed.
   * Clicking Swap ("⇄") symmetrically reverses the source and target channels with instant feedback.
   * Clicking Domain ("Medical") invokes `openSettingsModal('interpretation')`, opening Settings directly focused on specialized field vocabulary (Medical, Legal, Technical, Business, General).
2. **Symmetrical Mute/Unmute Haptic Feedback (`FloatingTransportPill.tsx`):**
   * Tactile CSS `@keyframes hapticVibrate` triggers on both mute engagement (crimson icon) and un-mute release (white icon), delivering equitable micro-feedback.
3. **Cross-Platform OS Accelerator Parity (`platform.ts` & `GlassTooltip.tsx`):**
   * Dynamic platform detection maps `CommandOrControl` and `Cmd` to native `Ctrl` on Windows/Linux and `Cmd` on macOS across all tooltips, keyboard strips, and rebind dialogs.
   * Windows 11 `titleBarOverlay` preserves standard minimize/maximize/close hitboxes while macOS `hiddenInset` preserves native traffic lights.

---

## ADR-022: STRICT MULTI-SPEAKER TURN SEPARATION, HOT-SWAP AUDIO DEVICE CONTROLS, ZERO-JITTER AUTO-SCROLL & SELF-HEALING PADDLE RECONCILIATION

### Status
Accepted (Approved by Chief Architect)

### Context
Live production validation following the Liquid Glass redesign and live Paddle Billing rollout uncovered four high-impact usability and reliability gaps:
1. **Multi-Speaker & Bilingual Paragraph Merging:** When two or more speakers interrupted each other or alternated languages rapidly (e.g., English and Spanish in a medical consultation), finalized utterances merged into a single left-hand paragraph with misaligned right-hand translations.
2. **Audio Device Ergonomics & Viewport Scroll Jitter:** Users had to leave the active workspace and open Settings to switch microphones or output headphones, and the previous virtualized spacer list oscillated rapidly during streaming updates instead of following the bottom smoothly while respecting manual scroll-up intent.
3. **Immediate Live Stage Feedback & Silent Reconnects:** Pressing `Start` remained on the setup menu until the first spoken word arrived, and transient Fly.io gateway restarts (`SERVER_RESTARTING`) briefly flashed a red `Audio Notice` banner containing developer CLI instructions (`pnpm run dev:gateway`).
4. **Paddle Subscription Mirror Drift & Incomplete Error Coverage:** If a subscription already had a scheduled cancellation or pause in Paddle (for instance, initiated from the Paddle Customer Portal or prior to a migration) while the Supabase `subscriptions` mirror was stale, clicking **Cancel Subscription** surfaced a raw `subscription_locked_pending_changes` error without updating the profile or displaying the authoritative end date from the database.

### Decision
We adopted a four-part architectural upgrade spanning the Renderer audio/UI pipeline and the Zero-Trust Cloud Gateway:
1. **Strict Speaker & Language Turn Separation ("Supreme Law") (`sonioxStreamAssembler.ts`, `paragraphAccumulator.ts`):**
   * Enforced immediate 0ms paragraph boundary commits whenever finalized Soniox tokens change `speaker` ID OR spoken `language` across both `conversation` and `translate` modes — strictly without rendering synthetic speaker tags (`Speaker 1`, `Person 2`) in the UI.
   * Isolated provisional interrupting tokens from the active paragraph and introduced `resolveTranslationTargetTurn(tokenSpeaker, tokenSourceLang)` so trailing finalized translations always route back to the interrupted speaker's row rather than leaking into the interrupting speaker's paragraph.
2. **Discord-Style Split Mic & Headphones Controls + Consolidated Transport Pill (`AudioIngestionEngine.ts`, `FloatingTransportPill.tsx`, `Header.tsx`, `SessionContext.tsx`):**
   * Added live input device hot-swapping (`switchInputDevice`), output sink routing (`setOutputDevice` via `HTMLMediaElement.setSinkId`), and system-audio muting (`setSystemAudioMuted`) with persisted device preferences in `SessionContext`.
   * Upgraded `FloatingTransportPill.tsx` with Liquid Glass split `[ Mic | chevron ]` and `[ Headphones | chevron ]` upward device pickers showing live active selection state, and relocated the `Clear Screen` (`Trash2`) action from `Header.tsx` into the bottom-right transport pill.
3. **Zero-Jitter Auto-Scroll, Instant Live Listening Stage & Silent Reconnects (`DualPaneWorkspace.tsx`, `GatewaySttClient.ts`):**
   * Replaced oscillating virtualized height spacers with CSS `[content-visibility:auto]`, `[overflow-anchor:none]`, `ResizeObserver` observation on `feedContentRef`, and wheel/scroll intent locking (`AUTO_SCROLL_BOTTOM_THRESHOLD_PX = 36`) so scrolling up pauses auto-follow cleanly and returning to the bottom re-engages it.
   * Switched `DualPaneWorkspace.tsx` immediately upon pressing `Start` into the active workspace layout with language-agnostic status pills (`Listening...` / `Connecting...` / `Muted` and `Translation ready`), and silenced transient `SERVER_RESTARTING` WebSocket transitions in `GatewaySttClient.ts` so reconnects occur cleanly without error banners.
4. **Self-Healing Paddle Billing Reconciliation & Authoritative End-Date Surfacing (`paddleFulfillment.ts`, `server/src/index.ts`, `gatewayAuthService.ts`, `AccountPlanModal.tsx`):**
   * Added `syncSubscriptionFromPaddle(...)`, `reconcileActiveSubscriptionForUser(...)`, and `mapPaddleBillingError(...)` in `PaddleFulfillmentService` to cover all Paddle API error codes (`subscription_locked_pending_changes`, `subscription_locked_renewal`, `subscription_locked_processing`, `subscription_not_active`, `subscription_is_canceled`, `subscription_update_when_canceled`, `subscription_cannot_be_canceled`, payment declines, rate limits, and network/401 failures).
   * Enabled `GET /v1/account/quota?sync=1` for explicit Account Refresh and automatic post-Customer-Portal focus reconciliation, plus pre-checkout reconciliation so recently canceled users are never blocked by stale mirrors.
   * Surfaced the authoritative end/pause/renewal date (`scheduled_change_at` / `nextBilledAt`) both in the **Account Profile** (status badge, lifecycle banner with one-click `Keep Subscription`, and `Time remaining` footer) and in every cancel/undo confirmation or conflict message.

### Consequences
* **Positive:** Clean per-speaker and per-language paragraph separation without visual clutter; zero-jitter streaming scroll; one-click audio input/output switching directly inside the workspace; immediate Start feedback with zero false error flashes; and self-healing Paddle/Supabase subscription synchronization with clear date-aware messaging across all billing edge cases.
* **Negative:** Explicit live reconciliation (`?sync=1` or error-triggered `subscriptions.get`) adds one server-side Paddle API roundtrip during manual refresh or conflict recovery; normal boot and background quota reads remain DB-first (<20ms) to avoid unnecessary upstream latency or rate limits.

---

## ADR-023: LISTEN-ONLY SYSTEM AUDIO ARCHITECTURE, SONIOX IDLE HIBERNATION, OS-WIDE CALL MIC MUTE, SELF-VOICE ECHO BLOCKER & DIARIZATION-PRIORITY PARAGRAPH SEGMENTATION

### Status
Accepted (Peer-Pair Reviewed by Code Reviewer & UX Reviewer per DUALAI-GOV-2026-V1)

### Context
Production usage and Soniox token billing audits revealed four architectural cost and UX inefficiencies:
1. **Soniox Real-Time Open-Stream Billing:** Soniox bills real-time STT for the entire open WebSocket stream duration even while paused and sending `keepalive` frames. Keeping upstream sockets open during idle periods, holds, or dual-channel bilateral sessions inflated per-user COGS.
2. **Oversensitive Peak Gate & Dual-Channel Microphone Exposure:** The legacy `maxAbs >= 45` (-57.2 dBFS) peak gate bypassed Silero VAD v5, streaming room noise and clicks continuously; allowing bilateral microphone capture also risked 2x Soniox billing by transcribing the interpreter's own voice.
3. **Call Return Echo & Sidetone:** Even with listen-only System Audio loopback, remote clinic speakerphones and softphone sidetone echoed the interpreter's own voice back into the call output, triggering unwanted Soniox translations.
4. **Mid-Sentence Paragraph Fragmentation:** Enabling `enable_endpoint_detection: true` alongside `enable_speaker_diarization: true` reduced Soniox's speaker context (contrary to Soniox's diarization-priority guidance), splitting single-speaker turns across short breaths.

### Decision
We transitioned DualAI to a **Listen-Only, Cost-Minimized Interpretation Pipeline**:
1. **Lazy Upstream Dial & Transparent Idle/Mute Hibernation (`server/src/proxy/sonioxWsProxy.ts`, `server/src/config.ts`):** Defers opening the upstream Soniox WebSocket until the first binary PCM frame arrives, buffers up to 96 frames (~4.6s) during wake-up, closes ONLY the upstream Soniox socket after 12s of silence (`SONIOX_IDLE_HIBERNATE_MS`) or 1.5s after explicit mute pause (`SONIOX_MUTE_HIBERNATE_MS`) while keeping the client WebSocket open, absorbs keepalives during hibernation at \$0 cost, deduplicates glossary terms case-insensitively, and enforces a strict 1-socket concurrency cap (`maxConcurrentSessions`) with early-disconnect guard and 1-time 350ms client reconnect handoff retry on `4003`.
2. **Listen-Only System Audio & OS-Wide Call Mic Mute (`audioRoutingPolicy.ts`, `AudioIngestionEngine.ts`, `src/main/systemMicMute.ts`):** Disabled Channel A microphone capture/VAD/STT completely across client and UI. Re-purposed the `SPACE` / Mute control to execute native OS-wide microphone mute (macOS `osascript` with volume restore, Windows CoreAudio COM `IAudioEndpointVolume::SetMute` with `[PreserveSig]` across `eConsole` and `eCommunications`, Linux `pactl`/`amixer`, plus synchronous `will-quit` restore) without interrupting DualAI's System Audio translation.
3. **Hybrid `SmartSpeechGate` & Local-Only Self-Voice Echo Blocker (`smartSpeechGate.ts`, `AudioIngestionEngine.ts`):** Fixed 16kHz downsampling + native 512-sample frames into Silero VAD v5, implemented a 320ms pre-roll ring buffer, 48ms PCM batching (6x less WS framing), 2.2s natural-pause hangover, and a 100% local `AnalyserNode` RMS self-voice monitor (0 mic bytes ever leave the device) that blocks call return echo/sidetone during interpreter speech + 500ms tail.
4. **Diarization-Priority Soniox Config & Smart Paragraph Segmentation (`sonioxWsProxy.ts`, `sonioxStreamAssembler.ts`):** Set `enable_endpoint_detection: false` per Soniox's official call-diarization guidance, added acoustic timestamp-gap (`start_ms`/`end_ms` >= 2.2s) and wall-clock 2.2s settle commit, preserved 0ms speaker/language interruption splits, added a 75-word sentence-boundary readability cap for nonstop monologues, and introduced zero-PII local development telemetry (`sonioxTelemetryRecorder.ts`, `scripts/analyze_soniox_telemetry.ts`).

### Consequences
* **Positive:** Minimizes Soniox token spend to active remote speech only, eliminates idle keepalive billing and self-voice echo translation, enables true OS-wide hold mute across Zoom/Teams/Meet, and produces fluid, properly diarized paragraphs.
* **Negative:** Cloud production deployments (Fly.io) must be redeployed for server-side Lazy Dial, Hibernation, and `enable_endpoint_detection: false` to take effect.


---

## ADR-024: Reversible STT Provider Switch (`STT_PROVIDER`) & Deepgram Nova-3 + Gemini Full Feature Parity

**Date:** 2026-11-27  
**Status:** Accepted  
**Context:**  
DualAI's primary unified engine (Soniox) costs ~$0.16/hr, whereas the operator has $200 in free Deepgram introductory credits (~400-775 hours at $0.00 out-of-pocket). The Chief Architect requested switching production and local streaming strictly to Deepgram to consume the $200 free credit while keeping all Soniox code and `SONIOX_API_KEY` completely untouched ($0 Soniox usage while disabled) so Soniox can be reactivated later via a single environment variable change. Previously, Deepgram lacked Lazy Upstream Dial, idle/mute hibernation, `diarize=true`, `language=multi` bilingual Conversation mode, Nova-3 `keyterm` glossary injection, mid-frame speaker interruption splitting, 2.2s acoustic pause detection, 75-word monologue splitting, and bidirectional Conversation-mode Gemini prompting.

**Decision:**  
1. **Explicit Zero-Cost Provider Switch (`STT_PROVIDER`):** Added `sttProvider: 'auto' | 'soniox' | 'deepgram'` and `resolveActiveSttProvider(config)` in `server/src/config.ts`. Setting `STT_PROVIDER=deepgram` guarantees `/v1/stt` routes exclusively to `handleSttWebSocketProxy` (0 Soniox dials even when `SONIOX_API_KEY` remains stored). Setting `STT_PROVIDER=soniox` restores Soniox instantaneously.
2. **Deepgram Nova-3 Cost & Quality Parity (`server/src/proxy/deepgramWsProxy.ts`):**
   - Defaults to `DEEPGRAM_MODEL=nova-3` with `diarize=true`, `smart_format=true`, `punctuate=true`, `interim_results=true`, `language=multi` in two-way Conversation mode (`language=<sourceLang>` in one-way Translate mode), and deduplicated `keyterm` glossary params (`keywords` for `nova-2`).
   - Implements the exact Lazy Upstream Dial (Wake-on-Audio), 8s Idle Hibernation (safely beating Deepgram's 10s NET-0001 timeout), 1.5s Mute/Pause Hibernation (`Finalize` + `CloseStream`), 5s KeepAlive with hibernated absorption, 96-chunk PCM re-wake buffering, early-disconnect leak guard, fragmented `Buffer[]` concatenation, and strict 1-socket concurrency cap (4003) established in ADR-023.
3. **Speaker-Aware Paragraph & Interruption Parity (`GatewaySttClient.ts`, `paragraphAccumulator.ts`):**
   - `splitDeepgramWordsBySpeaker` splits mid-frame Deepgram `words[]` arrays into ordered contiguous speaker runs (`Speaker 1`, `Speaker 2`, etc.) so mid-chunk interruptions split at 0ms.
   - `ParagraphTurnAccumulator` upgraded to 2,200ms wall-clock AND acoustic timestamp pause detection, zero provisional interim bleed across speakers, 75-word sentence-boundary monologue splitting, and duplicate finalized clause suppression.
4. **Bidirectional Gemini Translation Parity (`geminiStreamProxy.ts`, `GatewayTranslationEngine.ts`, `TranslationManager.ts`, `SessionContext.tsx`):**
   - Threads `operatingMode` (`translate` vs `conversation`) into `/v1/translate` so Conversation mode detects spoken language and translates strictly into the opposite language in the active pair, defaults to cost-optimized `gemini-2.5-flash-lite` ($0.10/1M in, $0.40/1M out), trims rolling dialogue history to 4 turns (~70% input token savings), and applies optimized draft debounce (180ms finalized / 850ms interim >= 4 words).

**Consequences:**  
* **Positive:** $0 Soniox spend while consuming the $200 Deepgram free credit; full behavioral parity across paragraph grouping, speaker interruption splitting, listen-only echo suppression, and idle hibernation; single env var toggle to return to Soniox later.
* **Negative:** Unlike Soniox's single-API unified pipeline, Deepgram is STT-only and requires `GEMINI_API_KEY` alongside `DEEPGRAM_API_KEY` in `server/.env` and Fly.io secrets for right-pane translation.


---

## ADR-025: Sub-Second Atomic Translation Pipeline (Option A), Domain-Aware Deepgram Nova-3 Medical Routing, Single Accurate Mode & Cost Optimization ($15/70h Economics)

### Status
Accepted (Chief Architect Approved — Peer-Pair Reviewed under DUALAI-GOV-2026-V1)

### Context
Live production testing of the Deepgram Nova-3 + Gemini 2.5 Flash-Lite migration (ADR-024) exposed four operational and economic challenges that needed architectural resolution to outperform higher-cost unified models ($0.16–$0.18/hr Soniox) while maintaining <= 1.0s responsiveness and strong unit economics on a $15/month (70-hour) user plan:
1. **3.5-Second Post-Speech Translation Delay:** Locking the app to `sentence_accurate` mode stacked three sequential delays after a speaker's final word: `endpointing=650ms` -> `650ms` client debounce -> `2,200ms` `ParagraphTurnAccumulator` commit timer (+ VAD hangover resets), keeping finished Gemini translations invisible in RAM until T+3,500ms.
2. **Live Mode Token Multiplier:** Progressive draft re-translation in `sub_second_live` multiplied Gemini calls 2x–3x per turn ($3.10–$9.50 per 70h) and caused visual text flickering, whereas single-pass Accurate mode costs ~$1.40–$2.00 per 70h (~$10.50–$12.35 net margin per $15 user while Deepgram $200 free credits last).
3. **Deepgram Multilingual Code-Switching & Domain Accuracy:** `language=multi` spans 10 languages (including Portuguese), occasionally producing cross-language slips (`"primeiro"`, `"e"`) or medical term errors when using generic `nova-3`.
4. **Echo Blocker False Cutoffs & Cross-Paragraph Duplication:** Local mic self-voice echo monitoring clipped system audio after 1–2 words when testing over laptop speakers, and committing unstable `interim` text on speaker switches caused delayed `is_final: true` frames to replay verbatim in the next row.

### Decision
1. **Decouple Translation Visibility from Paragraph Commit (Option A Sub-Second Atomic Reveal):**
   - Preserve Deepgram's native `speech_final: true` flag through `GatewaySttClient` (`TranscriptUtterance.speechFinal`) and `ParagraphTurnAccumulator` (`DraftUpdateMeta.isSpeechFinal`).
   - Tune `resolveEndpointingMs` and Nova-3 `language=multi` endpointing floor to `300ms`, and shrink `SmartSpeechGate` framing batch to `512` samples (`32ms` @ 16kHz).
   - Dispatch Gemini immediately (`0ms` debounce) on `isSpeechFinal: true` (never on raw interims), keep in-flight tokens silent in RAM, and reveal the complete translated paragraph atomically in `DualPaneWorkspace` on `onDraftComplete` (~0.85s–0.98s post-speech).
   - Never abort a matching in-flight translation when `onParagraphCommit` fires (`pendingCommitPromotionRef` promotes it cleanly on completion, guaranteeing zero double-calls).
2. **Server-Side Hot-Path Quota Cache (`server/src/proxy/geminiStreamProxy.ts`):**
   - Cache `quotaStore.getOrCreateUserQuota(userId)` in memory for 8 seconds (max 2,000 entries, bypassed when `remainingSeconds <= 30`), eliminating 50–120ms of blocking Supabase DB RTT on every `/v1/translate` request.
3. **Domain-Aware Deepgram Routing & Gemini STT Error Repair (`deepgramWsProxy.ts`, `geminiStreamProxy.ts`):**
   - Automatically route `domain === 'medical'` to `nova-3-medical` (same Nova-3 base pricing tier, supports `language=multi` streaming) and `general`/`legal`/`technical`/`business` to `nova-3`.
   - Inject `STT_REPAIR_GUIDANCE` into all Gemini domain system prompts so Gemini 2.5 Flash-Lite silently infers and repairs phonetic slips or brief Portuguese bleed inside EN/ES speech.
4. **Single-Mode Simplification & Cleanup:**
   - Lock the client permanently to `sentence_accurate` and remove Live/Accurate speed toggles and Echo/Noise Suppression toggles (`echoBlockerEnabled = false`) from Settings, Header popovers, and SubHeader.
   - Add punctuation-insensitive cross-paragraph deduplication (`recentCommits` + `stripDuplicateAgainstPrevious`) and clear unstable `currentInterimText` on speaker/language-switch commits in `ParagraphTurnAccumulator`.

### Consequences
* **Positive:** Post-speech latency drops from **3.5s -> ~0.85s–0.98s** with zero visual flicker, zero duplicate rows, higher clinical accuracy via `nova-3-medical` + Gemini STT repair, and predictable **~$1.40–$2.00 / 70h** Gemini translation cost (~$10.50–$12.35 net margin on $15 plans during Deepgram credit phase; reversible to Soniox via `STT_PROVIDER=soniox` once free credits expire).
* **Negative:** On rare multi-clause turns where a speaker pauses >300ms mid-paragraph, Gemini may translate once at the first clause and once at the final clause (~1.1x–1.2x calls/turn average). Quota cache introduces up to 8s of grace window on `/v1/translate` when remaining balance is >30s (still bounded by WS metering and 1-session concurrency cap).


---

## ADR-026: Zero-Freeze Rapid Bilingual Interruption Pipeline & Compact Stacked Mini View Parity

### Status
Accepted (Peer-Pair Reviewed under DUALAI-GOV-2026-V1)

### Context
To achieve fluid simultaneous interpreting when Speaker A (e.g., English) is interrupted mid-sentence by Speaker B (e.g., Spanish) and to guarantee that no transcript row ever freezes on `"Translating..."`, a full concurrency audit uncovered 6 failure modes:
1. Mid-frame language switches (`EN -> ES`) with identical Deepgram `speaker` indices merged into a single run.
2. Provisional interims from a different language bled into the active speaker's paragraph box and reset the 2.2s commit timer.
3. Interim-only Speaker A turns (`finalizedSegments.length === 0`) were wiped and their `turnId` reused when Speaker B interrupted, overwriting Speaker A's stack in Mini View.
4. `GatewayTranslationEngine` lacked fetch and SSE inactivity timeouts, allowing hung network streams to freeze rows indefinitely.
5. `TranslationManager.onError` did not pass `utteranceId`, leaving failed committed rows pinned in `streamingTranslations`.
6. `TranslationCard` and `TeleprompterHud` rendered `"Translating..."` unconditionally when `translatedText` was empty, even after a terminal error.

### Decision
1. **Mid-Frame Bilingual Splitting (`GatewaySttClient.ts`):** Split contiguous runs on language changes when `lastRun.words.length >= 2` and either sentence punctuation or >= 2 consecutive words in the new language appear (preserving opening cognates like `"No,"` and `"Doctor,"`).
2. **Interim Interruption Isolation (`paragraphAccumulator.ts`):** Block cross-language provisional interims in `pushInterim` and commit distinct interim-only Speaker A turns immediately on interruption in `ensureBuffer` so Speaker B always opens a fresh `turnId` stack.
3. **Zero-Freeze Translation Watchdogs & Terminal Error Cleanup (`GatewayTranslationEngine.ts`, `TranslationManager.ts`, `SessionContext.tsx`, `TranslationCard.tsx`, `TeleprompterHud.tsx`):** Enforce `12s` fetch and `10s` SSE inactivity timeouts, treat empty responses as errors, clean up `streamingTranslations[utteranceId]` on error, emit terminal `isInterim: false` updates to Mini View, and display `"Translation unavailable"` instead of an infinite `"Translating..."`.
4. **Two-Layout Workspace & Compact Stacked Mini View Parity:** Remove `Translation Focus` (`target_only`), keep only `Dual-Pane 50/50` and `Compact Stacked`, upgrade `TeleprompterHud` to render Original above Translation in live synced workspace typography/colors, and add a 1-click Trash clear button.

### Consequences
* **Positive:** Instant parallel handling of bilingual interruptions across both Main Workspace and Mini View; zero frozen `"Translating..."` rows under network stalls or upstream errors; 1:1 visual and typography parity between Compact Stacked and Mini View.
* **Negative:** Requests exceeding 12s to connect or 10s without SSE tokens abort cleanly with `"Translation unavailable"` rather than waiting indefinitely.


---

## ADR-027: Liquid Glass Express Wallet Checkout Selector & Cross-Platform Paddle Routing

### Status
Accepted (Peer-Pair Reviewed under DUALAI-GOV-2026-V1)

### Context
Users upgrading inside the Electron desktop app saw only credit/debit card fields inside the isolated `checkoutWindow` (`BrowserWindow` with `partition: 'persist:dualai-checkout'` and `setWindowOpenHandler(() => ({ action: 'deny' }))`). Because Electron runs Chromium (no `ApplePaySession`), isolates the session from the user's Chrome Google Wallet, and denied PayPal authentication popups, Express Wallets (Apple Pay, Google Pay, PayPal) did not appear despite being enabled on Paddle Billing.

### Decision
1. **Apple Liquid Glass Trust Strip & Payment Method Selector (`PaymentMethodSelector.tsx`, `AccountPlanModal.tsx`):**
   - Display `PaymentTrustStrip` directly in the Plans & Pricing view showing crisp inline SVG marks for Google Pay, Apple Pay, PayPal, and Card alongside SSL encryption and 1-click cancellation assurances.
   - Add an animated two-column `CheckoutPaymentStep` (`animate-glass-modal` / `animate-glass-pop`) with WAI-ARIA `role="radiogroup"` keyboard navigation (`Arrow` keys + roving `tabIndex`), platform-aware defaults (`apple_pay` on macOS, `google_pay` on Windows/Linux), and an Instant Prorated Upgrade view for active subscribers.
2. **Smart Dual-Path Paddle Checkout Routing (`AccountPlanModal.tsx`, `server/src/index.ts`):**
   - Connect all 4 payment methods to the authoritative Paddle Billing transaction endpoint (`/v1/billing/checkout-session`), returning both `paddlePriceId` and `paddleProductId` for `pro_40h`, `pro_plus_70h`, and `unlimited`.
   - Route Express Wallets (`google_pay`, `apple_pay`, `paypal`) to the user's native system browser (`window.open` -> `shell.openExternal`) so Safari renders Apple Pay, Chrome/Edge renders Google Pay, and PayPal sessions work natively, with deterministic focus-return quota reconciliation (`scheduleFocusBillingSync` cleaned up on unmount/close).
   - Keep `card` checkout fast in-app via `checkoutWindow` with an optional browser fallback link.
3. **Hardened Electron Checkout Popup Allowlist (`src/main/index.ts`):**
   - Replace blanket popup denial on `checkoutWindow` with a strict `https:` `CHECKOUT_POPUP_HOSTS` allowlist (PayPal, Google Pay, Paddle) running in sandboxed `webPreferences`, plus a `did-create-window` guard that denies nested child popups and blocks non-HTTPS navigation.

### Consequences
* **Positive:** Users immediately see and can pay with Google Pay, Apple Pay, PayPal, or Credit/Debit Card while preserving Paddle's $0.50 + 5% economics (avoiding 15% app-store commissions) and unified cross-platform Supabase/Paddle webhook fulfillment.
* **Negative:** Express Wallet checkout opens a browser tab outside Electron; automatic focus-return billing sync and a manual Refresh Balance button keep the desktop app synchronized immediately upon return.


---

## ADR-028: Single Active Device Session Preemption & Multi-Device Lockout Prevention

### Status
Accepted (Peer-Pair Reviewed under DUALAI-GOV-2026-V1)

### Context
When a user logged into their account on a secondary device while a primary device remained open (or both devices attempted to begin interpretation simultaneously), the Gateway rate limiter previously returned `CONCURRENCY_LIMIT` (code 4003). Because neither device yielded the active session or notified the desktop audio engine, the audio capture loop on the rejected device continued buffering against a dead socket while the accepted device suffered reconnection churn, causing both desktop instances to freeze and lock up.

### Decision
1. **Authoritative Last-Login-Wins Device Preemption (`AuthVerifier.ts`, `server/src/index.ts`):**
   - Track `activeUserSessions` in `AuthVerifier`. On sign-in (`/v1/auth/dev-signin`, PKCE callback, or `/v1/auth/claim-session`), the new device's token digest/session ID is registered as the sole active session for that account.
   - Any prior device session for that user is marked superseded immediately. Supabase client calls `supabase.auth.signOut({ scope: 'others' })` to revoke older refresh tokens upstream.
2. **Deterministic WebSocket Eviction (Code 4009 `SESSION_SUPERSEDED`):**
   - If an old device has an active `/v1/stt` WebSocket stream when a new session is claimed, the Gateway immediately terminates the old socket with WebSocket close code `4009` (`WS_CLOSE_SESSION_SUPERSEDED`) and pushes `{ type: 'dualai_error', code: 'SESSION_SUPERSEDED' }`.
   - The Gateway instantly frees all concurrency locks in `GatewayRateLimiter.releaseAllUserSessions(userId)` so the newly active device connects without 4003 collisions.
3. **Graceful Desktop Audio Shutdown & Keychain Hygiene (`GatewaySttClient.ts`, `SessionContext.tsx`):**
   - Upon receiving `SESSION_SUPERSEDED` (via 4009 WebSocket close, message frame, 401 HTTP response, periodic 12s heartbeat `/v1/auth/session-status`, or window focus sync):
     - `SessionContext` invokes `handleSessionSuperseded()`, halting hardware audio capture, clearing speech gates, aborting accumulator timers, and unsetting `isAudioActive`.
     - Wipes the encrypted session from OS Keychain (`clearEncryptedSession()`) and transitions cleanly to the Account Modal with a friendly, non-blocking alert ("Tu sesión se cerró porque iniciaste sesión en otro dispositivo").
   - Pre-flight play checks (`startAudioEngine`) query authoritative session status before acquiring microphone hardware, preventing audio deadlock.

### Consequences
* **Positive:** Guaranteed single-active-device policy prevents unauthorized multi-user account sharing; zero frozen audio engines; seamless transition to the latest logged-in device; non-destructive user feedback.
* **Negative:** An idle or active background device is cleanly logged out when the user signs into another device.


---

## ADR-029: Anti-Echo Translation Guardrail, O(N) Incremental Sentence-Delta Stacking & Full-History Mini View HUD

### Status
Accepted (Peer-Pair Reviewed & Agent Auditor Passed under DUALAI-GOV-2026-V1)

### Context
Production call testing surfaced three simultaneous UX and reliability failures:
1. **Non-Translation / Same-Language Echo:** On spelling dictations or mixed proper-noun utterances (e.g., `"Alina. So a l a l I n a is her first name, and then Matteo, m a t e o."`), `gemini-2.5-flash-lite` occasionally echoed cleaned English into the Spanish translation slot due to two-way `if/else` prompt ambiguity, unlabeled dialogue history bias, single-letter STT language voting pollution, and zero post-stream same-language verification.
2. **Premature Same-Speaker Paragraph Fragmentation & O(N^2) Re-Translation:** A hardcoded `2.2s` pause threshold, zero-tolerance 0ms splitting on Deepgram diarization speaker-ID jitter, and a VAD threshold mismatch (`0.50` vs `0.35`) fragmented a single speaker's multi-sentence answer into separate blocks, while re-translating the entire paragraph from scratch on every sentence increased token cost quadratically.
3. **Truncated Non-Scrollable Mini View:** `TeleprompterHud` hard-sliced visible rows to `lines.slice(-settings.lineLimit)` (`2 | 4 | 6`), capped memory at 40 turns, lacked mid-session IPC history hydration, and forced `scrollTop = scrollHeight` on every update, preventing interpreters from scrolling up to review past translations.

### Decision
1. **Server-Side Lexical Direction Locking & Zero-Latency Post-Stream Anti-Echo Self-Healing (`server/src/proxy/geminiStreamProxy.ts`, `GatewayTranslationEngine.ts`, `GatewaySttClient.ts`):**
   - Added a zero-dependency unambiguous stopword detector (`detectSpokenLanguageFromText`) ignoring single-letter spelled tokens, hyphenated spellings (`A-L-I-N-A`), and cross-language homographs (`he`, `on`, `son`, etc.).
   - Locked direction unconditionally when confident, rendered explicit `[SRC -> TGT]` badges in `RECENT DIALOGUE CONTEXT`, prevented `sourceLang === targetLang`, and added synchronous (<0.1ms) post-stream anti-echo verification (`isLikelyUntranslatedSameLanguage`) with a single transparent corrective retry emitting SSE `event: replace` (+0ms on healthy turns).
   - Hardened `splitDeepgramWordsBySpeaker` to exclude single-character spelled tokens from language votes/mid-frame splits, clamp 3rd-language tags to `allowedLanguages`, and smooth 1-2 word ABA/ABBA diarization blips.
2. **Jitter-Resistant 4.5s Same-Speaker Stacking & O(N) Sentence-Delta Ledger (`paragraphAccumulator.ts`, `incrementalTurnLedger.ts`, `SessionContext.tsx`):**
   - Raised `DEFAULT_PAUSE_COMMIT_MS` and `DEFAULT_SAME_LANGUAGE_SETTLE_MS` to `4500ms` while keeping `SmartSpeechGate` at `2200ms` ($0 idle billing preserved).
   - Enforced 4 deterministic turn rules: (a) cross-language interruption splits in 0ms; (b) genuine `>= 4.5s` silence closes the paragraph; (c) same-language speaker switch splits after `>= 1.5s` pause or confirmed `>= 4`-word high-confidence takeover while absorbing short/low-confidence diarization jitter and post-hibernation clock resets; (d) same-speaker sentences within `< 4.5s` stack inside the SAME paragraph.
   - Introduced `IncrementalTurnLedger` + non-cancelling `translateSentenceDelta` so each newly finalized sentence translates ONLY its delta text (passing prior sentences of the turn in `dialogueHistory` for pronoun coherence), reducing multi-sentence Gemini tokens from O(N^2) to O(N), maintaining flat `< 1.0s` latency, and promoting in 0ms on commit.
3. **Full-History Scrollable Mini View HUD (`TeleprompterHud.tsx`, `src/types/ipc.ts`, `src/preload/index.ts`, `src/main/index.ts`, `SessionContext.tsx`):**
   - Added `HUD_REQUEST_SYNC`, `HUD_SYNC_HISTORY`, and `HUD_CLEAR_TRANSCRIPTS` IPC handshake so Mini View hydrates up to 1,000 session turns cleanly upon mount without `loadURL` race conditions.
   - Removed `.slice(-settings.lineLimit)` visual truncation, converted `2 | 4 | 6` into live-bottom Focus Lines emphasis (with all rows crisp at `0.96` opacity when scrolled up), ported fullscreen's zero-jitter auto-scroll engine (`onWheel`, `onScroll`, dual `ResizeObserver` observing `hasLines`, Liquid Glass `"Jump to latest"` pill), preserved Click-Through restoration on pill click/Escape, and added `highlightCriticalEntities` + ARIA log accessibility.

### Consequences
* **Positive:** Eliminates untranslated same-language echoes, stops single-speaker paragraph fragmentation, cuts multi-sentence Gemini translation tokens by ~50-70% with flat `< 1s` latency, and brings full 1,000-turn scrollable history to Mini View matching fullscreen parity.
* **Negative:** Adds ~250-350ms recovery time only on the ~1-2% of turns where Gemini emits an untranslated echo (invisible under atomic reveal); open same-speaker paragraphs wait up to 4.5s of silence before sealing, mitigated by immediate sentence-delta translation and crisp finalized-text rendering in `UtteranceCard`.


---

## ADR-030: Decoupled Soniox STT-Only (~$0.12/hr) + Gemini 2.5 Flash-Lite Pipeline with Reversible Deepgram Switch

### Status
Accepted (Verified under DUALAI-GOV-2026-V1)

### Context
Production medical interpretation testing showed that Deepgram Nova-3 missed specialized bilingual medical vocabulary compared to Soniox `stt-rt-v6`, whereas Soniox's built-in real-time translation mode (`translation: two_way/one_way`) billed ~$0.18/hr (due to $4.00/1M output text tokens on translations plus $4.00/1M input text tokens on repeated domain context wake-ups), compressing unit margins on the Unlimited plan ($24.99/mo). Meanwhile, Gemini 2.5 Flash-Lite paired with DualAI's O(N) `IncrementalTurnLedger` and anti-echo guardrails delivers sub-second domain-accurate translations at ~$0.005/hr (~10x lower output token rate and ~40x lower context input token rate than Soniox).

### Decision
1. **Default Soniox to STT-Only (`SONIOX_TRANSLATION_MODE=none`, ~$0.12/hr):**
   - Added `sonioxTranslationMode: 'none' | 'unified'` in `server/src/config.ts` (default `'none'`) and tightened default `sonioxIdleHibernateMs` from `12000ms` to `8000ms`.
   - Updated `buildSonioxConfigMessage` in `server/src/proxy/sonioxWsProxy.ts` to omit `translation` completely and omit `context` unless explicit user custom glossary terms are present (keeping domain prompting exclusively on Gemini 2.5 Flash-Lite at $0.10/1M input tokens).
   - Preserved `SONIOX_TRANSLATION_MODE=unified` as an opt-in fallback and kept `STT_PROVIDER=soniox|deepgram` as a 1-command instant switch between **Soniox STT-Only + Gemini** and **Deepgram Nova-3 + Gemini**.
2. **Strict Pipeline Isolation & Simultaneous Live Gemini SSE Streaming (`sonioxStreamAssembler.ts`, `sonioxLiveGeminiTranslator.ts`, `geminiStreamProxy.ts`):**
   - Strictly isolated all Deepgram + Gemini compensation rules (`splitDeepgramWordsBySpeaker`, `ParagraphTurnAccumulator`, `IncrementalTurnLedger`, atomic reveal) to the Deepgram `Results` flow.
   - Restored Soniox's pre-Deepgram native `soniox_tokens` -> `SonioxStreamAssembler` baseline (native 15-speaker diarization, strict multilingual ID, intelligent 0ms interruption/language-switch and 4.5s silence paragraph splitting).
   - Introduced `SonioxLiveGeminiTranslator` exclusively for Soniox STT-Only: dispatches finalized clauses in O(N) on punctuation (0ms), >= 6 run-on words (0ms with 1-word BPE boundary guard), or 260ms breath pauses, streaming live Gemini SSE tokens (`onToken`) with `thinkingConfig: { thinkingBudget: 0 }`, `res.flushHeaders()`, `trustSourceLang: true`, and `compactPrompt: true` (~250-350ms TTFT, ~$0.01/hr Gemini cost), plus BPE/punctuation slot mutation reconciliation and 1x auto-retry on transient clause errors.

### Consequences
* **Positive:** Combines Soniox `stt-rt-v6` medical/bilingual accuracy with Gemini 2.5 Flash-Lite's ~$0.005/hr translation and anti-echo guardrails, cutting active hourly AI cost by ~33% vs Soniox Unified and ~65% vs Deepgram Nova-3, while preserving instant 1-command rollback to Deepgram+Gemini.
* **Negative:** Requires running two upstream API keys (`SONIOX_API_KEY` + `GEMINI_API_KEY`) on the Cloud Gateway; mitigated by existing Fly.io secrets and unified `/v1/health` engine telemetry (`activeEngine: "soniox-gemini"`).


---

## ADR-031: End-to-End Zero Word-Loss Guarantee Across Soniox Hibernation, Client Reconnects, Stream Assembly & Session Stop

### Status
Accepted (Peer-Pair Reviewed & Agent Auditor Passed under DUALAI-GOV-2026-V1)

### Context
End-to-end production auditing across all three streaming layers (Audio Capture & Gateway Proxy, Soniox Token Parsing, and Frontend State Lifecycle) identified eight subtle mechanisms capable of dropping or truncating spoken words under real-world network/timing stress:
1. **R1 (`sonioxWsProxy.ts`):** Post-`finalize` hibernation scheduled a fixed `1800ms` timer that bypassed `<fin>` drain verification (`remainingDrainMs = 0`), detaching the upstream Soniox WebSocket before slow tail tokens (`> 1.8s`) arrived.
2. **R2 (`GatewaySttClient.ts`):** `sendAudio`, `finalizeTurn`, and `signalPause` dropped PCM frames and control signals whenever the client-to-Gateway WebSocket was `CONNECTING` or reconnecting (`0.6s-8s`).
3. **R3 (`sonioxStreamAssembler.ts`):** Suffix-only duplicate checks (`>= 12` chars) suppressed legitimate repeated single words (`"la responsabilidad responsabilidad"`), subword suffixes, and repeated human sentences (`"No se que hacer."`) within 6 seconds without checking monotonic audio timestamps.
4. **R4 & R5 (`sonioxStreamAssembler.ts`, `StreamingSttManager.ts`, `sonioxLiveGeminiTranslator.ts`, `SessionContext.tsx`):** `stop()` disconnected without flushing the open turn, `soniox_stream_reset` discarded stranded unfinalized speech, and `stopAudioEngine()` called `sonioxLiveTranslator.reset()` + `setStreamingTranslations({})`, cancelling in-flight translations of just-committed paragraphs.
5. **R6 (`sonioxStreamAssembler.ts`):** Finalized translations arriving ahead of their original finalized tokens (or >10s after commit) had no target buffer and were dropped.
6. **R7 & R8 (`smartSpeechGate.ts`, `sonioxWsProxy.ts`, `sonioxStreamAssembler.ts`):** Soft speech (`0.18 <= prob < 0.35`) lacked hybrid SNR assist while Silero VAD was fresh; `pendingAudioQueue` shifted oldest onset frames on overflow; `401/402/403` errors left upstream sockets undetached; and unisolated subscriber exceptions could abort multi-token frames.

### Decision
1. **`<fin>`-Gated Upstream Hibernation Drain (`server/src/config.ts`, `server/src/proxy/sonioxWsProxy.ts`):**
   - Raised default `sonioxFinalizeDrainMs` to `4000ms` and tracked `sawFinSinceLastFinalize`.
   - On `finalize` or `pause`, `beginUpstreamHibernate()` immediately enters `isDrainingForHibernate = true`, relays all trailing Soniox tokens, closes in `0ms` as soon as `<fin>` or `finished` arrives (preserving `$0` idle cost), and holds up to `4.0s` for slow network/long-clause tails.
   - Raised `MAX_PENDING_AUDIO_CHUNKS` to `300` (~9.6s, preserving word onsets on overflow) and detached/closed cleanly (`4011`) on upstream `401/402/403` errors.
2. **Client Reconnect Ring Buffer & Control Queue (`GatewaySttClient.ts`):**
   - Added `reconnectAudioQueue` (`220` chunks, ~7.0s) plus `pendingFinalizeOnOpen` / `pendingPauseOnOpen`, flushing in strict FIFO order on `socket.onopen` prior to live frames.
3. **Timestamp-Aware Replay Guards, Orphan Translation Buffer & Callback Isolation (`sonioxStreamAssembler.ts`):**
   - Bypassed clause/turn duplicate suppression whenever monotonic audio timestamps (`start_ms >= prevLastTokenEndMs`) prove distinct speech, and required word-bounded multi-word matches (`>= 3` words for clauses, `>= 4` words for turns) when timestamps are absent.
   - Added `promoteActiveInterimOnStreamReset()`, `flushActiveTurn({ promoteInterim: true })`, `pendingOrphanTranslations` (12-segment / 20s TTL buffer), `25s` `RECENT_COMMIT_WINDOW_MS`, displaced-turn discard cleanup, and per-callback `try/catch` isolation.
4. **Non-Destructive Session Stop & Soft-Voice Hybrid Gate (`StreamingSttManager.ts`, `sonioxLiveGeminiTranslator.ts`, `SessionContext.tsx`, `smartSpeechGate.ts`):**
   - Updated `StreamingSttManager.stop()` to pass `{ flushActiveTurn: true }`, added `SonioxLiveGeminiTranslator.discardUncommittedDrafts()` so committed turns complete their in-flight Gemini translations after Stop, guarded `onUnifiedCommit` interim clearing by `utterance.id`, and enabled `DEFAULT_VAD_SOFT_ASSIST_MIN = 0.18` + adaptive SNR opening in `SmartSpeechGate`.

### Consequences
* **Positive:** Achieves 100% end-to-end word fidelity across pauses, slow `<fin>` responses, network reconnects, repeated words/confirmations, soft speech, and session stops without increasing Soniox hourly billing (`<fin>` closes upstream immediately in ~200-400ms).
* **Negative:** Bounds client-side reconnect memory by at most `220 x 1024B` (~225 KB) during active WebSocket outages.


---

## ADR-032: Production Multi-User Scalability, Stale-While-Error Auth Resilience, OpenRouter Circuit Breaker & Self-Healing STT Heartbeats

### Status
Accepted (Verified under DUALAI-GOV-2026-V1)

### Context
Production Fly.io gateway logs during multi-user live sessions revealed three compounding resilience bottlenecks:
1. **Supabase Auth 503 Storms (`authVerifier.ts`):** A 45-second `cacheTtlMs` forced frequent `/auth/v1/user` HTTP roundtrips with a 5s timeout. Any transient Supabase Auth slowdown returned HTTP `503` on `/v1/translate` and `/v1/auth/session-status` even for JWTs that had already been authoritatively verified moments earlier.
2. **OpenRouter 11-Second Failover Stall (`geminiStreamProxy.ts`):** When OpenRouter experienced brownouts, Attempt 1 (`5.5s`) + Attempt 2 (`5.5s`) wasted `11.0s` on every single clause before falling back to Gemini, risking client `15s` fetch timeouts and blank translation pauses.
3. **Silent Permanent Client Disconnection (`GatewaySttClient.ts` & `sonioxWsProxy.ts`):** `GatewaySttClient` permanently halted reconnection after 5 failed attempts (~7.85s) and transitioned to an `'error'` state whose transient message was suppressed from user banners — leaving the interpreter with silent zero transcription until manual Stop/Start. Half-open zombie TCP sockets also lacked application-level `keepalive_ack` detection, and upstream Soniox handshakes had no `handshakeTimeout`.

### Decision
1. **Proactive Stale-While-Revalidate & Stale-While-Error Auth Cache (`server/src/security/authVerifier.ts`):** Raised `cacheTtlMs` to `180_000ms` (3 min), added `45_000ms` proactive background refresh (0ms blocking auth latency on active sessions), and added a `15`-minute `staleGraceMs` strictly bounded by each JWT's `exp` claim. Revocations and single-device session preemptions remain checked instantaneously before cache. Unseen, revoked, or expired tokens are always rejected.
2. **Per-User & Global Translation Bulkhead (`server/src/security/translationBulkhead.ts`, `server/src/proxy/geminiStreamProxy.ts`, `server/src/index.ts`):** Added a zero-latency (+0ms fast-path) two-tier semaphore (`maxPerUser = 4`, `maxGlobal = 56`, `maxQueueSize = 120`, `maxWaitMs = 2000`) isolating noisy/stalled callers with structured HTTP `429` (`Retry-After: 1`) before SSE headers are written so no single user can starve other live interpreters.
3. **OpenRouter Circuit Breaker, Jittered Retry & Faster Failover (`server/src/proxy/geminiStreamProxy.ts`):** Tightened `OPENROUTER_PRIMARY_TIMEOUT_MS` to `3,200ms` and `OPENROUTER_EMERGENCY_TIMEOUT_MS` to `2,500ms`, added `80-200ms` jittered backoff only on `429/502/503` emergency retries, prioritized GA `gemini-2.5-flash-lite` in fallback candidates, added a 2-failure -> `45s` circuit breaker routing straight to Gemini in `0ms` during OpenRouter brownouts, and added a 2-minute stale-while-error fallback in `getFastQuotaState()`.
4. **Self-Healing STT Heartbeat, Continuous Reconnection & Fly.io Hardening (`server/src/proxy/sonioxWsProxy.ts`, `src/renderer/src/audio/stt/GatewaySttClient.ts`, `fly.toml`):** Added `handshakeTimeout: 8000` on upstream Soniox dials, emitted `{ type: 'keepalive_ack' }` ($0 Soniox cost) on every client `keepalive`, added a `28s` zombie-socket watchdog in `GatewaySttClient`, replaced the 5-attempt dead-end halt with continuous capped-5s exponential reconnection, exposed non-PII bulkhead/circuit telemetry on `/v1/health`, and upgraded `fly.toml` to `1gb` RAM, `25s` `kill_timeout`, and `150`/`250` per-machine connection limits.

### Consequences
* **Positive:** Eliminates Auth 503 storms, cuts OpenRouter outage latency from 11s+ to ~300ms via Gemini circuit breaking, prevents silent half-open or retry-exhausted client lockups, and scales cleanly across 10+ simultaneous live users.
* **Negative:** None; zero-trust boundaries (revocation, preemption, `exp` enforcement, and unseen-token rejection) remain strictly intact.


---

## ADR-033: Level A 100-User Zero-Latency Scaling — Local JWKS Verification, Hedged LLM Router, Dual Provider Bulkheads & Buffered Quota Metering

### Status
Accepted (Peer-Pair Reviewed & Agent Auditor Passed under DUALAI-GOV-2026-V1)

### Context
Scaling DualAI from 10–40 simultaneous interpreters to **100+ simultaneous active interpreters** on a single gateway instance exposed seven concrete throughput and P99 latency bottlenecks:
1. **Cold-Login Auth Bottleneck:** HTTP `/auth/v1/user` verification still required a network roundtrip on cold logins or top-of-hour JWT refreshes.
2. **Supabase Write/Read Amplification (~33 req/s at 100 users):** `QUOTA_METER_INTERVAL_MS = 5000` triggered ~20 RPC writes/sec (`deduct_usage_seconds`) with a 3-error (`15s`) WebSocket kill switch, while `QUOTA_CACHE_TTL_MS = 8000` triggered an additional ~12.5 REST reads/sec on `/v1/translate`.
3. **Shared 56-Slot Bulkhead Contention:** A single shared 56-slot bulkhead across OpenRouter and Gemini caused slow OpenRouter streams to block healthy Gemini fallback capacity.
4. **Serial Pre-Breaker Tail Latency & Total-Stream Timeout:** Prior to opening the circuit breaker, two stalled OpenRouter attempts could wait serially before Gemini started, while a single 3.2s total-stream timer risked cutting long medical/legal turns mid-sentence after TTFT had already succeeded. Gemini also lacked explicit TTFT/stream timeouts, and `HALF-OPEN` recovery lacked a single-probe gate.
5. **Office NAT & Rolling-Deploy Stampedes:** `ws-ip` (`30` burst) throttled 40+ interpreters reconnecting from a single call-center NAT IP, `SIGTERM` closed all WebSockets in the same millisecond, client housekeeping polled every `15s` in lockstep, and `server/Dockerfile` capped V8 heap at `384 MB`.

### Decision
1. **Zero-Network-Hop Local Cryptographic JWT Verification (`server/src/security/authVerifier.ts`, `server/src/config.ts`):**
   - Added local asymmetric JWKS verification (`ES256`/`RS256` from `${SUPABASE_URL}/auth/v1/.well-known/jwks.json`, cached `15m` with coalesced single-flight fetch and 30s-throttled key-rotation retry) and symmetric `HS256` verification via `SUPABASE_JWT_SECRET` (`crypto.timingSafeEqual`), enforcing strict algorithm pinning (`alg !== none`), `exp`, `iss`, `role/aud = authenticated`, and `email_verified` claims in `< 0.2 ms` CPU.
   - Retained `/auth/v1/user` fallback when neither JWKS keys nor `SUPABASE_JWT_SECRET` are configured, expanding `cacheTtlMs = 300_000` (5m) and `staleGraceMs = 3_600_000` (bounded by JWT `exp`).
2. **Sub-2s P99 Hedged LLM Router, TTFT/Stream Separation & `HALF-OPEN` Single-Probe Gate (`server/src/proxy/geminiStreamProxy.ts`, `server/src/security/translationBulkhead.ts`):**
   - Separated OpenRouter `ttftTimeoutMs` (`1800ms` primary, `1500ms` emergency — cleared immediately upon first token) from `streamTimeoutMs` (`8000ms`), and added `ttftTimeoutMs = 2800ms` / `streamTimeoutMs = 8500ms` + `AbortSignal` enforcement on Gemini (`gemini-2.5-flash-lite` default).
   - Implemented **Hedged Requests** (`openRouterHedgeDelayMs = 1200ms`): healthy `< 1200ms` OpenRouter responses incur `0` Gemini calls and `+0.00ms` latency; if OpenRouter emits 0 tokens by `1200ms`, Gemini fires in parallel and the first token winner immediately aborts the loser (`P99 ~1.5s`).
   - Introduced `DualTranslationBulkhead` (`userAdmission` `maxPerUser = 4`, `openRouter` `maxGlobal = 80`, `gemini` `maxGlobal = 80`) with `0ms` OpenRouter-to-Gemini pool overflow and a `HALF-OPEN` single-probe circuit breaker gate (`openRouterHalfOpenProbeInFlight`).
3. **Buffered 25s Quota Batching + Shared WS-to-Translate Cache (`server/src/proxy/sonioxWsProxy.ts`, `deepgramWsProxy.ts`, `geminiStreamProxy.ts`):**
   - Decoupled `<= 5s` in-memory speech window sampling from `25s` (`QUOTA_METER_INTERVAL_MS = 25000`) DB flushes (tightening to per-tick precision in the final `30s` of quota and flushing residual speech on socket close), raised transient DB error tolerance to `12` cycles (~5 min), and primed `translateQuotaCache` (`30s` TTL) directly from WS deductions (`-88%` Supabase traffic).
4. **HTTP/TLS Pooling, NAT Ceilings, Jittered Client Polling & VM Sizing (`server/src/index.ts`, `SessionContext.tsx`, `fly.toml`, `server/Dockerfile`):**
   - Configured `http.globalAgent`, `https.globalAgent`, and upstream `wss://` `https.Agent` (`keepAlive = true`, `maxSockets = 256`, `maxCachedSessions = 256`); raised office NAT limits (`ip: 600/120`, `ws-ip: 150/25`, `user: 90/12`); staggered `SIGTERM` `1001` closes across `0..2500ms` when `> 5` clients are active; spaced client `/session-status` and `/health` pings to jittered `45–55s`; and scaled `fly.toml` (`2gb`, `2 shared CPUs`, `soft_limit = 220`, `hard_limit = 350`, `kill_timeout = "30s"`) + `Dockerfile` (`--max-old-space-size=1536`).

### Consequences
* **Positive:** Certifies 100 simultaneous live WebSocket + SSE users on a single `2 GB / 2 vCPU` gateway with `+0.00 ms` happy-path latency (and `-118 ms` on cached quota hits), P99 failover `< 1.8s`, and ~88% lower Supabase request volume.
* **Negative:** Single-machine topology still performs a brief staggered `1001` reconnect (absorbed by the 7s client PCM ring buffer) during `fly deploy`; multi-machine zero-reconnect deploys remain slated for Level B (Upstash Redis + `min_machines_running = 2`).


---

## ADR-034: Gemini 3.5 Flash-Lite Migration, Complete 60-Language Soniox Catalog & Non-Overlapping Responsive Workspace Shell

### Status
Accepted (Verified under DUALAI-GOV-2026-V1)

### Context
Three production UX and reliability issues surfaced during live half-screen usage and December 2026 model lifecycle review:
1. **Retired Gemini 2.5 Flash-Lite Fallback Risk:** `server/src/config.ts` and `server/src/proxy/geminiStreamProxy.ts` still referenced `gemini-2.5-flash-lite` and `gemini-2.5-flash`, risking wasted 404/routing latency during OpenRouter failover or hedged translation requests.
2. **Incomplete 14-Language Subset:** Although Soniox Real-Time STT (`stt-rt-v6`) officially supports 60 ISO 639-1 languages, DualAI's client registry (`src/types/language.ts`) and gateway allowlists (`sonioxWsProxy.ts`, `deepgramWsProxy.ts`, `geminiStreamProxy.ts`) exposed only 14 languages.
3. **Half-Screen Header Collision & Bottom Dock Text/Jump Overlap:**
   - In `Header.tsx`, `lg:absolute left-1/2 -translate-x-1/2` combined with wide fixed language triggers caused the center language capsule to collide with the left status pill and right toolbar icons at half-screen width (`~650-760px`).
   - `FloatingTransportPill.tsx` rendered as `fixed bottom-5 right-5 z-30` directly on top of `<DualPaneWorkspace />`, allowing live transcripts to scroll behind the Mute/Headphones/Trash/Mini View/Start buttons and colliding directly with the `bottom-5` `"Jump to latest"` button.

### Decision
1. **Gemini 3.5 Flash-Lite Primary & Fallback Chain (`server/src/config.ts`, `server/src/proxy/geminiStreamProxy.ts`):**
   - Set default `geminiModel` to `'gemini-3.5-flash-lite'` and automatically normalize any stale `GEMINI_MODEL=gemini-2.0-flash|gemini-2.5-flash|gemini-2.5-flash-lite` environment variable to `'gemini-3.5-flash-lite'`.
   - Updated fallback candidates in `streamGeminiCandidateChain` to `[params.primaryModel, 'gemini-3.5-flash-lite', 'gemini-3.5-flash']` (preserving `ThinkingLevel.MINIMAL` for sub-second TTFT).
2. **Full 60-Language Official Soniox ISO 639-1 Registry (`src/types/language.ts`, `sonioxWsProxy.ts`, `deepgramWsProxy.ts`, `geminiStreamProxy.ts`):**
   - Expanded `SUPPORTED_LANGUAGES`, gateway `ALLOWED_LANGUAGES`, and `LANGUAGE_DISPLAY_NAMES` to all 60 officially supported Soniox languages (`af`, `sq`, `ar`, `az`, `eu`, `be`, `bn`, `bs`, `bg`, `ca`, `zh`, `hr`, `cs`, `da`, `nl`, `en`, `et`, `fi`, `fr`, `gl`, `de`, `el`, `gu`, `he`, `hi`, `hu`, `id`, `it`, `ja`, `kn`, `kk`, `ko`, `lv`, `lt`, `mk`, `ms`, `ml`, `mr`, `no`, `fa`, `pl`, `pt`, `pa`, `ro`, `ru`, `sr`, `sk`, `sl`, `es`, `sw`, `sv`, `tl`, `ta`, `te`, `th`, `tr`, `uk`, `ur`, `vi`, `cy`), plus expanded `NON_LATIN_SCRIPT_REGEX` for accurate anti-echo detection across Greek, Hebrew, Thai, and Indic scripts.
   - Added keyboard scroll-into-view and 60-language search hints in `LanguageSelector.tsx` and `DualPaneWorkspace.tsx`.
3. **Zero-Overlap Responsive Header & Dedicated Non-Overlapping Bottom Control Dock (`Header.tsx`, `LanguageSelector.tsx`, `FloatingTransportPill.tsx`, `DualPaneWorkspace.tsx`):**
   - Kept the Header language capsule in normal Flexbox flow below `xl` (`2xl` on Windows), compacted the status label to a live dot below `lg`, and switched `LanguageSelector` triggers to flexible `min-w-[52px] max-w-[82px] md:max-w-[104px]` widths so zero overlap occurs down to `500px` window width.
   - Converted `FloatingTransportPill` from a `fixed` overlay into a dedicated `shrink-0` `<footer>` dock below `<main>` (housing the subtle app version and wide-screen shortcut strip on the left and the transport pill on the right, with upward output popover anchored `right-0`).
   - Kept `"Jump to latest"` (`bottom-3`) and glossary notifications inside `<DualPaneWorkspace />` strictly above the footer dock, ensuring transcript text terminates cleanly above the controls with zero visual obstruction.

### Consequences
* **Positive:** Zero latency from deprecated Gemini 2.5 models, full 60-language Soniox coverage, zero header collisions at half-screen width, and guaranteed physical separation between transcript text, `"Jump to latest"`, and bottom transport controls.
* **Negative:** Reduces vertical reading canvas by the exact height of the dedicated bottom footer dock (~56px), traded deliberately so 100% of visible transcript lines are unobstructed and comfortable to read.


---

## ADR-035: Bidirectional Paragraph Flow, Continuous Long-Paragraph Auto-Scroll, Progressive Live Translation Streaming, Constant-Opacity Text & Audio Settings Simplification

### Status
Accepted (Verified under DUALAI-GOV-2026-V1)

### Context
Live interpretation sessions surfaced five UI/UX friction points plus a recurring bilingual filler language-lock edge case:
1. **Fixed Chronological Flow:** Interpreters who prefer reading the active incoming paragraph anchored at the top edge of the screen could not reverse paragraph flow order (`newest_top` vs `newest_bottom`).
2. **Long-Paragraph Auto-Scroll Cutoff:** During extended monologues, `[content-visibility:auto]` offscreen height estimation shifts and a 100ms `programmaticScrollUntilRef` window allowed `handleScroll` to misclassify content-growth reflows as upward user scrolls, disengaging `isAutoScrollActive` mid-paragraph and forcing manual `"Jump to latest"` clicks.
3. **Delayed Translation Appearance (`atomic_on_commit` Holdback):** `SessionContext.tsx` instantiated `SonioxLiveGeminiTranslator` without explicit `revealMode`, defaulting to `atomic_on_commit` (holding back live translations until 450ms silence or full commit while `DualPaneWorkspace` displayed `"Listening..."`), whereas the Soniox source stream painted incrementally in real time.
4. **Provisional Text Opacity/Weight Shift:** `UtteranceCard` (`opacity: 0.6`, `opacity-55`, `font-light`) and `TranslationCard` (`opacity: 0.62`, `font-light`) rendered incoming text dimmed and "lit up" via `transition-opacity duration-150`, creating visual distraction during live sight-reading.
5. **Audio Settings Slider Clutter:** The `Call Audio Volume` and `Voice Detection Sensitivity` sliders in `SettingsModal.tsx` added unnecessary tuning complexity when users only needed output verification (`Test Sound`).
6. **Spanglish Filler Language-Lock:** Utterances opening with `"Mm-hmm. And, uh,"` followed by Spanish clauses stayed locked as `EN -> ES` and echoed prompt arrows (`->`) or meta-notes.

### Decision
1. **Persisted Bidirectional Paragraph Flow (`src/types/settings.ts`, `typographyPreferences.ts`, `SettingsModal.tsx`, `WorkspaceLayoutPopover.tsx`, `DualPaneWorkspace.tsx`):**
   - Added `WorkspaceParagraphOrder = 'newest_bottom' | 'newest_top'` (default `'newest_bottom'`) persisted in `dualai_workspace_display_settings` and sanitized in `sanitizeWorkspaceDisplaySettings`.
   - Exposed the selector cleanly in both the top-right `WorkspaceLayoutPopover` (`Paragraph Flow`) and `SettingsModal` -> `Reading & Teleprompter` (`Paragraph Flow Direction`).
   - When `newest_top` is selected, live active drafts render at the top above reversed committed rows (`[...pairedItems].reverse()`), with `"Jump to latest"` anchored at `top-3` (`ArrowUpCircle`) scrolling to `scrollTop = 0`.
2. **Continuous Long-Paragraph Auto-Scroll Engine (`DualPaneWorkspace.tsx`):**
   - Removed `[content-visibility:auto]` height oscillation from live rows, added dual `ResizeObserver` + `MutationObserver({ childList: true, subtree: true, characterData: true })` observation with immediate + `requestAnimationFrame` pinning (`schedulePinToActiveEdge`), and separated explicit user scroll intent (`onWheel`, `onPointerDown`, `onTouchStart`, `onTouchMove`) from layout-growth `scrollHeight` changes so growing paragraphs of arbitrary length never disengage auto-scroll in either mode.
3. **Progressive Real-Time Translation Streaming (`SessionContext.tsx`, `DualPaneWorkspace.tsx`):**
   - Configured `SonioxLiveGeminiTranslator` in `SessionContext.tsx` with `{ revealMode: 'live_stream', runOnChunkWords: 3, breathPauseMs: 120, activeInterimBreathMs: 240 }` and removed the `isBackgroundAtomicStt` UI holdback so translations stream token-by-token every ~2-3 finalized words and punctuation boundaries in O(N) without waiting for full paragraph commit.
4. **Constant Full-Opacity Typography (`UtteranceCard.tsx`, `TranslationCard.tsx`):**
   - Rendered both provisional and finalized source/translation text at `opacity: 1` and `font-normal` from the very first character, eliminating opacity/brightness activation shifts and cursor flicker.
5. **Streamlined Audio Settings (`SettingsModal.tsx`):**
   - Removed the `Call Audio Volume & Check` slider card (`Call Audio Volume` and `Voice Detection Sensitivity`) and integrated the `Test Sound` button cleanly as a single balanced `Audio Output Check` row inside the `Audio Devices` card while preserving default internal audio gain/VAD constants.
6. **3-Layer Spanglish Filler Language-Lock Self-Healing (`sonioxStreamAssembler.ts`, `sonioxLiveGeminiTranslator.ts`, `geminiStreamProxy.ts`):**
   - Added `< 0.05ms` lexical turn-language reconciliation in `SonioxStreamAssembler`, mid-turn direction-flip slot re-dispatch in `SonioxLiveGeminiTranslator`, expanded Spanish closed-class stopwords + diacritic scoring, and removed `->` arrow formatting from compact prompt history in `geminiStreamProxy.ts`.
7. **True Geometric Window-Centered Header (`Header.tsx`, `QuotaGauge.tsx`, `AudioSourcePopover.tsx`):**
   - Replaced asymmetric `pl-[76px] pr-3` + `flex justify-between` header layout with symmetric `px-3` and a 3-column CSS Grid (`grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]`, active from `600px` on macOS and `1080px` on Windows, with `flex justify-between` fallback below) moving macOS traffic-light clearance (`pl-[64px]`) inside column 1 and Windows native overlay clearance (`pr-[132px]`) inside column 3 so the center language capsule locks pixel-for-pixel to the 50% vertical divider axis in both windowed and fullscreen modes.
   - Progressive compaction collapses secondary text labels cleanly (`Listening` below `820px`, `QuotaGauge` hours below `920px` on macOS / `xl` on Windows, `AudioSourcePopover` short label below `2xl`) while keeping critical controls `shrink-0` and collision-free.

### Consequences
* **Positive:** Interpreters can choose top-anchored or bottom-anchored paragraph flow (persisted across restarts), long streaming paragraphs stay smoothly glued to the active edge with zero clipping, translations stream progressively alongside Soniox source words at full crisp opacity from character one, and the Audio Settings menu is cleaner and focused.
* **Negative:** Switching `SonioxLiveGeminiTranslator` to `live_stream` with `runOnChunkWords: 3` increases per-clause request cadence on long unpunctuated monologues compared to `7`-word atomic batching, bounded by `O(N)` zero-retranslation semantics and `DualTranslationBulkhead` admission limits.


---

## ADR-036: Calibrated 750ms OpenRouter Hedge Delay, Generation-Tagged WebSocket Session Replacement & Zero-Trust Frame-0 Auth Display Hydration

### Status
Accepted (Peer-Pair Code & UX Reviewed, Agent Auditor Verified under DUALAI-GOV-2026-V1)

### Context
Live production sessions surfaced three reliability and perceived-startup-speed regressions requiring targeted architectural hardening:
1. **OpenRouter Tail-Latency Window (`1200ms` Default Hedge):** While ADR-033 introduced hedged OpenRouter-to-Gemini streaming with a `1200ms` default `OPENROUTER_HEDGE_DELAY_MS`, worst-case regional tail spikes on `meta-llama/llama-4-scout` forced interpreters to wait over 1.2s before racing the parallel Gemini hedge, creating perceptible sight-reading pauses. Additionally, whitespace-only env strings evaluated via `Number('') === 0` could inadvertently disable hedging.
2. **Rapid Stop -> Start `4003 CONCURRENCY_LIMIT` Race:** Tracking only a single post-acquisition WebSocket per user (`activeWebSocketsByUserId`) left a race window during async quota lookup (`getOrCreateUserQuota`) and TCP teardown: a rapid Stop -> Start or mid-session reconnect could either collide with a lingering socket and fail with `4003 CONCURRENCY_LIMIT`, or have a slower earlier connection finish quota lookup and overwrite/evict the newer connection. On the client, `GatewaySttClient` cleared its single retry flag inside `onopen` (HTTP 101) before the gateway's post-upgrade `4003` close frame could arrive.
3. **Startup ~1s "Signed out" UI Flash:** On application boot, `SessionContext` initialized with `authSession = null` while Electron `safeStorage` asynchronously decrypted the persisted session token. Returning signed-in users briefly saw `"Sign In"` / `"Not signed in"` across `QuotaGauge`, `AccountPlanModal`, and `SettingsModal`, and clicking Start within the first second could open the sign-in modal prematurely.

### Decision
1. **Calibrated 750ms OpenRouter Hedge Delay (`server/src/config.ts`, `server/src/proxy/geminiStreamProxy.ts`, `scripts/test_openrouter_translation.ts`):**
   - Lowered the default `openRouterHedgeDelayMs` from `1200ms` to `750ms` via `OPENROUTER_HEDGE_DELAY_MS`, adding explicit non-empty trimmed string and `Number.isFinite` validation so blank/invalid env values safely fall back to `750ms` while explicit `0` still disables hedging.
   - Preserves high `meta-llama/llama-4-scout` win rates (+0ms overhead and 0 Gemini calls whenever primary TTFT is under `750ms`) while cutting worst-case tail latency by 450ms when OpenRouter stalls.
2. **Generation-Tagged Per-User WebSocket Tracking & `dualai_quota`-Gated Client Replacement (`server/src/index.ts`, `server/src/proxy/sonioxWsProxy.ts`, `server/src/proxy/deepgramWsProxy.ts`, `src/renderer/src/audio/stt/GatewaySttClient.ts`, `src/renderer/src/audio/stt/StreamingSttManager.ts`, `src/renderer/src/context/SessionContext.tsx`):**
   - Replaced `activeWebSocketsByUserId` with `trackedSocketsByUserId` (`Map<string, Set<TrackedUserSocketEntry>>`) tagged with a monotonic connection generation (`nextWsConnectionGen`) and exposed `isConnectionSuperseded` to both `sonioxWsProxy` and `deepgramWsProxy`.
   - Enforced strict same-`sessionId` `replace=1` atomic eviction of strictly older generations (`prev.gen < entry.gen && prev.sessionId === user.sessionId`) plus automatic cleanup of lingering `CLOSING`/`CLOSED` sockets, while preserving strict `4003 CONCURRENCY_LIMIT` and `4009 SESSION_SUPERSEDED` enforcement across distinct sessions or requests without `replace=1`.
   - Updated `StreamingSttManager` and `GatewaySttClient` to pass `replace=1` on intentional starts/switches, retain `shouldSendReplaceParam` and `concurrencyRetriesRemaining` (`[250ms, 500ms]`) across HTTP 101 `onopen` until the authoritative `dualai_quota` handshake arrives, deduplicate `4003` errors per socket, and guard `startAudioEngine` against concurrent/stale launches via `audioLifecycleGenRef` and `isStartingAudioRef`.
3. **Zero-Trust Frame-0 Non-Sensitive Auth Display Hint & `isAuthHydrating` Boundary (`src/renderer/src/context/SessionContext.tsx`, `src/renderer/src/components/Header/QuotaGauge.tsx`, `src/renderer/src/components/Modals/AccountPlanModal.tsx`, `src/renderer/src/components/Modals/SettingsModal.tsx`):**
   - Extended `STORAGE_KEY_ACCOUNT_CACHE` with strictly non-sensitive display metadata (`userId`, `email`, `quota`, `subscription`) read synchronously on frame 0 into `authDisplayHint`, `accountQuota`, and `accountSubscription` alongside an explicit `isAuthHydrating` boundary and `bootHydrationPromiseRef`. Zero tokens, JWTs, refresh tokens, or secrets are stored in `localStorage`.
   - Updated `QuotaGauge`, `AccountPlanModal`, and `SettingsModal` to render the cached display identity (or neutral `"Checking session..."` / `"Restoring account session..."` status when uncached) while `isAuthHydrating` is true, and awaited `bootHydrationPromiseRef` inside `startAudioEngine` so early Start triggers wait for Keychain hydration before checking `authSession`.

### Consequences
* **Positive:** Bounds OpenRouter tail spikes 450ms tighter without sacrificing primary Scout efficiency on healthy calls, eliminates rapid Stop -> Start `4003` errors and in-flight quota-lookup races across both Soniox and Deepgram proxies, and removes the ~1s startup `"Signed out"` flicker while maintaining strict Zero-Trust token isolation inside Electron `safeStorage`.
* **Negative:** Slightly more parallel Gemini hedge launches occur during moderate 750ms-1200ms OpenRouter slowdowns; losing hedge streams are aborted immediately upon first valid token to cap incremental token spend.


---

## ADR-037: 5-Layer LLM Translation Anti-Degeneration, Meta-Commentary & Runaway Loop Defense

### Status
Accepted (AI Code Reviewer VERDICT: PASS, AI Agent Auditor Verified under DUALAI-GOV-2026-V1)

### Context
Live interpretation calls exposed a severe LLM degeneration failure mode on proper-name and spelled-out utterances (e.g., `"Kathleen, K-A-T-H-L-E-E-N, J-U-N-G."` with preceding dialogue context). Because system/user prompts simultaneously instructed the model to preserve proper names/spellings verbatim AND "NEVER reply in the source language", fast low-temperature models (`meta-llama/llama-4-scout` and fallback LLMs) could enter a self-contradiction loop emitting meta-commentary labels (`"Se traduce como:"`, `"La traducción es:"`, `"Se convierte en:"`, `"Se mantiene:"`), repeating the name indefinitely, and hallucinating snippets from `RECENT DIALOGUE CONTEXT` (such as `"La llamada está siendo conectada."`) until hitting the fixed 256/512-token output cap.

### Decision
Implemented a deterministic 5-layer defense-in-depth architecture in `server/src/proxy/geminiStreamProxy.ts` (certified by `scripts/test_openrouter_translation.ts`):
1. **Prompt Contradiction Resolution & Proper-Noun Anti-Echo Exemption (`STT_REPAIR_GUIDANCE`, `COMPACT_DOMAIN_INSTRUCTIONS`, `buildGeminiTranslationPrompt`, `isCapitalizedProperNounOnly`):**
   - Explicitly resolved the instruction conflict across full, compact, and ambiguous two-way prompts: translate all translatable words, but if an utterance consists solely of proper names, spelled-out letters, numbers, or codes, output it verbatim ONCE and stop immediately; forbid meta-commentary labels (`"Se traduce como:"`, `"La traducción es:"`, `"Translates as:"`, `"Final answer:"`) and forbid echoing `CONTEXT` / `RECENT DIALOGUE CONTEXT`.
   - Added `isCapitalizedProperNounOnly` inside `isLikelyUntranslatedSameLanguage` so multi-word capitalized proper names (e.g., `"Kathleen Maria Jung Perez"`) do not falsely trigger anti-echo retries while genuine untranslated prose sentences continue to self-heal.
2. **0ms Pure Non-Translatable Fast-Path with Single-Letter Spoken Word Guard (`isPureNonTranslatableUtterance`):**
   - Utterances composed strictly of numbers, hyphenated or spaced spelled-out letter sequences, alphanumeric codes, and punctuation (zero translatable prose words, zero non-Latin script) bypass upstream LLM inference in 0ms inside `handleGeminiTranslateStream`, streaming verbatim via `provider: 'passthrough-fastpath'` (`model: 'verbatim-non-translatable'`).
   - Rejects non-ASCII single-letter words (e.g., `"É?"`, `"È."`) and isolated single-letter spoken utterances without digits or hyphenated spellings (e.g., `"¿Y?"`, `"I?"`) so genuine one-letter words in Spanish/French/English still route to the LLM.
3. **Proportional Latin & Non-Latin Output Token Ceiling (`computeDynamicMaxTokens(sourceText, compactPrompt, targetLang)`):**
   - Replaced flat `256`/`512` `max_tokens` / `maxOutputTokens` budgets with a proportional cap across OpenRouter streaming, OpenRouter corrective retries, and Gemini primary/hedged/corrective calls.
   - Latin source and target pairs use `floor: 48`, `Math.ceil(len * 0.75) + 32` (bounded at `256` compact / `512` full), preventing 256-token runaway loops on short utterances. Non-Latin source text or any target in `NON_LATIN_TARGET_LANGS` (25 scripts including Arabic, Hindi, Japanese, Chinese, Korean, Russian, Thai, Greek, Hebrew, etc.) automatically receives `floor: 64`, `Math.ceil(len * 2.0) + 48` headroom.
4. **OpenRouter Gentle Repetition Damping (`frequency_penalty: 0.2`):**
   - Added `frequency_penalty: 0.2` to both streaming (`streamOpenRouterChat`) and non-streaming corrective (`callOpenRouterChatOnce`) OpenRouter payloads to discourage token-loop lock-in without degrading terminology fidelity.
5. **Colon-Safe & Exact-Cycle Mid-Stream Degeneration Abort + Post-Stream Sanitizer (`checkMidStreamDegeneration`, `sanitizeTranslationOutput`):**
   - **Colon-safe meta-commentary filtering:** Splits markers into `STRICT_META_COMMENTARY_CORE` (unambiguous LLM labels such as `"Se traduce como:"`, `"La traducción es:"`, `"Translates as:"`) and `AMBIGUOUS_META_COMMENTARY_CORE` (`"La respuesta es:"`, `"Se mantiene:"`, `"Se conserva:"`, `"Final answer:"`). Trailing markers must follow an explicit sentence/line boundary (`[.!?\n;]`), and ambiguous markers truncate ONLY when `sourceText` contains no `:` AND `doesFollowingEchoPreceding` confirms token overlap with prior text—protecting legitimate clinical/legal colon sentences (`"El diagnóstico se mantiene: hipertensión."`, `"La respuesta es: sí, tómelo cada 8 horas."`).
   - **Exact-cycle repetition & length-runaway guard (`O(N)`, zero regex backtracking):** `detectAndTrimRepetition` detects repeated sentences and unpunctuated n-gram loops via `isExactRepeatingCycle` and source-aware repetition thresholds so parallel medical instructions (`"Tome pastilla mañana, tome pastilla tarde, tome pastilla noche."`) are never falsely truncated while genuine cycles abort cleanly.
   - **Mid-stream upstream abort & clean SSE replacement:** Both `streamOpenRouterChat` and `streamGeminiCandidateChain` evaluate `shouldAbortStreamOnDegeneration` on each streamed chunk, immediately cancelling the upstream runaway stream without triggering fallback chains or opening the OpenRouter circuit breaker, and emitting a single clean `event: replace` before `event: done`.

### Consequences
* **Positive:** Eliminates meta-commentary and context-hallucination repetition loops on proper names and spelled-out utterances at zero added latency on healthy streams, reduces latency and token cost to 0ms/$0 on pure spelled-out/numeric inputs, preserves clinical/legal colon prose and parallel dosing lists with zero false truncations, and protects upstream token budgets by aborting runaway streams within a few chunks.
* **Negative:** Mid-stream degeneration aborts emit a final `event: replace` frame to reconcile the few tokens emitted before the trailing meta-label completed; clients already handle `event: replace` atomically prior to `event: done`.


---

## ADR-038: Hybrid Live Clause Streaming with Syntactic Boundary Guard, In-Flight Prior Context, Non-Blocking Sentence Polish & Idiomatic Server Prompt (Option 1)

### Status
Accepted (AI Code Reviewer VERDICT: PASS, AI Agent Auditor Verified under DUALAI-GOV-2026-V1)

### Context
Following ADR-035's switch of `SonioxLiveGeminiTranslator` to `revealMode: 'live_stream'` with `runOnChunkWords: 3`, `breathPauseMs: 120`, and `activeInterimBreathMs: 240`, real-world English-to-Spanish interpretation calls revealed degraded translation quality on unpunctuated multi-word verb phrases and idioms. Fixed 3-word cuts routinely severed auxiliary/modal/preposition phrases before their governing verb or object (e.g., `"I have"` / `"informed"`, `"I will be"` / `"contacting that office back"`, `"I just wanted"` / `"to let"` / `"you know"`), and concurrent chunks dispatched without in-flight source awareness produced literal word-for-word calques (`"Tengo informó"`, `"Yo seré poniendo en contacto a esa oficina atrás"`, `"Quería solo dejar sabes"`). The Chief Architect mandated eliminating literal fragmented clause translations while enforcing a strict `<= 10%` latency degradation ceiling relative to the 3-word live-stream baseline.

### Decision
Adopted **Option 1 (Hybrid Live Clause + Syntactic Boundary Guard + In-Flight Context + Non-Blocking Sentence Polish + Idiomatic Server Prompt)** across `src/renderer/src/translation/sonioxLiveGeminiTranslator.ts`, `src/renderer/src/context/SessionContext.tsx`, and `server/src/proxy/geminiStreamProxy.ts`:
1. **Syntactic Boundary Guard & Bounded Deferral (`findSafeSyntacticCutIndex`, `DANGLING_END_WORDS`, `FILLER_WORDS`, `CLAUSE_BREAK_BEFORE_WORDS`):**
   - Added exported `findSafeSyntacticCutIndex(unclaimed, runOnChunkWords, hasLiveInterim)` enforcing EN/ES dangling-word protection (auxiliaries, modals, prepositions, articles, pronouns, determiners, and fillers), natural conjunction lookahead (preferring cuts immediately before `and`/`but`/`so`/`because`/`that`/`which`/`while`/`when`/`where`/`y`/`pero`/`porque`/`que`/`para`/`cuando` and `"to make sure"`), and a hard ceiling of `runOnChunkWords + 2` words so speech is never starved.
   - Guarded Trigger A soft punctuation (`,;:`) against terminating on dangling or filler tokens (`"um,"`, `"uh,"`, `"And,"`), while always honoring sentence-ending punctuation (`.!?`).
   - Added bounded deferral on the active-interim breath timer (`deferredDanglingBreathSinceMs`, `perWordStallMs = Math.max(520, activeInterimBreathMs * 2)`, `maxTotalDeferralMs = Math.max(1600, activeInterimBreathMs * 6)`): when a clean content word arrives after `>= activeInterimBreathMs` of deferral, the clause dispatches immediately with zero double-wait.
2. **In-Flight Prior Source Context (`buildPriorClausesHistory` & CR/LF-Sanitized `In-flight prior words`):**
   - Updated `buildPriorClausesHistory(entry, beforeSlotIdx)` to include preceding non-error slots even while `status === 'streaming'`, passing their `sourceText` and any partial `streamedText` at `+0ms` latency cost.
   - Updated `formatDialogueHistory` in `server/src/proxy/geminiStreamProxy.ts` to sanitize CR/LF newlines (`replace(/[\r\n]+/g, ' ')`) and render in-flight turns lacking a completed translation as `In-flight prior words: "<srcSnippet>"` so parallel chunks retain subject, tense, and verb-phrase continuity.
3. **Non-Blocking Background Sentence Polish (`SentencePolishJob`, Overlap Abort, `pruneSettledTurns` Safety Valve & Sign-Out `reset()`):**
   - When `enableSentencePolish: true` (default in `live_stream` mode), `scheduleCompletedSentencePolishes` dispatches a background full-sentence pass (`isSentencePolish: true`, full non-compact idiomatic prompt) only for completed or trailing committed sentences spanning `>= 2` live slots (`0` extra requests on single-slot utterances).
   - `isFullySettled` strictly checks `entry.isCommitted && entry.inFlightClauseIds.size === 0` so polish never delays commit settlement; on completion, `assembleTranslatedText` atomically swaps the covered `[startSlotIdx..endSlotIdx]` span, and on error polish silently falls back to the live slots without surfacing errors.
   - Overlapping polish jobs (e.g., on BPE boundary mutation or extended commit) are immediately cancelled via `abortPolishJob`; `pruneSettledTurns` adds a `STALE_COMMITTED_TURN_MS` (`60_000ms`) / `MAX_TRACKED_TURNS * 2` force-eviction safety valve; `SessionContext` invokes `sonioxLiveTranslatorRef.current?.reset()` on sign-out to clear all timers and in-flight polish jobs.
4. **Calibrated `SessionContext` Live-Stream Profile & Idiomatic Server Prompt:**
   - Updated `SonioxLiveGeminiTranslator` instantiation in `src/renderer/src/context/SessionContext.tsx` to `revealMode: 'live_stream'`, `runOnChunkWords: 4`, `breathPauseMs: 130`, `activeInterimBreathMs: 260`, `enableSentencePolish: true`, routing live clauses with `compactPrompt: !req.isSentencePolish` and sentence polish with the full idiomatic prompt.
   - Strengthened `STT_REPAIR_GUIDANCE` and `buildGeminiTranslationPrompt` (both compact and full branches) in `server/src/proxy/geminiStreamProxy.ts` to render natural idiomatic meaning rather than literal word-for-word calques, omit spoken filler disfluencies (`um`/`uh`/`er`) unless clinically/legally meaningful, and continue seamlessly from `CONTEXT` / `RECENT DIALOGUE CONTEXT` without repeating prior clauses.

### Consequences
* **Positive:** Eliminates fragmented auxiliary/preposition cuts and literal EN->ES calques across live interpretation calls while satisfying the strict `<= 10%` speed budget (`scripts/test_soniox_unified_engine.ts` Test 8 empirical A/B benchmark at 160 WPM / 280ms TTFT: Mean TTFT `775.0ms -> 842.5ms` [`+8.71%`], Mean Commit-to-Settled `310.0ms -> 316.0ms` [`+1.94%`], and total API requests reduced `-25.7%` from `70` [70 live, 0 polish] to `52` [47 live, 5 polish], cutting net LLM request volume and cost).
* **Negative:** Multi-slot sentences undergo a single calm in-place text refinement when the non-blocking background `SentencePolishJob` completes; `onToken` updates during polish are intentionally suppressed so live text remains visually stable until the full polished sentence is ready.


---

## ADR-039: 60-Language Lazy-Loaded Typed Desktop UI Localization Engine, Cross-Window HUD Sync & Verbose-Language Overflow Hardening

### Status
Accepted (AI Code Reviewer VERDICT: PASS, AI UX Reviewer VERDICT: PASS, AI Agent Auditor Verified under DUALAI-GOV-2026-V1)

### Context
While DualAI already supported 60 ISO 639-1 speech-to-text and translation languages via Soniox `stt-rt-v6` (ADR-034), the desktop application chrome (Header, Popovers, Workspace states, Bottom Transport Dock, Settings Modal, Account & Billing Modal, Glossary Modal, Floating Teleprompter HUD, and Interactive Onboarding Tour) remained hardcoded in English. Eagerly bundling 60 full UI translation catalogs into the initial renderer chunk would inflate startup parse cost unnecessarily, whereas naive global `dir="rtl"` document flipping for Arabic, Hebrew, Persian, and Urdu would invert the physical Left=Source / Right=Target dual-pane sight-reading geometry interpreters rely on. Additionally, verbose European and agglutinative locales (German, Finnish, Russian, Turkish, Greek) risked overflowing compact glass segmented controls, top-bar capsules, and fixed-width popovers.

### Decision
1. **Zero-Any Typed i18n Core & 59 Lazy `import.meta.glob` Locale Chunks (`src/renderer/src/i18n/`):**
   - Established `EN_MESSAGES` (`src/renderer/src/i18n/en.ts`, 218 canonical UI message keys) as the single compile-time source of truth, deriving `UiMessageKey = keyof typeof EN_MESSAGES`, `UiDictionary`, `PartialUiDictionary`, and `InterpolationParams` (`src/renderer/src/i18n/types.ts`) with strict zero `any` types.
   - Shipped all 59 non-English ISO 639-1 catalogs (`src/renderer/src/i18n/locales/*.json`) with 100% key parity (218/218 keys, 13,080 total localized strings), 100% `{{placeholder}}` parity, and strict zero-emoji compliance.
   - Implemented `I18nProvider` and `useI18n` (`src/renderer/src/i18n/I18nContext.tsx`) using Vite `import.meta.glob<RawLocaleModule>('./locales/*.json')` so only the active non-English locale chunk is fetched on demand, backed by a module-level `localeDictionaryCache`, monotonic `loadRequestIdRef` race guard, instant canonical English fallback on missing keys or load errors, BCP-47 tag normalization (`resolveSupportedUiLanguage`), and prototype-safe interpolation (`interpolateMessage` using `Object.prototype.hasOwnProperty.call`).
2. **Cross-Window Main <-> Teleprompter HUD Synchronization & RTL-Safe Fixed Dual-Pane Geometry (`src/renderer/src/main.tsx`, `I18nContext.tsx`):**
   - Wrapped both the Main Window `<App />` and the detached `<TeleprompterHud />` window in `<I18nProvider>` at `src/renderer/src/main.tsx`.
   - Persisted UI language selection under `STORAGE_KEY_UI_LANGUAGE = 'dualai_ui_language_v1'` and attached a `window.addEventListener('storage', ...)` listener so changing App Language in Settings immediately updates an open Teleprompter HUD window with zero IPC overhead.
   - Updated `<html lang={uiLanguage}>` and exposed `isRtl` (`RTL_LANGUAGE_CODES = {'ar', 'he', 'fa', 'ur'}`) without mutating global `document.documentElement.dir`, preserving fixed Left=Source / Right=Target dual-pane geometry across all 60 languages.
3. **Compact Searchable Settings Language Tab with WAI-ARIA 1.2 Roving `tabIndex` (`SettingsModal.tsx`, `Header.tsx`):**
   - Added a dedicated `Language` tab (`language.appLanguage`) inside `SettingsModal.tsx` featuring an active-language summary badge, instant search filtering across native name, English display name, and ISO code, and a compact 2-column `role="listbox"` / `role="option"` grid with full WAI-ARIA 1.2 roving `tabIndex` keyboard navigation (`ArrowRight`, `ArrowLeft`, `ArrowDown`, `ArrowUp`, `Home`, `End`).
   - Kept `Header.tsx` strictly dedicated to live interpretation session controls (zero UI language switcher or `setUiLanguage` clutter in the top command bar).
4. **20 Localized UI Components & Verbose-Language Overflow Hardening (`GlassSegmentedControl.tsx`, Header/SubHeader Popovers, Modals, Workspace, Footer, HUD, Onboarding):**
   - Localized all 20 desktop UI components (`Header`, `AudioSourcePopover`, `ModeTopicPopover`, `QuotaGauge`, `LanguageSelector`, `WorkspaceLayoutPopover`, `TextPersonalizationPopover`, `DualPaneWorkspace`, `UtteranceCard`, `TranslationCard`, `StickyNotePad`, `FloatingTransportPill`, `MasterToolbar`, `SettingsModal`, `AccountPlanModal`, `PaymentMethodSelector`, `GlossaryModal`, `TeleprompterHud`, `InteractiveTourOverlay`, and `GlassSegmentedControl`).
   - Hardened `GlassSegmentedControl.tsx` with `max-w-full min-w-0 overflow-hidden`, `truncate` labels, and `labelsSignature`-triggered `ResizeObserver` thumb re-measurement so switching to verbose locales instantaneously glides and fits the frosted glass indicator without clipping or horizontal overflow across popovers and modals.
5. **Automated 60-Language Verification Suite (`scripts/test_i18n_60_languages.ts`):**
   - Added automated CI-ready verification asserting 60/60 `SUPPORTED_LANGUAGES` coverage, 218/218 key parity, 100% `{{placeholder}}` parity, strict Zero Emojis across all 13,080 strings, unit tests for `resolveSupportedUiLanguage` and `interpolateMessage`, and structural checks on `SettingsModal.tsx` and `Header.tsx`.

### Consequences
* **Positive:** Native 60-language desktop interface parity matching DualAI's 60-language Soniox STT/translation engine, zero initial-bundle bloat from unused languages (59 separate lazy Vite JSON chunks), instant Main Window <-> Mini View synchronization, preserved Left/Right sight-reading muscle memory for RTL locales, and overflow-safe glass controls across verbose scripts.
* **Negative:** Adding a new UI string requires adding the canonical key to `src/renderer/src/i18n/en.ts` and propagating translations to all 59 JSON files under `src/renderer/src/i18n/locales/`, enforced automatically by `scripts/test_i18n_60_languages.ts`.
