FROM node:20.18.1-alpine3.20 AS deps
WORKDIR /app
COPY packages/common/package.json packages/common/package-lock.json ./packages/common/
COPY services/api-gateway/package.json services/api-gateway/package-lock.json ./services/api-gateway/
RUN npm --prefix packages/common ci --omit=dev --no-audit --no-fund \
 && npm --prefix services/api-gateway ci --omit=dev --no-audit --no-fund

FROM node:20.18.1-alpine3.20
WORKDIR /app/services/api-gateway
ENV NODE_ENV=production
COPY --from=deps --chown=node:node /app/packages/common /app/packages/common
COPY --from=deps --chown=node:node /app/services/api-gateway/node_modules ./node_modules
COPY --chown=node:node packages/common/src /app/packages/common/src
COPY --chown=node:node services/api-gateway/package.json ./
COPY --chown=node:node services/api-gateway/src ./src
USER node
EXPOSE 3000
CMD ["node", "src/index.js"]
