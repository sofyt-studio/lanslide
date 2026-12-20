FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY shared ./shared
COPY server ./server
COPY client ./client
ENV NODE_ENV=production PORT=7777 HOST=0.0.0.0
EXPOSE 7777
USER node
CMD ["node", "server/index.js"]
