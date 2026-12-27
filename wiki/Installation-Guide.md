[English](Installation-Guide) | [Русский](Installation-Guide-RU)

<p align="center">
  <img src="https://raw.githubusercontent.com/LouisFahrenheit/Factorio-Control-Center/main/docs/images/requirements_banner.svg" alt="FCC Installation Overview">
</p>

## Hardware Requirements

Panel itself is lightweight (~150-300 MB RAM, minimal CPU, ~200 MB disk). Actual requirements depend on the number and scale of your Factorio servers:

- **CPU:** 2+ cores with strong single-thread performance (Factorio is mostly single-threaded, so per-core speed and L3 cache matter more than core count for keeping 60 UPS). For multiple concurrent servers, allocate at least 1 fast core per active server plus headroom for the OS and panel.
- **RAM:**
  - **2-4 GB:** fresh start or a small vanilla server.
  - **4-8 GB:** standard Space Age playthrough across multiple planets.
  - **16 GB+:** late-game megabases, heavy overhaul modpacks or multiple active servers at once.
  - *Note:* autosaves (especially non-blocking saves on Linux) can temporarily spike memory usage up to 2x while writing to disk, so keep headroom to avoid out-of-memory crashes.
- **Storage:** SSD (NVMe preferred) is recommended - late-game and multi-planet saves can grow to hundreds of megabytes, causing freezes during autosaves on slow disks. Plan for 10-20 GB+ free space, scaling up with the number of servers, backups, and modpacks.

## Factorio Requirements

- **Factorio Server:**
  - A pre-installed server is not required prior to installing FCC.
  - When creating a server in the panel, you can either select an existing Factorio server directory on disk or configure automatic download of a new server.
- **Factorio Account:**
  - An account is optional and not required to run FCC, manage local servers, download **Linux Headless** builds, or assemble **Windows Headless (Hybrid)** servers.
  - A [factorio.com](https://factorio.com/profile) account with an active game license (Username + Token) is required only for downloading **full Windows builds**, Factorio updates, or installing and updating mods from the official Mod Portal.

## Windows Hybrid Headless

Windows does not have an official lightweight headless package, so FCC defaults to **Headless (Hybrid)** mode: it takes only `factorio.exe` from a local Windows client and combines it with the official Linux headless server files.

## Installation Options

### 1. Standalone Setup (Windows and Linux)
- **Requirements:**
  - Windows 10/11 (portable Node.js is bundled in the Windows release archive) or Linux with `systemd` and [Node.js 24](https://nodejs.org/)
- **Service Integration:** Installs directly as a Windows Service or a Linux systemd unit.

### 2. Docker Setup
- **Requirements:**
  - Docker Engine
  - Docker Compose
- **Service Integration:** Automatic container restart managed via Docker restart policies.

## Next Steps

Select your preferred deployment method to continue:
- **[Standalone Setup Guide](Standalone-Setup)**
- **[Docker Setup Guide](Docker-Setup)**
- After completing installation, review **[General Configuration](General-Configuration)** for network and security options.
