<div align="center">

# Liora

**A lightweight, open-source real-time voice & screen-sharing desktop companion powered by xAI Grok Voice.**

[![License: MIT](https://img.shields.io/badge/License-MIT-a78bfa.svg)](./LICENSE)
[![xAI Grok Voice](https://img.shields.io/badge/Engine-xAI%20Grok%20Voice-111118.svg)](https://x.ai)
[![Desktop: Electron](https://img.shields.io/badge/Desktop-Windows%20%7C%20macOS%20%7C%20Linux-38bdf8.svg)](#quick-start)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-34d399.svg)](#from-source)

[English](./README.md) · [简体中文](./README.zh-CN.md)

</div>

---

## Why I Built Liora

Grok Voice has some of the most expressive, natural, human-feeling real-time speech available today. Yet many people don't necessarily need a full GrokBot cloud computer subscription — and it felt like a real shame if that meant missing out on experiencing Grok Voice.

**Liora** is a minimal, local-first desktop client built specifically for the **xAI Grok Voice Realtime API**:

- **Pay only for what you use** — top up a small balance on your own xAI API account, paste your key into Settings, and start talking immediately. No recurring cloud-PC subscription required.
- **Real-time voice + screen-sharing companionship** — shrink Liora into an always-on-top floating orb that tucks neatly into your screen edge while you code, write, research, or unwind. Turn on Screen Companion whenever you want someone beside you to see what you're working on, help untangle your thoughts, and check in on you.
- **Built for late-night builders** — may Liora bring a little extra care and warmth to every quiet night you spend chasing your own ideas.

> *"Wishing you happiness, dear stranger."*  
> *「陪你在每一个努力实现自己的想法的夜晚，多一份关心，多一份温暖。祝你幸福，陌生的朋友。」*

---

## Key Features

| Feature | What It Does |
|---|---|
| **Pure xAI Grok Voice Engine** | Direct full-duplex WebSocket connection to `wss://api.x.ai/v1/realtime` (`grok-voice-latest`) with 40 ms PCM16 audio streaming, 25 ms playback scheduling, and instant server-VAD + local barge-in. |
| **All Official xAI Voices** | Choose from xAI's full voice roster (`liora` recommended, plus `ara`, `eve`, `sal`, `rex`, `leo`, `aurora`, `carina`, `luna`, `orion`, `helix`, `zagan`), live API voice discovery, and custom voice ID support. |
| **Floating Edge-Snap Orb** | Switch between the compact `460×760` frameless dark window and a transparent `132×132` **always-on-top floating orb**. Drag it anywhere on screen; drop it near the left or right edge to auto-hide into a subtle glowing tab that slides back out when your mouse approaches. |
| **Real-Time Screen Companion** | Opt-in screen sharing (OFF by default). On Windows, combines native **Win32 full-window capture** + **offline WinRT OCR (~22 ms warm)** for near-instant text/code/error sync with **zero extra API cost**, automatically falling back to **xAI Vision (`grok-4.20-0309-non-reasoning`, 1280×720)** for images/games. Supports voice triggers like *"look at my screen"*. |
| **GrokBot-Style Persona & Encrypted Memory** | Edit Liora's persona prompt directly in Settings, upload your own custom circular avatar, and let **local AES-256-GCM encrypted SQLite memory** silently compress your conversations in the background (at 20 turns or on hangup, deleting raw transcripts right after). |
| **Bilingual UI (EN / 中文)** | Defaults to English with a one-click **`English \| 中文`** toggle in Settings (no reload required). Default open-source persona automatically adapts to whatever language you speak. |
| **Featherweight & Fast** | Zero heavy frontend frameworks — pure TypeScript + Vite (~15 KB gzipped JS, ~120 ms build). |

---

## Architecture

```mermaid
flowchart LR
    UI["Electron Frameless Window / Floating Orb<br/>(Pure TypeScript + 40ms AudioWorklet)"]
    SRV["Local Node Engine (127.0.0.1 only)<br/>API Key Store · WS Bridge · Memory"]
    OCR["Windows Offline WinRT OCR (~22ms)<br/>+ Win32 Full-Window Capture"]
    DB[("Local Encrypted SQLite<br/>AES-256-GCM (private/)")]
    XAI_RT["xAI Realtime Voice<br/>wss://api.x.ai/v1/realtime"]
    XAI_CHAT["xAI Chat & Vision<br/>grok-4.20-0309-non-reasoning"]

    UI <-->|"Unified /ws (PCM16 + Events)"| SRV
    UI -->|"Opt-in Screen Frame"| OCR --> SRV
    SRV <-->|"Direct (via local network/VPN)"| XAI_RT
    SRV -->|"Silent Memory Compress & Image Fallback"| XAI_CHAT
    SRV <--> DB
```

---

## Quick Start

### Option 1: Windows Installer (Easiest)

1. Download **`Liora Setup 0.1.0.exe`** (installer) or **`Liora 0.1.0.exe`** (portable) from the [Releases](../../releases) page.
2. Launch **Liora** and click the top-right **Settings** icon (you can switch between `English` and `中文` right at the top).
3. Paste your **xAI API Key** (get one at [console.x.ai](https://console.x.ai)), click **Save & Connect**, pick your favorite voice, and click the main button to start talking!

> **Note:** On first launch of an unsigned open-source Windows build, SmartScreen may show a warning — click *More info → Run anyway*.

### Option 2: Run From Source

**Prerequisites:** Node.js `22+` (tested on Node `26`).

```bash
git clone https://github.com/GeraintLi10/grokbot-screenshare.git
cd grokbot-screenshare
npm install
npm run build
npm start
```

Or on Windows, simply double-click **`start-windows.bat`** — it checks Node, installs/builds on first run, and opens the standalone desktop app.

### Build Your Own Windows `.exe` Installer

```bash
npm run build
node packages/desktop/scripts/bundle-server.mjs
cd packages/desktop
npx electron-builder --win
```

Output installers are written to `release/` (automatically gitignored and verified free of any local private data).

---

## Project Structure

```text
liora-voice-shell/
├── config/
│   └── persona.example.md      # Clean neutral open-source default persona
├── docs/
│   └── xai-voice.md            # xAI Realtime & voice mapping reference
├── packages/
│   ├── core/                   # Shared TypeScript contracts & PCM16 resampling utilities
│   ├── adapters/               # xAI Realtime adapter, voice catalog & unit tests
│   ├── server/                 # Local 127.0.0.1 HTTP/WS engine, encrypted SQLite memory & vision
│   ├── web/                    # Ultra-lightweight Vite + TypeScript UI & EN/ZH i18n
│   └── desktop/                # Electron frameless window, floating orb & Win32 OCR capture
├── start-windows.bat           # One-click Windows launcher
├── start.sh                    # macOS / Linux dev launcher
└── LICENSE                     # MIT License
```

---

## Privacy & Security

- **Localhost only (`127.0.0.1`)**: The local backend never binds to `0.0.0.0` or exposes ports to your LAN/internet.
- **Keys never touch the browser**: Your `XAI_API_KEY` is stored strictly on the local backend (`private/config.json` in dev, `%APPDATA%\Liora\private\` in packaged installs). It is never written to `localStorage` and never returned in plaintext by any API.
- **Encrypted local memory**: All memory profiles and compressed summaries are encrypted at rest with **AES-256-GCM** in SQLite; raw conversation turns are deleted immediately after background compression.
- **Opt-in screen sharing**: Screen capture is **OFF by default**, runs only while you explicitly enable it, and prioritizes local offline OCR before ever sending a frame to xAI Vision.
- **Zero telemetry**: No analytics, no relay servers, no third-party tracking.

---

## Disclaimer

- Liora is an independent open-source project and is not affiliated with xAI.
- Please review [xAI's Terms of Service](https://x.ai/legal/terms-of-service) and set a daily spending limit in your xAI Console.
- Audio watermark removal and using model outputs to train competing models are prohibited by xAI's usage policy.

## License

Licensed under the [MIT License](./LICENSE).
