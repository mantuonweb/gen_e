# Local observability: Tempo, Loki, and Prometheus

The local observability stack runs with Docker Compose. Grafana is the UI for all
three backends; Tempo, Loki, and Prometheus also expose their own local HTTP
endpoints for health checks and API access.

## Start and open the stack

From the repository root:

```sh
docker compose up --build -d
docker compose ps
```

| Component | URL | Use |
|---|---|---|
| Grafana | <http://localhost:3005> | Explore traces, logs, and metrics |
| Prometheus | <http://localhost:9090> | Query metrics and inspect scrape targets |
| Loki | <http://localhost:3100> | Log API; use Grafana Explore for queries |
| Tempo | <http://localhost:3200> | Trace API; use Grafana Explore for queries |
| OpenTelemetry Collector (OTLP/HTTP) | `http://localhost:4318` | Receives application telemetry |
| OpenTelemetry Collector (OTLP/gRPC) | `localhost:4317` | Receives OTLP/gRPC telemetry |

The local Grafana credentials are `admin` / `admin`. They are development-only.
Grafana's Prometheus, Loki, and Tempo data sources are provisioned from
[datasources.yaml](../infra/grafana/provisioning/datasources/datasources.yaml).

## Telemetry flow

```text
NestJS services
   └─ OTLP/HTTP :4318
        └─ OpenTelemetry Collector
             ├─ traces  ── OTLP/gRPC ──> Tempo :4317
             ├─ logs    ── Loki push ──> Loki :3100
             └─ metrics ── Prometheus exporter :8889 <── Prometheus scrapes every 15s
```

Backend services initialize OpenTelemetry in
[instrumentation.ts](../libs/common/src/instrumentation.ts). Nest logs are
written to the console and exported over OTLP by
[logging.ts](../libs/common/src/logging.ts). The service names and OTLP endpoint
are set in [docker-compose.yml](../docker-compose.yml).

The Collector receivers, processors, exporters, and pipelines are configured in
[collector.yaml](../infra/otel/collector.yaml). Tempo storage and its local
48-hour trace retention are configured in [tempo.yaml](../infra/tempo/tempo.yaml).
Prometheus scrapes the Collector's Prometheus exporter every 15 seconds using
[prometheus.yml](../infra/prometheus/prometheus.yml); Compose keeps Prometheus
metrics for seven days.

## Search traces in Grafana

1. Open Grafana and select **Explore**.
2. Select **Tempo** as the data source and set the time range to **Last 15 minutes**.
3. Use the Search query builder or enter TraceQL, for example:

   ```traceql
   { resource.service.name = "search" }
   ```

Search requests create spans for cache lookup, embedding, vector retrieval,
grounding, reranking, and cache storage. Expand a trace to inspect the workflow
and its attributes. When relevant document IDs are supplied, the search and
reranking spans include `search.evaluation.p_at_5`,
`search.evaluation.r_at_5`, `search.evaluation.mrr`, and the RRF top-results
breakdown. Uploads create document, embedding, database transaction, and chunk
persistence spans.

## Search application logs in Loki

1. In Grafana **Explore**, select **Loki** as the data source.
2. Select a service and, if useful, parse the structured JSON log fields with
   `| json`.

Useful LogQL queries:

```logql
{service_name="search"} | json | body_event="search.completed"
```

```logql
{service_name="reranking"} | json | body_event="search.rrf"
```

```logql
{service_name="ingest"} | json | body_event="document.indexed"
```

Reranking log records expose parsed fields for filtering and inspection:

```text
attributes_search_evaluation_p_at_5
attributes_search_evaluation_r_at_5
attributes_search_evaluation_mrr
attributes_search_rrf_k
attributes_search_rrf_top_results
```

The RRF top-results field contains each result's vector rank, lexical rank,
contributions, and combined score. Evaluation fields are populated when the
search request includes `relevantIds`; without relevance labels, evaluation is
`null`. Upload logs include document IDs and indexing counts, not document
contents.

The service label is `service_name`; the other commonly available labels are
`job` and `level`. Loki is a log store, not a standalone log browser—query it
through Grafana Explore.

## Check Prometheus

Open <http://localhost:9090/targets> and confirm the `otel-collector` target is
**UP**. In Prometheus or Grafana Explore with the Prometheus data source, start
with:

```promql
up
```

The Collector exports application metric resources using Prometheus' `exported_job`
label (for example `exported_job="search"`). The current Prometheus scrape configuration verifies the Collector's
Prometheus exporter endpoint. Backend services also export OpenTelemetry
metrics to the Collector every 10 seconds. Successful searches record a request
counter and result-count histogram; evaluated searches additionally record
P@5, R@5, and MRR histograms. Returned RRF scores are recorded in a histogram.
Successful document create/update operations record indexing counters and
chunk-count histograms.

Try these in Prometheus or Grafana Explore with the Prometheus data source:

```promql
sum by (exported_job) (rate(semantic_search_requests_total[5m]))
```

For the running average across observations retained by the current service
process, use the histogram sum divided by its count:

```promql
sum(semantic_search_p_at_5_sum) / sum(semantic_search_p_at_5_count)
sum(semantic_search_r_at_5_sum) / sum(semantic_search_r_at_5_count)
sum(semantic_search_mrr_sum) / sum(semantic_search_mrr_count)
sum(semantic_search_rrf_score_sum) / sum(semantic_search_rrf_score_count)
```

These are averages, not per-request samples. They can show a value after one
evaluated search; `rate()`-based queries need samples across the selected range.

To see the P95 distribution after enough requests have accumulated:

```promql
histogram_quantile(0.95, sum by (le) (rate(semantic_search_p_at_5_bucket[5m])))
```

Equivalent P95 queries are available for `semantic_search_r_at_5`,
`semantic_search_mrr`, and `semantic_search_rrf_score`.

P@5, R@5, and MRR only produce observations when requests include `relevantIds`.
RRF score observations are recorded for returned results. If a query returns
no series, generate a fresh search or index operation, wait for the next
10-second export and 15-second scrape, and check `/targets` for the Collector
target.

## Local Keycloak HTTP

The development realm permits HTTP only for local use, and Compose binds
Keycloak to `127.0.0.1:8080` so it is not exposed as a plain-HTTP login service
to other hosts. Open <http://localhost:8080>. Do not reuse this realm setting
for a shared or production deployment; use HTTPS and a real hostname there.

## Troubleshooting

Check service status and follow observability component logs:

```sh
docker compose ps
docker compose logs -f --tail=100 otel-collector tempo loki prometheus grafana
```

Check readiness from the host:

```sh
curl -fsS http://localhost:3005/api/health
curl -fsS http://localhost:3200/ready
curl -fsS http://localhost:9090/-/healthy
```

If a new trace or log is not visible, generate a fresh backend request, widen
Grafana's time range, and confirm the relevant service is running. The Open
Telemetry Collector batches telemetry before exporting it, so allow a short
delay after the request.

## Configuration files

- [Collector pipelines](../infra/otel/collector.yaml)
- [Tempo storage and retention](../infra/tempo/tempo.yaml)
- [Prometheus scrape target and interval](../infra/prometheus/prometheus.yml)
- [Grafana data sources](../infra/grafana/provisioning/datasources/datasources.yaml)
- [Compose ports, service names, and telemetry environment](../docker-compose.yml)
