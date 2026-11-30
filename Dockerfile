# Distroless keeps the runtime contract (Node 22) while removing the shell,
# package manager, and npm tree that are not needed by this dependency-free app.
FROM gcr.io/distroless/nodejs24-debian13:nonroot@sha256:675c532423b908f9e56f9d60a4e62309b63cd2a3175acb90a46b96f7ee68e121
WORKDIR /app
COPY --chown=65532:65532 package.json server.js ./
COPY --chown=65532:65532 src ./src
COPY --chown=65532:65532 public ./public
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
CMD ["server.js"]
