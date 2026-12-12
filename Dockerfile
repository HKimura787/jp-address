FROM node:22-bookworm AS build
WORKDIR /srv
RUN npm install -g pnpm@9.15.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
RUN printf 'export const fixtureReadings: never[] = [];\n' > packages/core/src/fixture-readings.ts
RUN pnpm install --frozen-lockfile
ENV VITE_MANAGED=true
RUN pnpm build
FROM node:22-bookworm-slim
WORKDIR /srv
COPY --from=build /srv ./
COPY NOTICE.md LICENSE ./
ENV NODE_ENV=production
COPY deploy/*.mjs ./deploy/
USER node
CMD ["node","deploy/main.mjs"]
