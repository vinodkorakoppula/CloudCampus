FROM node:24-alpine AS deps
WORKDIR /app
COPY packages/common/package.json packages/common/package-lock.json ./packages/common/
COPY services/progress-service/package.json services/progress-service/package-lock.json ./services/progress-service/
RUN npm --prefix packages/common ci --omit=dev --no-audit --no-fund \
 && npm --prefix services/progress-service ci --omit=dev --no-audit --no-fund

FROM node:24-alpine
WORKDIR /app/services/progress-service
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
ENV NODE_ENV=production
COPY --from=deps --chown=node:node /app/packages/common /app/packages/common
COPY --from=deps --chown=node:node /app/services/progress-service/node_modules ./node_modules
COPY --chown=node:node packages/common/src /app/packages/common/src
COPY --chown=node:node services/progress-service/package.json ./
COPY --chown=node:node services/progress-service/src ./src
USER node
EXPOSE 3004
CMD ["node", "src/index.js"]
