# Debian Bookworm (Node 22)
FROM node:22-bookworm

RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core fontconfig && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

EXPOSE 4000

# node itself, not npm: the stop signal (SIGTERM) must reach the server so it can finish running work first.
CMD ["node", "server.js"]
