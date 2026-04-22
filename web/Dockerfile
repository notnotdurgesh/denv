# Stage 1: Build
FROM oven/bun:latest as build-stage

WORKDIR /app

# Copy package files and shared lockfile
COPY bun.lock ./
COPY web/ ./

RUN bun install
RUN bun run build

# Stage 2: Serve
FROM nginx:stable-alpine

# Copy built files from build-stage
COPY --from=build-stage /app/dist /usr/share/nginx/html

# Copy custom nginx config for SPA routing
COPY web/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
