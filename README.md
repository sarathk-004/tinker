# Tinker — AI Architecture Diagram Studio 🛠️

> Real-time, voice-driven architecture diagramming powered by Gemini AI and interactive React Flow diagrams.

![Tinker Banner](https://img.shields.io/badge/Gemini-3.8%20Flash-blue?style=for-the-badge&logo=google)
![React](https://img.shields.io/badge/React-18-61DAFB?style=for-the-badge&logo=react)
![TypeScript](https://img.shields.io/badge/TypeScript-5.5-3178C6?style=for-the-badge&logo=typescript)
![TailwindCSS](https://img.shields.io/badge/TailwindCSS-3.4-38B2D9?style=for-the-badge&logo=tailwindcss)

---

## ✨ Features

- **🗣️ Natural Voice Architecture Control**: Speak architecture changes naturally (e.g. *"Client talks to load balancer"*, *"Add Redis between them"*, *"Remove it"*).
- **🤖 Typed commands**: plain commands are understood instantly by a built-in parser; free-form requests use Gemini on the server (validated, atomic, with clarifying questions). Voice returns later.
- **💾 Saved diagrams**: edit, refresh, and your diagram is still there; edits retry safely and stale tabs cannot overwrite each other.
- **🔄 Auto-healing Connections**: Intelligently reconnects predecessor and successor nodes when intermediary nodes (like caches or proxies) are removed.
- **⚡ Parallel & Bidirectional Edges**: Full multigraph Dagre layout support for bidirectional services and multi-channel connections.
- **🎨 Interactive Canvas**: Powered by `@xyflow/react` with custom styled nodes, auto-layout (LR & TB), highlighting, and status feedback.

---

## 🚀 Quick Start

This is the local edition: it runs on your computer, with no account, no sign-in and no hosting. Node 24 or newer.

```bash
git clone -b local-edition https://github.com/sarathk-004/tinker.git
```

```bash
cd tinker
```

```bash
npm install
```

```bash
npm start
```

Then open http://localhost:5173. The first start creates a local database in `server/.data`.

AI features are optional: copy `.env.example` to `.env` and set `GEMINI_API_KEY`. Without a key, editing, the advisor, requirements and the
GitHub import all work.

The API has no sign-in, so it listens on this computer only. Do not put it behind a public address.

## 💡 Example Voice / Text Commands

- *"Client talks to load balancer"*
- *"Add Redis between them"*
- *"Remove it"*
- *"Add a payments service and connect it to postgres"*
- *"Highlight load balancer"*
- *"Reset canvas"*

---

## 🛠️ Tech Stack

- **Framework**: React 18 + Vite
- **Language**: TypeScript
- **State Management**: Zustand
- **Diagramming & Layout**: `@xyflow/react` + `@dagrejs/dagre` (Multigraph enabled)
- **Styling**: Tailwind CSS + Lucide Icons
- **AI**: Google Gemini API (`generateContent` with Function Calling & Bidi Streaming)
