# Build context is the repo root (see skaffold.yaml) so the shared package can be copied in.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY shared/package.json shared/
COPY services/sms/package.json services/sms/
RUN npm install --omit=dev --workspace services/sms
COPY shared shared
COPY services/sms/src services/sms/src
WORKDIR /app/services/sms
# --watch restarts the process when skaffold syncs changed files in
CMD ["node", "--watch", "src/index.js"]
