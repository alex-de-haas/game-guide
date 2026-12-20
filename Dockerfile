ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE}

LABEL org.opencontainers.image.source="https://github.com/alex-de-haas/game-guide"
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund

COPY auth.ts client.tsx index.html live.mjs provider.mjs manifest.json server.ts styles.css ./
COPY assets/ ./assets/
RUN npm run build

ENV NODE_ENV=production
EXPOSE 3000
USER node
CMD ["node", "--import", "tsx", "server.ts"]
