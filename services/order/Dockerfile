# Build context is the repo root (see skaffold.yaml) so the shared package can be copied in.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY shared/package.json shared/
COPY services/order/package.json services/order/
RUN npm install --omit=dev --workspace services/order
COPY shared shared
COPY services/order/src services/order/src
WORKDIR /app/services/order
# --watch restarts the process when skaffold syncs changed files in
CMD ["node", "--watch", "src/index.js"]
