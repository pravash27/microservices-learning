# Build context is the repo root (see skaffold.yaml) so the shared package can be copied in.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY shared/package.json shared/
COPY services/inventory/package.json services/inventory/
RUN npm install --omit=dev --workspace services/inventory
COPY shared shared
COPY services/inventory/src services/inventory/src
WORKDIR /app/services/inventory
# --watch restarts the process when skaffold syncs changed files in
CMD ["node", "--watch", "src/index.js"]
