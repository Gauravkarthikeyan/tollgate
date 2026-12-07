# syntax=docker/dockerfile:1
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8788 \
    TOLLGATE_DB=/data/tollgate.db
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/web/dist ./web/dist
# The app runs as the unprivileged "node" user, so it must own its data directory.
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 8788
USER node
CMD ["node", "--disable-warning=ExperimentalWarning", "server/dist/main.js"]
