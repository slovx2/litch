<div align="center">

<img src="docs/images/litch-logo.png" width="420" alt="Litch">

**One window for Claude Code, Codex, Pi and other coding agents, on this machine and on remote devices.**

[![Latest release](https://img.shields.io/github/v/release/slovx2/litch?label=release)](https://github.com/slovx2/litch/releases/latest)
[![License](https://img.shields.io/github/license/slovx2/litch)](LICENSE)
![Platforms](https://img.shields.io/badge/platforms-macOS%20%C2%B7%20Windows%20%C2%B7%20Android%20%C2%B7%20iOS-informational)

[简体中文](README.md) | **English**

</div>

Litch is a desktop client built around remote connections. Connect to remote devices over your own SSH, follow the same sessions from desktop and phone, give agents a built-in browser and Computer Use, and let a manager run a team of agents for you.

> **Walkthrough video (YouTube, 8 min):** [Build an unattended AI dev manager on a remote server (board controls, GitHub/Feishu demos & any-AI prompt)](https://youtu.be/K5yCw0Qpo-I)

<p><img src="docs/images/en/retro-dark-chat.png" width="100%" alt="Retro skin, dark: a conversation"></p>

## Features

### 🌐 Remote and mobile

- **Remote connections.** Use your own SSH config and keys. The device's SSH server must be reachable; no additional Litch port needs to be exposed. Dropped connections reconnect automatically.
- **Mobile (Android and iOS).** Connect straight to remote devices over SSH, no desktop needed: browse sessions, send messages, answer approvals, open terminals, view files, and manage managers and scheduled tasks. Tablets get split views.
- **Pair a phone by QR code.** The desktop (or `litch pair` on that machine) shows a QR code; the phone creates its own key and enrolls it on that machine while you confirm a matching code on the computer. The computer's keys never leave it, and each phone can be revoked on its own.
- **Built-in Tailscale.** Android and iOS do not occupy the system VPN, so they coexist with your own. Auto mode recognizes tailnet addresses; see the [phone connection guide](skills/litch-manual/references/phones.md#内嵌-tailscale-网络).
- **Scheduled tasks.** Tasks live on the device and run on schedule, even while the desktop is closed. Each run starts a new session or continues an existing one.

### 🧩 Harnesses and managers

> Connect Feishu and GitHub, and your manager gets to work as events arrive. It plans, dispatches and wraps up on its own, and only comes to you when it needs a decision or a hand.

- **Many harnesses.** Claude Code, Pi and Codex, plus experimental DeepSeek Harness (DSH), OpenCode, Antigravity and ACP agents (Gemini CLI, Qwen Code and more), all in one window.
- **Cross-harness sessions.** A session can spawn sub-sessions on any harness: a Claude Code session can start Codex or Pi sub-sessions, and the other way round. Sub-sessions nest under their parent, report back when they finish, and wake the parent when it needs to continue.
- **Managers.** A session that runs other sessions. Give it a goal and it splits the work into worklines (with their own harness, model and, optionally, worktree), reviews their reports, wraps up, and hands back what needs your call. Long-running managers compact their context automatically while idle.
- **Manager board.** The overview shows the status the manager keeps up to date. The console groups **Decisions**, **For you**, **Suggestions** and **Reports**, which you can answer, start or dismiss from desktop or phone.
- **Feishu and GitHub.** Mentioning the bot in a Feishu group or messaging it directly wakes the manager with a batch of messages, and the manager can post back (optionally after approval). GitHub mentions, assignments and similar events are collected and verified by the device, then handed to the manager to triage; finished work is reported on the original thread.
- **Unattended.** Managers connected to Feishu or GitHub, and their worklines, never sit waiting for a person. Questions and approvals become decisions on the board. File copies, commands and browser access on the desktop show non-blocking approval cards in the conversation; once approved, they run in the background or wake the session to retry.

### 🖥️ Browser and Computer Use

- **Browsers.** Share the built-in browser with your agent, with remote localhost forwarded over SSH. The Chrome extension also lets agents use tabs and sites you approve.
- **Computer Use (macOS and Windows).** Once enabled, agents can operate ordinary apps; access to the released Litch app itself requires separate approval. An on-screen notice shows activity, and Esc stops it.
- **Operate this computer.** Once you approve, agents on remote devices can run commands, read and write files, and copy files between the two machines on the desktop computer. Off by default, turned on per device.

### ⌨️ Panels for coding

A terminal that survives a dropped connection, a file tree, and diff review.

See the [product manual](skills/litch-manual/SKILL.md) for features and platform limitations.

## Screenshots

### Retro (default)

<p><img src="docs/images/en/retro-dark-activity.png" width="100%" alt="Retro skin, dark: activity expanded to show a diff"></p>
<p><img src="docs/images/en/retro-light-stream.png" width="100%" alt="Retro skin, light: an answer streaming in"></p>

### Literary

<details>
<summary>Show the Literary skin</summary>

<p><img src="docs/images/en/human-light-chat.png" width="100%" alt="Literary skin, light: a conversation"></p>
<p><img src="docs/images/en/human-light-activity.png" width="100%" alt="Literary skin, light: activity expanded to show a diff"></p>
<p><img src="docs/images/en/human-dark-stream.png" width="100%" alt="Literary skin, dark: an answer streaming in"></p>

</details>

The screenshots show demo data. Skin, light or dark, and language (中文 / English) can be switched at any time.

## Download

Desktop and Android installer filenames include a version number. The fixed links below open the latest release; choose the matching file under Assets.

| System | Download or install | Notes |
|---|---|---|
| macOS (Apple Silicon) | [Latest release](https://github.com/slovx2/litch/releases/latest): `Litch-<version>-macos-arm64.dmg` | Signed and notarized by Apple. Open it and drag Litch into Applications |
| Windows (x64) | [Latest release](https://github.com/slovx2/litch/releases/latest): `Litch-<version>-windows-x64-setup.exe` | Supports Windows 11 with Windows PowerShell terminals. Administrator accounts cannot yet pair phones by QR code. The installer is unsigned and installs for the current user without administrator rights |
| Android (arm64, Android 7.0 or later) | [Latest release](https://github.com/slovx2/litch/releases/latest): `Litch-<version>-android-arm64.apk` | Install it directly; the first time, Android asks you to allow installing unknown apps. The app generates its own SSH key; add its public key to the remote machine's `authorized_keys` to connect |
| iOS | [App Store](https://apps.apple.com/app/id6831062826) | iPhone and iPad; iOS releases separately from the desktop and Android apps |
| Device adapter | [Install and usage](ADAPTER.en.md#install-and-run) | Install script, source setup and remote device configuration for Linux and macOS |
| Homebrew (macOS) | `brew install slovx2/tap/codex-harness-adapter` · [Usage](ADAPTER.en.md#macos-homebrew-background-service) | Installs the device adapter; supports Apple Silicon |

The app ships with its own copy of the adapter and, when opened, gathers the Claude Code, Pi, DSH, OpenCode and codex installed on this machine under the device named Local; install and sign in to those harnesses separately. With the adapter installed on a remote device, one connection reaches every harness on that machine. There is no installer for Intel Macs yet; run it from source there.

It also installs a skill, the Litch manual (`litch-manual`, source in [`skills/litch-manual`](skills/litch-manual)), into the harnesses on this machine (`~/.agents/skills`, linked into `~/.claude/skills` and others), so an agent can explain Litch and change its settings through the `litch config` command; turn this off in Settings.

## Run from source

Requires Node.js 24.

```sh
git clone https://github.com/slovx2/litch.git
cd litch
npm ci
npm run client:setup
npm run client:start:mock
```

That shows demo data. To see real sessions, start the adapter as described in the [adapter guide](ADAPTER.en.md), then hand its socket to the client:

```sh
LITCH_ENTRY=~/.codex-harness-adapter/pi/runtime.sock npm run client:start
```

Replace `pi` with `claude-code`; use `~/.codex-harness-adapter/device/device.sock` to get every harness over one connection; or point it at the socket of a native codex started with `codex app-server --listen unix://<path>`.

On macOS you can package it into an app you can open directly. It lands under `apps/desktop/out`. Run `npm run client:setup` from above first; the app ships with its own copy of the adapter, so the adapter has to be built too (this needs Go):

```sh
npm run setup
npm run client:pack
open apps/desktop/out/Litch-darwin-arm64/Litch.app
```

When it opens, it starts that adapter by itself, and the Claude Code, Pi, DSH, OpenCode and codex installed on this machine show up under the device named Local (codex uses your own data, in `~/.codex` by default; disable it on the Devices page if you do not want it). A harness that is not installed says why; on the Devices page you can give the path to its command or disable it. The adapter keeps its state in `~/.codex-harness-adapter`, shared with a standalone install of the adapter. The service keeps running after you quit the app, so sessions are not interrupted.

An app you package yourself is only ad-hoc signed for this machine, so another Mac will refuse to open it. Computer Use permissions are tied to the signature too, so every repackage needs them granted again. To give it to someone else, or to use Computer Use for long, use the installer from the releases page.

## Shared modules

Computer Use, the built-in browser and Chrome control are standalone packages that other desktop apps can embed. They share the tool definitions and host interfaces in [`automation-contracts`](third_party/litch-automation/packages/automation-contracts). Paths, identities and approval UI come from the host; importing a package does not read your home directory or register anything.

| Package | What it does |
|---|---|
| [Computer Use](third_party/litch-automation/packages/computer-use) | Operates ordinary macOS and Windows apps; launches, supervises and talks to a native helper. Needs only Node 24, not Electron |
| [Built-in browser](third_party/litch-automation/packages/browser) | CDP-based browser tools with site permissions, manual sign-in handoff, and cookie and password import. Electron hosts plug in through the `/electron` subpath |
| [Chrome extension library](third_party/litch-automation/packages/chrome-extension) · [native bridge](third_party/litch-automation/packages/chrome-bridge) | Builds the host's own MV3 extension with tab leases and a restricted CDP executor; the bridge registers Native Messaging from Node and provides the AI tool executor |

The source lives in `third_party/litch-automation`, mirrored from the MIT-licensed [slovx2/litch-automation](https://github.com/slovx2/litch-automation) (npm packages not yet published). Consumers build, sign and ship the native helpers with their own apps. Each package README covers integration and limitations; syncing changes back upstream is described in [Contributing](CONTRIBUTING.md#通用模块的回写与同步).

## Docs

[Product manual](skills/litch-manual/SKILL.md) · [Adapter install and usage](ADAPTER.en.md) · [Development conventions](AGENTS.md) (Chinese) · [Contributing](CONTRIBUTING.md)

---

The adapter is based on [fuergaosi233/claude-codex](https://github.com/fuergaosi233/claude-codex). [MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
