# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in Factorio Control Center, please report it responsibly:

- **Do not open a public issue.** Public disclosure exposes active installations.
- **Use GitHub Security Advisories:** Click **Report a vulnerability** under the **Security** tab of the repository.
- Alternatively, reach out directly through the contact details on the maintainer's GitHub profile.

Please include reproduction steps or a minimal proof of concept in your report. I will review the report and work on a fix as soon as possible.

---

## Protecting Sensitive Data

**NEVER** share the following:

- **Environment file (`.env`):** contains session secrets and admin credentials.
- **Application databases (`data/db/fcc_database.sqlite`, `data/db/fcc_metrics.sqlite`):** contain user accounts, password hashes, instance configurations, and telemetry history.
- **Factorio service tokens:** tokens from `factorio.com` grant access to download game releases and mods on behalf of your account.
- **TLS private keys:** keep `.key` and `.pem` files confidential.
- **Server backups and exported files:** backups may contain embedded tokens, passwords, and configurations.

---

## Basic Recommendations

- Only expose the web panel port to trusted networks or behind a reverse proxy with TLS encryption.
- Expose only the specific UDP ports needed for running Factorio servers.
- Keep the built-in login rate limiting enabled (`AUTH_MAX_FAILED_ATTEMPTS`).
- When exposing the panel directly on an untrusted shared LAN without a reverse proxy, set `TRUST_PROXY=false` in `.env` so LAN peers cannot spoof `X-Forwarded-For` / `X-Real-IP`.
- Keep Node.js and Factorio Control Center updated to the latest release.

---

## Docker Container User & Volume Permissions

By default, the official Docker image runs as `root` (`UID 0`) inside the container so existing host bind-mounts (`./data`, `./logs`, and custom Factorio server paths) work out of the box without breaking upgrades.

If you want to run the container as an unprivileged user (for example, the built-in `node` user with `UID 1000` / `GID 1000`):

1. Grant ownership of the persistent directories on the host before starting the container:
   ```bash
   sudo chown -R 1000:1000 ./data ./logs
   ```
2. Specify the user in your `docker-compose.yml`:
   ```yaml
   services:
     factorio-control-center:
       user: "1000:1000"
   ```
3. Ensure any external Factorio server directories mounted into the container are also readable and writable by that UID/GID.
