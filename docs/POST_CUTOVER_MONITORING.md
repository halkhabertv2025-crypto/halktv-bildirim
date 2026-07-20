# Post-cutover monitoring

At 15 minutes, 1 hour, 6 hours, 24 hours, 72 hours, and 7 days, capture:

- API, Admin, and worker readiness
- queue backlog and oldest wait
- outbox backlog and lag
- provider acceptance and errors
- invalid subscriptions
- accepted versus delivered semantics
- opened/clicked trends where comparable
- browser re-subscription rate
- mobile registration/app-version coverage
- dead letters
- open high/critical security events
- duplicate-delivery reports

For each checkpoint record prerequisite, exact observation command/dashboard,
expected threshold, evidence link, pass/fail, rollback action, operator, and
timestamp. Do not disable the kill switch, delete legacy access, or shorten the
rollback window automatically. A duplicate report or open high/critical
security event requires incident review and a guarded rollback recommendation.
