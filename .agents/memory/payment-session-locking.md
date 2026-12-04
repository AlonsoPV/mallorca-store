---
name: Payment session locking
description: Tradeoff between checkout concurrency and external-provider transaction duration.
---

Keep external checkout creation inside the existing order lock until retries can claim durable ownership of a single attempt and provider requests are idempotent across lost responses.

**Why:** A database lock that only covers the initial read does not serialize concurrent provider calls. If the provider creates a session but the response or local write is lost, a retry with a new request ID can create another usable checkout. This is a risk, not evidence of duplicate charges.

**How to apply:** Verify that the order lock actually spans session creation, or persist a durable attempt ID before calling the provider and reuse its provider-specific idempotency key after timeouts. Test concurrent calls, lost responses, webhook replays, and paid-order state. Do not change providers solely for cost optimization.