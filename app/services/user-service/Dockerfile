FROM node:20.18.1-alpine3.20 AS deps
WORKDIR /app
COPY packages/common/package.json packages/common/package-lock.json ./packages/common/
COPY services/user-service/package.json services/user-service/package-lock.json ./services/user-service/
RUN npm --prefix packages/common ci --omit=dev --no-audit --no-fund \
 && npm --prefix services/user-service ci --omit=dev --no-audit --no-fund

FROM node:20.18.1-alpine3.20
WORKDIR /app/services/user-service
ENV NODE_ENV=production
COPY --from=deps --chown=node:node /app/packages/common /app/packages/common
COPY --from=deps --chown=node:node /app/services/user-service/node_modules ./node_modules
COPY --chown=node:node packages/common/src /app/packages/common/src
COPY --chown=node:node services/user-service/package.json ./
COPY --chown=node:node services/user-service/src ./src
USER node
EXPOSE 3001
CMD ["node", "src/index.js"]
