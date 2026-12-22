FROM node:24-alpine AS builder
WORKDIR /app
COPY services/frontend/package.json services/frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY services/frontend/ ./
RUN npm run build

FROM nginxinc/nginx-unprivileged:alpine
USER 0
RUN apk upgrade --no-cache
ENV API_GATEWAY_HOST=api-gateway \
    API_GATEWAY_PORT=3000
COPY --from=builder /app/dist /usr/share/nginx/html
COPY services/frontend/nginx/default.conf.template /etc/nginx/templates/default.conf.template
USER 101
EXPOSE 8080
