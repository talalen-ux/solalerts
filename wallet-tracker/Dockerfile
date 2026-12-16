# Built from the repository root (see /railway.json), so paths include wallet-tracker/.
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY wallet-tracker/package.json wallet-tracker/package-lock.json ./
RUN npm ci --omit=dev
COPY wallet-tracker/ ./
CMD ["node", "src/index.js"]
