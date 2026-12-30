# SpecPilot

[中文](./README.md) | **English**

SpecPilot is a **local multi-agent engineering workbench** for individual developers and small engineering teams. It brings local Coding CLIs (Codex, Antigravity, Claude Code, OpenCode, Pi) into one observable, isolated, verifiable, and resumable workspace—with desktop and mobile remote control.

---

## Key Features

### 1. Dynamic Multi-Agent Team Orchestration (Playbooks)
- **Follow-Session or Pinned Lead**: By default, the current chat session's agent acts as the team Lead so context flows naturally; teams can also explicitly pin a fixed Lead provider, model, and reasoning effort.
- **Clear Three-Tier Member Roles**: Compose `0–6` members per team with explicit roles—**Research** (read-only analysis), **Implement** (read-only analysis or isolated writes as needed), and **Review** (always runs in a fresh read-only session). Disabled optional members do not block starting the team.
- **Deterministic Engine Gates**:
  - **Confirm plans before edits**: Pause for user approval before write dispatches execute; pure Q&A and read-only research proceed without interruption.
  - **Require review for changes**: Every modified Git worktree must pass an independent read-only review (`PASS`) bound to the live checkpoint and host verification evidence before merge. `CHANGES_REQUESTED` automatically routes rework back to the original coding session; `PLAN_INVALID` returns to the Lead to revise the plan.
- **Per-Task Temporary Provider Handoff**: When a worker or review node fails, hits rate limits, or blocks, hand off that single node to another eligible built-in agent on the same worktree with its existing edits, goal, and ledger preserved—without editing the team config or re-running sibling branches.

### 2. Single-Agent & Parallel Workflows
- **Direct Single-Session Mode**: Zero orchestration overhead for everyday coding, with direct or isolated Git worktree execution, inline diff comments, and one-click revert.
- **Multi-Model Race (`/race`)**: Run multiple models in parallel on isolated worktrees for side-by-side comparison before merging the winner.
- **Read-Only Roundtable (`/discuss`)**: Let multiple agents analyze architecture or tough bugs and synthesize conclusions without modifying workspace files.
- **Project Memory**: Asynchronously extracts explicit user decisions with revoke, supersede, and drift checks decoupled from ephemeral chat histories.

### 3. Isolation & Engineering Reliability
- **Isolated Worktrees & Host Verification**: Every writer operates in its own Git worktree; the host runs bounded verification checks and binds results to the exact checkpoint before independent review.
- **Idle-Based Timeouts & Process Cleanup**: Active output, reasoning, and tool events extend the turn deadline while approval waits pause the clock. Cancellation and timeout wait for full process-group exit (`ESRCH`) before committing terminal state.
- **Unified Security Boundaries**: Control APIs bind to `127.0.0.1`, HTML previews run on signed isolated origins (`*.preview.localhost`), credential filtering and redaction share a single source of truth, and command execution supports macOS `sandbox-exec` and Linux `bubblewrap`.

### 4. Remote Control & In-App Updates
- **Remote Pairing & Mobile Touch UI**: Pair phones (iOS Safari / Android Chrome) or another desktop over HTTPS reverse proxy (e.g., Tailscale) using one-time pairing codes to monitor runs, review diffs, approve steps, and dispatch tasks.
- **Verified In-App Updates**: Desktop apps perform a silent startup check and support manual update checks, verifying the official `.sha256` checksum before opening the DMG or launching the installer.

---

## Platform Support

| Platform | Distribution | Notes |
|---|---|---|
| **macOS (Apple Silicon)** | Full Desktop App (`.dmg`) | Includes local Bridge, full multi-agent orchestration, previews, and integrated terminals |
| **Windows (x64)** | Full desktop (Windows validation pending) | This branch starts a local Bridge without WSL2. Use `--thin` for remote hosts only. |
| **Linux (x86_64 / arm64)** | Headless Host CLI | Run `specpilot serve` on Linux servers and control remotely from desktop or mobile browsers |
| **iOS / Android** | Mobile Browser / PWA | Pair with a remote-enabled Mac, full Windows desktop or Linux host with touch-optimized drawers and diff annotations |

---

## Installation & Quick Start

