FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY config ./config
COPY data ./data
COPY src ./src
USER node
CMD ["node", "src/gateway/main.ts"]
