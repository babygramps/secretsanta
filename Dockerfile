FROM node:24-alpine AS test
WORKDIR /app
COPY index.html woops.html host-left.png host-right.png server.mjs server.test.mjs ./
RUN node --test

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3000 DATA_FILE=/tmp/secretsanta-woops.json
COPY --from=test /app/index.html /app/woops.html /app/host-left.png /app/host-right.png /app/server.mjs ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "server.mjs"]
