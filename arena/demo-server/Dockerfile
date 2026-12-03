FROM node:22-alpine
WORKDIR /app
ENV PORT=8091 ARENA_CONTAINER_NETWORK=1 H5_DIR=/app/h5 AGENT_DATA_DIR=/app/data
COPY server.js /app/server.js
COPY data /app/data
COPY h5 /app/h5
EXPOSE 8091
CMD ["node", "/app/server.js"]
