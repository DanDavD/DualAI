# DualAI

Cross-platform desktop app (macOS & Windows) for real-time call transcription and two-way translation, built for medical, legal, and corporate interpreters.

DualAI captures native system audio without virtual cables, streams speech-to-text and translation across 60 languages with zero stored data, and runs on a lean full-stack architecture engineered to serve 100+ concurrent users cost-effectively.

---

## Architecture Overview

```text
Desktop App (Electron + React 19 + Native CoreAudio / WASAPI)
        │  WSS / HTTPS (TLS 1.3 + Supabase JWT)
        ▼
Zero-Trust Cloud Gateway (Node.js + TS on Fly.io)
   ├── STT Proxy ──────────► Soniox Realtime WS (stt-rt-v6) [Deepgram nova-3 fallback]
   ├── Translation Proxy ──► Gemini (gemini-3.5-flash-lite) [OpenRouter hedged fallback]
   ├── Auth & Quota ───────► Supabase (Auth + Postgres RLS + Atomic RPCs)
   └── Billing Webhooks ───► Paddle (Merchant of Record)
```

- **Zero-Trust API Isolation:** No AI or database secrets exist in the Electron bundle. All upstream AI calls are authenticated and proxied by `server/`.
- **Zero Data Retention (ZDR):** Audio frames and transcripts live strictly in volatile RAM during active sessions. Nothing is recorded, logged, or stored in a database.

---

## AI Pipeline & APIs

- **Real-Time Speech-to-Text (`server/src/proxy/sonioxWsProxy.ts`):** Streams live PCM audio over WebSockets to Soniox `stt-rt-v6` (with Deepgram `nova-3` fallback) for 60-language auto-detection and up to 15-speaker diarization.
- **Low-Latency Translation (`server/src/proxy/geminiStreamProxy.ts`):** Streams incremental clause-level translations through `gemini-3.5-flash-lite` (`@google/genai`), with an optional OpenRouter (`meta-llama/llama-4-scout`) hedged fallback if latency spikes.
- **Native Audio Capture (`src/`):** Uses macOS CoreAudio (macOS 13+) and Windows WASAPI Loopback (Windows 10/11) directly, eliminating third-party loopback drivers.

---

## Token & Cost Optimization

Keeping interpreter plans affordable requires strict control over both STT minutes and LLM tokens:

1. **Smart Silence Gating & Upstream Hibernation:** Client-side VAD (`onnxruntime-web`) pauses audio transmission during silence or hold times. Server-side idle (`3.5s`) and mute (`1.0s`) hibernation cleanly closes upstream STT WebSockets so silent hold minutes cost `$0`.
2. **Delta-Only Translation & Compact Prompts:** Only finalized or newly spoken clauses are sent for translation — never the full conversation history. System prompts are kept minimal and output-only on `gemini-3.5-flash-lite` to minimize input/output tokens per hour.
3. **Batched Quota Metering (`server/src/quota/`):** Active usage seconds are metered in memory and flushed to Supabase every `25s` (plus guaranteed flush on disconnect) instead of writing on every audio chunk, keeping database load and cost flat.

---

## Full-Stack Components

| Layer | Stack | Location |
| --- | --- | --- |
| **Desktop Client** | Electron, React 19, TypeScript, Tailwind CSS v4, `electron-vite` | `src/` |
| **Cloud Gateway** | Node.js, TypeScript, `ws`, `@google/genai`, Fly.io (`fly.toml`) | `server/` |
| **Auth & Quota DB** | Supabase Auth, Postgres with Row Level Security (RLS) | `supabase/` |
| **Billing** | Paddle Checkout & Webhook verification (`@paddle/paddle-node-sdk`) | `server/src/billing/` |
| **Distribution** | `electron-builder` (`.dmg` / `.exe`) + `electron-updater` via GitHub Releases | `.github/`, `electron-builder.yml` |

---

## Operating & Shipping for 100+ Concurrent Users

- **Fly.io Production Runtime (`fly.toml`):** Runs `dualai-cloud-gateway` (2 vCPU, 2 GB RAM, `min_machines_running = 1`, `auto_stop_machines = "off"`) with connection limits (`soft_limit = 220`, `hard_limit = 350`), `/v1/health` checks every `20s`, and `30s` graceful `SIGTERM` draining.
- **Concurrency & Abuse Protection (`server/src/security/`):** Enforces JWT verification, per-user rate limiting (`rateLimiter.ts`), and a translation bulkhead (`translationBulkhead.ts`) so traffic spikes from one session never degrade latency for other active interpreters.
- **Automated Releases & Updates:** Tagging a release triggers GitHub Actions to build macOS and Windows installers and publish them to GitHub Releases. Installed apps pull updates automatically via `electron-updater`.
- **Pre-Release Gates:** Run `npm run typecheck`, `npm run security:gate`, and `npm run verify:rls` before shipping gateway or schema changes.

---

## Local Development

### Prerequisites
- Node.js 20+ and `pnpm` 9+
- Copy `.env.example` to `.env` and `server/.env.example` to `server/.env`

### Commands

```bash
pnpm install

# Start desktop app (Electron + Vite)
pnpm run dev

# Start local cloud gateway (http://localhost:8787)
pnpm run dev:gateway

# Full typecheck (client + Electron main + gateway)
pnpm run typecheck

# Security & Supabase RLS verification
pnpm run security:gate
pnpm run verify:rls

# Build installers
pnpm run build:mac
pnpm run build:win
```
