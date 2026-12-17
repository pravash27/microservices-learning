# Build context is the repo root (see skaffold.yaml) so the shared package can be copied in.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY shared/package.json shared/
COPY services/audit/package.json services/audit/
RUN npm install --omit=dev --workspace services/audit
COPY shared shared
COPY services/audit/src services/audit/src
WORKDIR /app/services/audit
# --watch restarts the process when skaffold syncs changed files in
CMD ["node", "--watch", "src/index.js"]
