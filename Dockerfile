# Stage 1: Build everything
FROM node:24 AS builder
WORKDIR /app

# Install dependencies for both root and client
COPY package*.json ./
COPY client/package*.json ./client/
RUN npm ci
RUN npm ci --prefix client

# Copy the rest of the codebase
COPY . .

# Build both client and server
ARG FCC_BUILD_ID=dev
ARG FCC_BUILD_NUMBER
RUN if [ "$FCC_BUILD_ID" != "dev" ]; then sed -i "s/export const APP_BUILD = 'dev';/export const APP_BUILD = '${FCC_BUILD_ID}';/" src/constants/fcc.constants.ts; fi
RUN if [ -n "$FCC_BUILD_NUMBER" ]; then sed -i "s/export const APP_BUILD_NUMBER = [0-9]*;/export const APP_BUILD_NUMBER = ${FCC_BUILD_NUMBER};/" src/constants/fcc.constants.ts; fi
RUN npm run build:all

# Prune dev dependencies to leave only production ones in node_modules
RUN npm prune --omit=dev

# Stage 2: Production Image
# Using Debian-based image because Factorio headless requires glibc.
FROM node:24-bookworm-slim

# Install xz-utils for Factorio .tar.xz archives, curl for diagnostics, and tini for PID 1 child reaping
RUN apt-get update \
  && apt-get install -y --no-install-recommends xz-utils curl tini \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy production node_modules from builder
COPY --from=builder /app/node_modules ./node_modules

# Copy built server and client from builder
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/client/dist ./client/dist

# Copy static assets, package.json, env example, CLI scripts, and localization
COPY package.json .env.example ./
COPY scripts/fcc-backup.mjs ./scripts/fcc-backup.mjs
COPY scripts/read-bind-port.mjs ./scripts/read-bind-port.mjs
COPY scripts/healthcheck.mjs ./scripts/healthcheck.mjs
COPY locale ./locale
COPY public ./public

# Prepare persistent directories with node (1000:1000) ownership so non-root `user: "1000:1000"` works seamlessly
RUN mkdir -p /app/data /app/logs && chown -R node:node /app

ENV NODE_ENV=production

# Default web panel port
EXPOSE 8080

# Expose default factorio UDP port range
EXPOSE 34197-34207/udp

# Volumes for persistent data
VOLUME ["/app/data", "/app/logs"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node /app/scripts/healthcheck.mjs

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main"]
