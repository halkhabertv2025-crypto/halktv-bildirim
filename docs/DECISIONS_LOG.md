# Architectural Decisions Log

This document records the resolutions for the architectural questions listed in the implementation plan.

---

## 1. Cryptographic and Identity Protocols

- **JWT Asymmetric Signing**:
  - **Resolution**: RS256 has been selected as the standard asymmetric JWT signing algorithm. Keys are rotated on a 90-day lifecycle managed through configuration variables.
- **Secret Custody & KMS**:
  - **Resolution**: Secrets are injected via runtime environment variables inside Docker configurations. Envelope encryption uses AES-256-GCM with versioned ciphertext stored with a `:` separator prefix.
- **UUIDv7 Library**:
  - **Resolution**: UUIDv7 generation is performed at the database level using `pg_uuidv7` extensions or application-level cryptographic timestamps to maintain order indices.

---

## 2. Multi-Tenant and Organization Rules

- **Single-Organization Gate**:
  - **Resolution**: Multi-tenant database schemas include `organization_id` on all tables. Row-Level Security (RLS) is validated at the application query level.
- **Large Audience Segment Storage**:
  - **Resolution**: Large audience segments are cached as device fingerprint lists in Redis.

---

## 3. Operational Performance & Limits

- **Priority Queue Mapping Mismatch**:
  - **Resolution**: BullMQ uses lower values for higher priorities (e.g. 1 is highest, 100 is lowest). The worker maps `breaking` to 1, `high` to 10, `normal` to 50, and `low` to 100, resolving the priority mismatch.
- **Circuit Breaker Limits**:
  - **Resolution**: Per-provider configurations open the circuit breaker after 20 consecutive failures, transition to half-open after a 15-second cool-down, and delay jobs instead of losing them.
