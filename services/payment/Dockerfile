# Build context is the repo root (see skaffold.yaml) so the shared package can be copied in.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY shared/package.json shared/
COPY services/payment/package.json services/payment/
RUN npm install --omit=dev --workspace services/payment
COPY shared shared
COPY services/payment/src services/payment/src
WORKDIR /app/services/payment
# --watch restarts the process when skaffold syncs changed files in
CMD ["node", "--watch", "src/index.js"]
