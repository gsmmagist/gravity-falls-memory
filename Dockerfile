FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
RUN mkdir -p /app/state && chown node:node /app/state

USER node
EXPOSE 3000
CMD ["node", "src/server.js"]
