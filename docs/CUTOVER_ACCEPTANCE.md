# Cutover acceptance

Defaults are safety baselines and require operator review for every cohort.
Provider acceptance is not confirmed device delivery. Open/click comparisons
are admissible only when semantics and attribution windows match.

| Gate                          | Default | Evidence field             | Pass/fail | Failure action        | Owner              |
| ----------------------------- | ------: | -------------------------- | --------- | --------------------- | ------------------ |
| Audience-count variance       |     ≤2% | expected/actual/query time | threshold | hold/rollback         | editorial + data   |
| Provider acceptance           |    ≥95% | accepted/attempted         | threshold | hold/rollback         | delivery ops       |
| Permanent failure             |     ≤2% | permanent/attempted        | threshold | hold                  | delivery ops       |
| Invalid subscription          |     ≤5% | invalid/attempted          | threshold | hold and investigate  | audience ops       |
| Queue delay                   |    ≤10s | oldest wait                | threshold | rollback if sustained | platform ops       |
| Outbox lag                    |    ≤10s | oldest unpublished         | threshold | rollback if sustained | platform ops       |
| Worker error rate             |     ≤1% | errors/jobs                | threshold | hold                  | platform ops       |
| API error rate                |     ≤1% | 5xx/requests               | threshold | hold                  | API owner          |
| Duplicate reports             |       0 | incident IDs               | zero only | immediate rollback    | incident commander |
| High/critical security events |  0 open | event IDs                  | zero only | security rollback     | security           |
| Dead-letter growth            |       0 | before/after               | no growth | hold                  | platform ops       |

Record each review in `migration_acceptance_evidence` with cohort percentage,
metrics, per-gate results, reviewer, immutable evidence reference, and review
time. A failed gate never authorizes the next cohort.
