FROM node:24.21.0-bookworm-slim

WORKDIR /workspace/system-definition
COPY --from=system-definition package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY --from=system-definition . .
RUN npm run build && npm --prefix consumers/postgres-migrations run build

WORKDIR /workspace/ssot2026
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY src ./src
RUN npm run migration:load
# migrations/ es local de cada uno (.gitignore): el servicio de migraciones la monta como volumen
RUN mkdir -p migrations
COPY test ./test
COPY examples ./examples

CMD ["node", "dist/backend/server.js"]
