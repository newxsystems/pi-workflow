# Host image for apps/personal: Node 24 running the workflow server directly, plus the Docker CLI for sibling containers.
# Build from the repository root: docker build -f apps/personal/Dockerfile -t pi-workflows-personal:1 .
FROM docker:27-cli AS docker-cli

FROM node:24-bookworm-slim
WORKDIR /app

COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssh-client \
  && rm -rf /var/lib/apt/lists/* \
  && npm install --global pnpm@11.21.0

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts

COPY tsconfig.json ./
COPY src ./src
COPY ui ./ui
COPY apps/personal ./apps/personal

EXPOSE 8793
CMD ["node", "src/cli.ts", "serve", "apps/personal/app.ts"]
