# Host image for apps/crm: Node 24 running the workflow server directly, plus the Docker CLI for sibling containers.
# Build from the repository root: docker build -f apps/crm/Dockerfile -t pi-workflows-crm:1 .
FROM docker:27-cli AS docker-cli

FROM node:24-bookworm-slim
WORKDIR /app

COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker

RUN npm install --global pnpm@11.21.0

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts

COPY tsconfig.json ./
COPY src ./src
COPY ui ./ui
COPY apps/crm ./apps/crm

EXPOSE 8792
CMD ["node", "src/cli.ts", "serve", "apps/crm/app.ts"]
