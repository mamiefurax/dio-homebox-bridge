FROM node:26-alpine

ENV NODE_ENV=production
WORKDIR /app

COPY --chown=node:node server.mjs ./server.mjs
USER node

EXPOSE 2408/tcp 8080/tcp
CMD ["node", "server.mjs"]
