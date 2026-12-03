# Chainguard's Wolfi Node runtime is non-root and contains no shell, package
# manager, or npm tree in production. The digest is the scanner-verified build.
FROM cgr.dev/chainguard/node:latest@sha256:d33f3c8d96a230358551e4fe707ea41aad4869cee6d139315e888daa455cda05
WORKDIR /app
COPY --chown=65532:65532 package.json server.js ./
COPY --chown=65532:65532 src ./src
COPY --chown=65532:65532 public ./public
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
CMD ["server.js"]
