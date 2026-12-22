# Vaultine multi-stage build: web (Node) + backend (Rust) -> slim runtime.
# Build:  docker build -t vaultine .
# Run:    docker compose up -d   (see docker-compose.yml)

# ---- frontend ----
FROM node:22-alpine AS web
WORKDIR /web
COPY web-next/package.json web-next/package-lock.json ./
RUN npm ci
COPY web-next/ ./
RUN npm run build

# ---- backend ----
FROM rust:1-slim-bookworm AS build
# ring (rustls) needs a C compiler; the slim image ships without one.
RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential pkg-config \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
# Cache dependencies first: build a stub crate against the real manifests.
COPY Cargo.toml Cargo.lock ./
RUN mkdir -p src && echo 'fn main() {}' > src/main.rs \
    && cargo build --release \
    && rm -rf src
COPY src/ ./src/
# Touch main.rs so cargo rebuilds the real binary (deps stay cached).
RUN touch src/main.rs && cargo build --release

# ---- runtime ----
FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --home /app --shell /usr/sbin/nologin vaultine \
    && mkdir -p /app/web-next/dist /data \
    && chown -R vaultine:vaultine /app /data
COPY --from=build /src/target/release/object-store /app/object-store
COPY --from=web /web/dist/ /app/web-next/dist/
USER vaultine
WORKDIR /app
ENV HOST=0.0.0.0 \
    PORT=9000 \
    DATA_DIR=/data \
    DIST_DIR=/app/web-next/dist
# DATABASE_URL / REDIS_URL / MASTER_KEY come from compose or the operator.
VOLUME ["/data"]
EXPOSE 9000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD curl -fsS http://127.0.0.1:9000/health || exit 1
ENTRYPOINT ["/app/object-store"]
