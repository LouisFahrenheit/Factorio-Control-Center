<p align="center">
  <img src="docs/images/logo.svg" alt="Factorio Control Center">
</p>

<p align="center">
  <a href="https://github.com/LouisFahrenheit/Factorio-Control-Center/releases"><img src="https://img.shields.io/github/v/release/LouisFahrenheit/Factorio-Control-Center?color=ff8c00&label=Release" alt="Latest Release"></a> &nbsp;
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-24-339933?logo=node.js&logoColor=white" alt="Node.js 24"></a> &nbsp;
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="MIT License"></a> &nbsp;
  <a href="https://github.com/LouisFahrenheit/Factorio-Control-Center/wiki"><img src="https://img.shields.io/badge/Documentation-Wiki-blueviolet" alt="Documentation Wiki"></a>
</p>

Web panel for managing Factorio servers. Install on your PC or VPS - add servers and manage everything from one place.

> [!IMPORTANT]
> **Disclaimer:** Factorio Control Center is an unofficial open-source project and is not affiliated with, endorsed by, or connected to Wube Software. Factorio is a registered trademark of Wube Software Ltd.

<p align="center">
  <img src="docs/images/01_server_list.png" width="49%">
  <img src="docs/images/02_server_control.png" width="49%">
  <img src="docs/images/03_mods.png" width="49%">
  <img src="docs/images/04_map_generator.png" width="49%">
</p>

<p align="center">
  <a href="README.ru.md"><img src="docs/images/badge_ru.svg" alt="Русский"></a> &nbsp;
  <a href="https://github.com/LouisFahrenheit/Factorio-Control-Center/wiki/Translating-App"><img src="docs/images/badge_translate.svg" alt="Translations"></a>
</p>

<h2 id="features"><img src="docs/images/features_banner.svg" alt="FCC Features"></h2>

- Manage multiple Factorio servers in one panel with automatic setup
- Start, stop, restart, view live logs, and use the built-in RCON console
- Update Factorio via the official API and lock servers or mods against accidental updates
- Upload, download, rename, copy, and delete saves
- Built-in map generator with live preview, settings, and presets
- Browse and install mods from the mod portal, upload from disk, or import a mod list from a save
- Automatic dependency and version compatibility checks, with quick warnings and one-click disable
- Edit mod settings and server settings directly in the UI
- RCON command catalog and editor
- Pack and share mod setups as `.fcc` modpacks (with symlink support)
- View online players, read chat, send announcements, and manage bans, admins, and whitelists across servers
- Schedule weekly server and mod updates and send alerts to Telegram, Discord, or custom webhooks
- Role-based access with per-server and per-tab permissions, plus TOTP two-factor authentication
- Public status page where players can check server status and download required mods
- Desktop and simplified mobile layouts, English and Russian UI, and multiple dark themes

---

<h2 id="quick-start"><img src="docs/images/quickstart_banner.svg" alt="FCC Quick Start"></h2>

Detailed installation guides, system service setup, and Docker instructions are available in the [Documentation](https://github.com/LouisFahrenheit/Factorio-Control-Center/wiki/Installation-Guide).

### Windows
1. Download [factorio-control-center-win.zip](https://github.com/LouisFahrenheit/Factorio-Control-Center/releases/latest/download/factorio-control-center-win.zip).
2. Extract the archive and launch **`Start.bat`**.
3. Select **`1. Start panel`** and open `http://127.0.0.1:8080/` in your browser.

### Linux
```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/LouisFahrenheit/Factorio-Control-Center/main/install.sh)"
```

### Docker
```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/LouisFahrenheit/Factorio-Control-Center/main/install-docker.sh)"
```
