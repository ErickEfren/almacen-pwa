FROM node:22-alpine
WORKDIR /app
COPY package.json servidor.js ./
COPY src ./src
COPY public ./public
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080
EXPOSE 8080
USER node
CMD ["node", "servidor.js"]
