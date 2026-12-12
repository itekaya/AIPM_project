# LemanThink production container (Node 20 Debian slim for better-sqlite3 & mupdf compatibility).
FROM node:20-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0

# Install production dependencies first for clean layer caching.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Copy only runtime source files (never local .env, data/, or .git/).
COPY config.js keyPool.js server.js tutor.js ./
COPY lib ./lib
COPY prompts ./prompts
COPY public ./public
COPY routes ./routes
COPY scripts ./scripts

RUN mkdir -p /app/data

VOLUME ["/app/data"]
EXPOSE 3000

CMD ["node", "server.js"]
