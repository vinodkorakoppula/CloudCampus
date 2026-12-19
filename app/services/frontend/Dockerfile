FROM node:20.18.1-alpine3.20 AS builder
WORKDIR /app
COPY services/frontend/package.json services/frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY services/frontend/ ./
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.27.3-alpine
ENV API_GATEWAY_HOST=api-gateway \
    API_GATEWAY_PORT=3000
COPY --from=builder /app/dist /usr/share/nginx/html
COPY services/frontend/nginx/default.conf.template /etc/nginx/templates/default.conf.template
USER 101
EXPOSE 8080
