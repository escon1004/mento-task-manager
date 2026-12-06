# Mento production image (one image, three processes: backend 4000, agent 4100, mcp 4200; see deploy/docker-compose.yml).
# Built in GitHub Actions (deploy.yml) and shipped to the server with docker save/load, so the server never builds.
FROM node:22-bookworm-slim
LABEL app=mento
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app

COPY mento-frontend/package.json mento-frontend/package-lock.json mento-frontend/
RUN cd mento-frontend && npm ci --no-audit --no-fund
COPY mento-backend/package.json mento-backend/package-lock.json mento-backend/
COPY mento-backend/prisma mento-backend/prisma
# full install: the backend start script (scripts/demo.mjs) runs `prisma migrate deploy` and the tsx seed on first start
RUN cd mento-backend && npm ci --no-audit --no-fund
COPY mento-agent/package.json mento-agent/package-lock.json mento-agent/
RUN cd mento-agent && npm ci --omit=dev --no-audit --no-fund
COPY mento-mcp/package.json mento-mcp/package-lock.json mento-mcp/
RUN cd mento-mcp && npm ci --omit=dev --no-audit --no-fund

COPY . .
RUN cd mento-frontend && npm run build && rm -rf node_modules
RUN cd mento-backend && npx prisma generate && npx nest build

ENV NODE_ENV=production TZ=Asia/Seoul
