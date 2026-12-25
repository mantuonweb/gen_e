# Semantic Search Platform

NestJS microservice starter for document ingestion, vector search, metadata grounding, reranking, Redis query caching, OAuth, and OpenTelemetry-backed observability. All local infrastructure is run with Docker Compose.

## Services

| Component | Local URL | Purpose |
|---|---:|---|
| Angular UI | `http://localhost:4200` | Search, ingest, and view relevance metrics |
| API gateway | `http://localhost:3000` | NestJS edge API, auth enforcement, and rate limiting |
| Auth service | internal `auth:3005` | NestJS JWT validation against Keycloak JWKS |
| Ingest | `http://localhost:3001` | Embed and persist documents |
| Search | `http://localhost:3002` | Vector retrieval, Redis cache, orchestration |
| Grounding | `http://localhost:3003` | Exact metadata filtering |
| Reranking | `http://localhost:3004` | Lightweight lexical + vector-score reranking placeholder |
| Consul | `http://localhost:8500` | Service registry and discovery UI |
| Keycloak | `http://localhost:8080` | Local OAuth 2.0 / OIDC identity provider |
| Grafana | `http://localhost:3005` | Dashboards for Prometheus, Loki, and Tempo |
| Prometheus | `http://localhost:9090` | Metrics |
| Loki | `http://localhost:3100` | Logs endpoint |
| Tempo | `http://localhost:3200` | Traces |

## Start locally

Requires Docker Desktop / Docker Engine with the Compose plugin.

Copy `.env.example` to `.env` and set your OpenAI key there (do not commit `.env`):

```sh
cp .env.example .env
# edit .env and set OPENAI_API_KEY

docker compose up --build -d
```

Open the Angular UI at `http://localhost:4200`. Check startup with `docker compose ps` and `docker compose logs -f api-gateway`. The initial local-only Grafana and Keycloak credentials are `admin` / `admin`; change them before exposing the stack beyond localhost.

See [Local observability: Tempo, Loki, and Prometheus](docs/observability.md) for Grafana Explore queries, telemetry flow, health checks, and configuration references.

## Try it

```sh
curl -sS -X POST http://localhost:3000/documents \
  -H 'content-type: application/json' \
  -H 'authorization: Bearer <access-token>' \
  -d '{"content":"NestJS supports modular Node.js services.","metadata":{"category":"engineering","source":"demo"}}'

# Replace a document and re-embed all of its chunks
curl -sS -X PUT http://localhost:3000/documents/<document-uuid> \\
  -H 'content-type: application/json' \\
  -H 'authorization: Bearer <access-token>' \\
  -d '{"content":"Updated document text.","metadata":{"category":"engineering","source":"demo"}}'

curl -sS --get http://localhost:3000/search \
  --data-urlencode 'q=modular Node.js services' \
  --data-urlencode 'metadata={"category":"engineering"}'
```

Search results are cached for five minutes by normalized query, metadata filter, and relevance labels when supplied. New ingests do not currently invalidate existing query-cache entries; expiration handles freshness. The embedding adapter uses OpenAI `text-embedding-3-small` (1536 dimensions) via the official OpenAI Node SDK. Reranking uses Reciprocal Rank Fusion (RRF, `k=60`) over vector and lexical rankings; each result includes both ranks and their RRF contributions. It is a transparent lexical baseline, not a learned cross-encoder.

For per-query evaluation, provide comma-separated relevant document IDs. `P@k` uses `hits/k`; `R@k` uses `hits/number-of-relevant-IDs`; `MRR` is the reciprocal rank of the first relevant result (0 if none is found). Metrics are returned as `evaluation` and are `null` when no relevance labels are supplied.

```sh
curl -sS --get http://localhost:3000/search \\
  -H 'authorization: Bearer <access-token>' \\
  --data-urlencode 'q=modular Node.js services' \\
  --data-urlencode 'relevantIds=<known-relevant-document-uuid>'

docker compose logs -f reranking  # structured search.rrf entries include per-result RRF rank contributions and metrics
```

## Development

The Angular UI has its own package in `apps/web` and runs through the `web` Compose service. Its `/api` dev proxy forwards requests to the gateway.

```sh
npm install
npm --prefix apps/web install
npm --prefix apps/web run build
npm run start:dev:gateway
npm run start:dev:ingest
npm run start:dev:search
npm run start:dev:grounding
npm run start:dev:reranking
npm run start:dev:auth
```

When running services directly on the host, set `DATABASE_URL`, `REDIS_URL`, `OPENAI_API_KEY`, and downstream URLs to host-accessible addresses.

## Architecture notes / next production steps

- `api-gateway` is the only API intended for clients. The internal service ports are published only for local development; remove those port mappings for deployed environments.
- All backend services, including the API gateway, are NestJS apps; the browser UI is Angular. Consul registers the gateway and backend services, and gateway/search resolve downstream addresses through Consul with environment URL fallbacks.
- Opossum is used for downstream circuit breaking, not request rate limiting. The NestJS gateway applies a Redis-backed per-client limit (default 60 requests per 60 seconds, configurable with `RATE_LIMIT_POINTS` and `RATE_LIMIT_DURATION_SECONDS`); requests over quota return HTTP 429 with `Retry-After`. Health checks are exempt.
- Keycloak issues OAuth/OIDC tokens; the separate NestJS `auth` microservice validates bearer tokens against Keycloak JWKS, and the gateway guard enforces validation on API routes. The Angular client uses Keycloak Authorization Code + PKCE. Health is public; the auth validation endpoint is internal-only in Compose.
- Backend NestJS services export OpenTelemetry traces, structured logs, and metrics to the Collector. Search evaluation metrics (P@5, R@5, MRR, and RRF score distributions) are available in Prometheus as well as trace attributes and Loki logs. See [docs/observability.md](docs/observability.md).
- Add request validation, role/tenant authorization, secrets management, database migrations, and integration tests before production. Tune Opossum thresholds and Consul health checks for the deployment environment.
- The current metadata filter uses exact equality. Define tenant isolation and allowed metadata fields before accepting untrusted filters.
- The vector index uses HNSW and assumes all embeddings are 1536 dimensions. If you change embedding models, migrate/rebuild the index and version the cache key.