### Option 1: Install on macOS with Homebrew (Recommended)

```bash
# Install
brew install --cask chenxicore/tap/specpilot

# Upgrade
brew upgrade --cask specpilot
```

> Note: macOS builds are currently locally ad-hoc signed without Apple notarization. If Gatekeeper blocks first launch, install with `brew install --cask --no-quarantine chenxicore/tap/specpilot` or allow it in System Settings → Privacy & Security.

### Option 2: Download Prebuilt Installers

Download the installer and matching `.sha256` file from [GitHub Releases](https://github.com/chenxicore/spec-pilot/releases/latest):

- **macOS (Apple Silicon)**: Download `SpecPilot-<version>-macOS-arm64.dmg`, verify SHA-256, and drag `SpecPilot.app` to Applications.
- **Windows (x64)**: Download `SpecPilot-Setup-<version>-Windows-x64.exe`, verify SHA-256, and run the per-user installer (unsigned executable; Windows SmartScreen may ask for confirmation on first run).

> Check the release notes: older installers are thin clients. The full host needs Git for Windows and an authenticated native CLI (Codex, Claude Code or Antigravity). Sign-in links may require symbolic link privileges. Use Settings → Remote & Hosts to configure Tailscale Serve for mobile pairing or switch to a Mac / Linux / WSL2 host.

### Option 3: Build & Run from Source

Requirements: Node.js `>= 22.13` (24 recommended), `corepack` / `pnpm`, Git, and at least one installed and authenticated local Coding CLI (Codex, Antigravity, Claude Code, OpenCode, or Pi).

```bash
# 1. Install dependencies
corepack enable
corepack pnpm install --frozen-lockfile

# 2. Build desktop & runtime packages
corepack pnpm run desktop:build

# 3. Launch Desktop app (macOS)
corepack pnpm --dir packages/desktop run start
```

### Linux Headless Host Mode

Run SpecPilot as a headless host on a Linux server or WSL2:

```bash
# Start loopback host server (expose via a trusted HTTPS proxy such as Tailscale Serve)
node packages/cli/dist/index.mjs serve --port 4318

# Generate a one-time pairing code for mobile or Windows thin clients
node packages/cli/dist/index.mjs pair --scope admin
```

---

## Development & Verification

```bash
# Typecheck all desktop packages
corepack pnpm run desktop:typecheck

# Build all desktop packages
corepack pnpm run desktop:build

# Run desktop regression test suite serially
pnpm_config_workspace_concurrency=1 corepack pnpm run desktop:test

# Typecheck root & legacy workbench
corepack pnpm exec tsc --noEmit && corepack pnpm --dir workbench-v2 exec tsc --noEmit
```

---

## Repository Structure

```text
packages/
  core-runtime/   Multi-provider CLI adapters, idle turn clock, warm process pool, OS sandbox wrappers
  orchestrator/   Dynamic orchestration engine, DAG scheduler, worktrees, Playbooks, memory, Bridge API
  ui/             Responsive React workbench UI for desktop and mobile
  desktop/        Electron shell, isolated preview host, multi-host client, verified updater, packagers
  cli/            Local & Linux headless host CLI (status / serve / pair / devices / webhooks)
src/              Shared security boundaries, credential redaction, execution sandbox, process supervision
.github/          Automated macOS & Windows release build and checksum verification workflow
```

---

## Security Notes

- SpecPilot targets local workspaces and binds its control API to `127.0.0.1` by default.
- Remote access requires a trusted HTTPS reverse proxy (such as Tailscale Serve) and enforces one-time pairing codes, `HttpOnly` session cookies, CSRF headers, and admin/operator permission scopes.
- macOS / Linux sandbox boundaries: Codex write mode disables tool network access and excludes shared temp directories; other write-capable CLIs run under host filesystem isolation with private temp directories while retaining provider network access. Use a dedicated OS user or container for stricter isolation requirements.
- Windows: run trusted projects only. `auto` retains path checks, private temp directories and execution limits, not OS file or network isolation. Reviews rely on protocol and tool permissions. `SPECPILOT_EXECUTION_SANDBOX=required` rejects execution without OS isolation.

---

## License

Released under the [MIT License](./LICENSE).
