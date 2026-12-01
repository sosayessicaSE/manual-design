# Manual Design cloud server: web app + paste-a-URL capture API with headless Chromium.
#   docker build -t manual-design .
#   docker run -p 8080:8080 -v md-data:/data manual-design
# Keep the Playwright image version in step with playwright-core in package.json.
FROM mcr.microsoft.com/playwright:v1.63.0-noble

WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080 \
    MD_MODE=cloud \
    MD_SNAPSHOT_DIR=/data/snapshots \
    MD_CHROMIUM_PATH=/ms-playwright/chromium

COPY package.json package-lock.json ./
COPY scripts/copy-wasm.mjs scripts/copy-wasm.mjs
RUN npm ci --include=dev && ln -sf "$(ls -d /ms-playwright/chromium-*/chrome-linux*/chrome | head -1)" /ms-playwright/chromium

COPY . .
RUN npm run build && npm prune --omit=dev && mkdir -p /data && chown -R pwuser /data

# run as the unprivileged user so Chromium's sandbox works without --no-sandbox
USER pwuser
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://localhost:8080/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["npx", "tsx", "src/server/main.ts"]
