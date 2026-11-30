# Chainguard's Wolfi Node runtime is non-root and contains no shell, package
# manager, or npm tree in production. The digest is the scanner-verified build.
FROM cgr.dev/chainguard/node:latest@sha256:7433beeb774f19e8b435f7028d2ceac9866b66b1b19ca90c433f39c44a7f531f
WORKDIR /app
COPY --chown=65532:65532 package.json server.js ./
COPY --chown=65532:65532 src ./src
COPY --chown=65532:65532 public ./public
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
CMD ["server.js"]
