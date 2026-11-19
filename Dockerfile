# GymPin API. Built by CI (.github/workflows/deploy.yml), pushed to GHCR, pulled by the server.
FROM node:22-bookworm-slim AS base
WORKDIR /app
RUN npm install -g pnpm@11.5.2
# Prisma's config reads DATABASE_URL even to generate the client; a placeholder (build only).
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build

# Production dependencies only (the Prisma CLI is one: it runs `migrate deploy` on each release).
# This layer only changes with the lockfile, so servers rarely download it again.
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod
COPY prisma ./prisma
COPY prisma.config.ts ./
RUN pnpm exec prisma generate

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM node:22-bookworm-slim
ENV NODE_ENV=production PORT=4000
WORKDIR /app
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json prisma.config.ts ./
COPY --chown=node:node prisma ./prisma
COPY --from=build --chown=node:node /app/dist ./dist
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=4 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/main"]
