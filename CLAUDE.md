# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Agent Ops Center — Claude Code Project

## Project Overview

A real-time visual dashboard that displays Claude Code sub-agents as animated avatar tiles in a Hollywood Squares / Zoom-style grid. Each agent has a personality avatar that physically acts out what it's doing (thinking, coding, spawning sub-agents, reading, testing, erroring, idle).

## Current State (read first)

Gander is **built and shipping** — a Svelte 5 dashboard (`web/`, built into `dashboard/dist/`), a zero‑dependency Node bridge (`bridge/`), Claude Code hooks (`hooks/`), and a `node --test` suite (`test/`). See **[README.md](README.md)** for what it does and how to install.

**Working in this repo** (Windows/PowerShell shown; on macOS/Linux swap `start`→`open`/`xdg-open`):

```powershell
cd web; npm install; npm run build     # build the dashboard -> dashboard/dist/ (what the bridge serves)
cd web; npm run dev                     # hot-reload dev server
node bridge/server.js --port 3131       # the zero-dep bridge on :3131
node --test "test/**/*.test.js"         # run the test suite (zero deps; the mod has its own: claude plugin test mods/gander-feed)
node install.js                         # merge the global Claude Code hooks (or: --project)
```

After editing anything in `web/src/`, run `npm run build` in `web/` so the served `dashboard/dist/` is current.

## Facts that trip people up

- **Three views**: Office floor, Mosaic and Tower. File layout and API routes are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md); features are in [docs/FEATURES.md](docs/FEATURES.md).
- **Stack**: Svelte 5 in `web/`, a Node bridge with no dependencies in `bridge/`. Do not add an npm dependency to the bridge.
- **States the bridge accepts**: `idle`, `thinking`, `coding`, `spawning`, `reading`, `error`, `testing`, `done`, `awaiting` (`VALID_STATES` in `bridge/server.js`). Anything else is rejected. The Tower derives `running` and `searching` itself from the tool name.
- **Ideas taken from talks and videos** are logged in [docs/idea_ledger.json](docs/idea_ledger.json). Check it before adding a feature someone else suggested.

## Design Principles

- **Zero latency feel** — avatar state changes must be instant, no debounce on transitions
- **Non-intrusive** — dashboard runs in a separate window; never blocks Claude Code terminal
- **Personality** — avatars should feel alive even when idle; subtle micro-animations always running
- **Accessible** — all state info also conveyed via text label and color; not just animation
- **Portable** — works on macOS, Linux, Windows (WSL). No Electron required.
