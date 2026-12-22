FROM node:24-alpine AS deps
WORKDIR /app
COPY packages/common/package.json packages/common/package-lock.json ./packages/common/
COPY services/api-gateway/package.json services/api-gateway/package-lock.json ./services/api-gateway/
RUN npm --prefix packages/common ci --omit=dev --no-audit --no-fund \
 && npm --prefix services/api-gateway ci --omit=dev --no-audit --no-fund

FROM node:24-alpine
WORKDIR /app/services/api-gateway
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
ENV NODE_ENV=production
COPY --from=deps --chown=node:node /app/packages/common /app/packages/common
COPY --from=deps --chown=node:node /app/services/api-gateway/node_modules ./node_modules
COPY --chown=node:node packages/common/src /app/packages/common/src
COPY --chown=node:node services/api-gateway/package.json ./
COPY --chown=node:node services/api-gateway/src ./src
USER node
EXPOSE 3000
CMD ["node", "src/index.js"]
