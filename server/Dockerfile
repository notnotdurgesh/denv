FROM oven/bun:latest

WORKDIR /app

COPY bun.lock ./
COPY server/ ./
RUN bun install

EXPOSE 4000

CMD ["bun", "run", "start.ts"]
