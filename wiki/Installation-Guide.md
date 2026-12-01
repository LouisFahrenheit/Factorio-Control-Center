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
  - When creating a server in the panel, you can either select an existing Factorio server directory on disk or have FCC automatically download and unpack a fresh server installation.
- **Factorio Account:**
  - An account is optional and not required to run FCC or manage local servers.
  - A [factorio.com](https://factorio.com/profile) account with an active game license is required only if you want FCC to automatically download Factorio server builds and updates, or install and update mods from the official Mod Portal.

## Installation Options

### 1. Standalone Setup (Windows and Linux)
- **Requirements:**
  - Windows 10+ or Linux with `systemd`
  - [Node.js 24](https://nodejs.org/)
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
