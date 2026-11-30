# GitLab Lens architecture

## Intent

GitLab Lens is an independent, provider-neutral delivery workspace. It combines practical CI visibility with delivery-risk explanations and promotion controls.

## First vertical slice

```text
GitLab CI / GitHub Actions / Jenkins adapters
          |
          v
  normalized delivery events
          |
          v
  decision engine -----> failure cluster index
          |
          v
  explainable dashboard + policy controls
```

Demo mode uses an in-memory event source. Provider mode reads every configured source and normalizes projects, pipelines, schedules or workflows, branches, jobs, artifacts, and supported actions into one workspace. The HTTP boundary includes `/api/workspace`, `/api/dashboard`, `/api/projects`, `/api/schedules`, `/api/branches`, `/api/jobs`, `/api/artifacts`, and provider-aware action endpoints.

## Decision model

Risk is a bounded score from 0 to 100. It combines pipeline state, failing tests, flaky-test signals, vulnerability severity, duration, and change-surface size. Every score carries reasons and a recommendation. This makes the system auditable and gives future policy engines a stable contract.

## Planned production boundary

- GitLab webhook receiver with replay protection and idempotency keys.
- PostgreSQL for normalized history and ClickHouse for high-volume analytics.
- A queue-backed projection worker for event ingestion and recomputation.
- OIDC authentication, tenant isolation, role-based controls, and an append-only audit log.
- A policy-as-code layer that can explain why a promotion was allowed or held.

## Independence record

The repository is authored from a new product specification, with a new domain vocabulary, decision model, UI, API boundary, and test suite. Existing dashboards may inform user research, but their implementation is not used as a source dependency.
