# Build context is the repo root (see skaffold.yaml) so the shared package can be copied in.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY shared/package.json shared/
COPY services/email/package.json services/email/
RUN npm install --omit=dev --workspace services/email
COPY shared shared
COPY services/email/src services/email/src
WORKDIR /app/services/email
# --watch restarts the process when skaffold syncs changed files in
CMD ["node", "--watch", "src/index.js"]
