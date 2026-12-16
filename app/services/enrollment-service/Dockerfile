FROM node:20.18.1-alpine3.20 AS deps
WORKDIR /app
COPY packages/common/package.json packages/common/package-lock.json ./packages/common/
COPY services/enrollment-service/package.json services/enrollment-service/package-lock.json ./services/enrollment-service/
RUN npm --prefix packages/common ci --omit=dev --no-audit --no-fund \
 && npm --prefix services/enrollment-service ci --omit=dev --no-audit --no-fund

FROM node:20.18.1-alpine3.20
WORKDIR /app/services/enrollment-service
ENV NODE_ENV=production
COPY --from=deps --chown=node:node /app/packages/common /app/packages/common
COPY --from=deps --chown=node:node /app/services/enrollment-service/node_modules ./node_modules
COPY --chown=node:node packages/common/src /app/packages/common/src
COPY --chown=node:node services/enrollment-service/package.json ./
COPY --chown=node:node services/enrollment-service/src ./src
USER node
EXPOSE 3003
CMD ["node", "src/index.js"]
