# syntax=docker/dockerfile:1

# Three stages so the final image carries only production dependencies and compiled output: no
# TypeScript, no test tooling, no source, no build cache.

FROM node:22-alpine AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev \
 # npm's hidden lockfile records dependency ranges as declared (before our overrides), which makes
 # scanners report versions that are not installed. Nothing reads it at runtime.
 && rm -f node_modules/.package-lock.json

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:22-alpine AS runtime
# tini runs as PID 1 so SIGTERM from `docker stop` reaches Node and zombie processes get reaped.
# apk upgrade picks up security fixes released since the base image was built. npm is removed: the
# container only ever runs `node`, and npm's own bundled packages are the source of most scanner noise.
RUN apk upgrade --no-cache && apk add --no-cache tini \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /opt/yarn-*
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
USER node
EXPOSE 3000
# The API's unauthenticated root route answers without touching Supabase or OpenAI.
HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/ || exit 1
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/index.js"]
