# GymPin API. Built by CI (.github/workflows/deploy.yml), pushed to GHCR, pulled by the server.
FROM node:22-bookworm-slim AS base
WORKDIR /app
# Prisma's engines need OpenSSL to pick the right build.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@11.5.2
# Prisma's config reads DATABASE_URL even to generate the client; a placeholder (build only).
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build

# Production dependencies only (the Prisma CLI is one: it runs `migrate deploy` when the API starts).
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
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
# Supabase signs its database certificates with its own root CA; trusting it lets node-postgres
# verify the connection (sslmode=require is verify-full in node-postgres). See certs/README.md.
ENV NODE_ENV=production PORT=4000 NODE_EXTRA_CA_CERTS=/app/certs/prod-ca-2021.crt
WORKDIR /app
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json prisma.config.ts ./
COPY --chown=node:node prisma ./prisma
COPY --chown=node:node certs ./certs
COPY --from=build --chown=node:node /app/dist ./dist
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=4 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# Applies pending migrations, then starts the API: a host that only starts the image (Render) never
# runs new code against an old schema. Nothing pending = a quick check. A failed migration = the
# container exits, so the new release never goes live and the previous one keeps serving.
CMD ["sh", "-c", "./node_modules/.bin/prisma migrate deploy && exec node dist/main"]
