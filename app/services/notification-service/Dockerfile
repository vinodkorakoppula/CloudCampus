FROM node:24-alpine AS deps
WORKDIR /app
COPY packages/common/package.json packages/common/package-lock.json ./packages/common/
COPY services/notification-service/package.json services/notification-service/package-lock.json ./services/notification-service/
RUN npm --prefix packages/common ci --omit=dev --no-audit --no-fund \
 && npm --prefix services/notification-service ci --omit=dev --no-audit --no-fund

FROM node:24-alpine
WORKDIR /app/services/notification-service
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
ENV NODE_ENV=production
COPY --from=deps --chown=node:node /app/packages/common /app/packages/common
COPY --from=deps --chown=node:node /app/services/notification-service/node_modules ./node_modules
COPY --chown=node:node packages/common/src /app/packages/common/src
COPY --chown=node:node services/notification-service/package.json ./
COPY --chown=node:node services/notification-service/src ./src
USER node
EXPOSE 3006
CMD ["node", "src/index.js"]
