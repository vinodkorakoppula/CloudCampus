FROM node:20.18.1-alpine3.20 AS deps
WORKDIR /app
COPY packages/common/package.json packages/common/package-lock.json ./packages/common/
COPY services/assessment-service/package.json services/assessment-service/package-lock.json ./services/assessment-service/
RUN npm --prefix packages/common ci --omit=dev --no-audit --no-fund \
 && npm --prefix services/assessment-service ci --omit=dev --no-audit --no-fund

FROM node:20.18.1-alpine3.20
WORKDIR /app/services/assessment-service
ENV NODE_ENV=production
COPY --from=deps --chown=node:node /app/packages/common /app/packages/common
COPY --from=deps --chown=node:node /app/services/assessment-service/node_modules ./node_modules
COPY --chown=node:node packages/common/src /app/packages/common/src
COPY --chown=node:node services/assessment-service/package.json ./
COPY --chown=node:node services/assessment-service/src ./src
USER node
EXPOSE 3005
CMD ["node", "src/index.js"]
