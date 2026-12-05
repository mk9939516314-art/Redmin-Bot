FROM node:22-slim
WORKDIR /app
COPY package.json .npmrc ./
RUN npm install --omit=dev
COPY . .
ENV PORT=3000
EXPOSE 3000
CMD ["node", "src/index.js"]
