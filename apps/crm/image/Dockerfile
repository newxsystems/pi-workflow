# Research image for the CRM workflow: a shell, curl, Python 3 and Playwright CLI with Chromium, on a virtual X server.
# The framework mounts its own pi-env program and keeps this image alive with /bin/sh; no agent entrypoint.
FROM node:24-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends bash ca-certificates curl python3 ripgrep xvfb \
  && rm -rf /var/lib/apt/lists/*

RUN npm_config_cache=/tmp/npm-cache npm install --global @playwright/cli@0.1.25 \
  && PLAYWRIGHT_BROWSERS_PATH=/ms-playwright playwright-cli install-browser chrome-for-testing --with-deps \
  && rm -rf /tmp/npm-cache /root/.cache \
  && mv /usr/local/bin/playwright-cli /usr/local/bin/playwright-cli-real

COPY playwright-cli /usr/local/bin/playwright-cli
COPY playwright-cli.config.json /opt/crm/playwright-cli.config.json
COPY playwright-cli.mobile.config.json /opt/crm/playwright-cli.mobile.config.json
RUN chmod 0755 /usr/local/bin/playwright-cli

ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /workspace
