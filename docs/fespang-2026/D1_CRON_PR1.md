# FESPANG D1 cron tuning, first slice

Base ab33ad4. No cron, timeout, batch size, budget, external service, UI or messaging policy changes. The existing outbox and unique constraints remain authoritative. This patch does not introduce event delivery or skip any ticks.

## Scope

* Keep historical discovery live for corrections. Start with the indexed payment cutoff, discard previously selected IDs, and only cancel eligible N03 jobs without a receipt or send claim. CROSS JOIN pins the range lookup ahead of registration and card checks.
* Check existing jobs early. N02 rejects any payment by primary key before reading receipt history. Only N04 joins cards. Keep the existing 100-row limit per type and sequence order.
* Index outstanding Drive jobs only. Probe the optional acceptance table by name using pragma_table_info on every tick without caching absence.

## Measurement on 25 December 2026

Isolated Cloudflare D1, synthetic data only, no provider calls. Used the production table and index definitions for the relevant subset without production data or business triggers. The optional acceptance table was absent. Ran the SQL with literal fixture values via D1 query API and summed statement meta.rows_read, meta.rows_written and timings.sql_duration_ms. This covers nine statements, not the entire Worker. Absolute counts depend on schema, plans and workload.

Seed 100 tenant records with sessions, one exported KTP each, 80 paid with cards including 10 historical direct N04, 20 unpaid, 270 draft-ready jobs with receipts and delivered status. All have N01. Unpaid have N02, paid have N04 and nonhistorical paid have N03. Cutoff 2026-01-01 UTC, historical payment and card dates 2025-01-01 and recent dates 2026-02-01. Run in auto mode with backfill all.

| Stable tick, three runs with identical counters | Before reads | After reads |
|---|---:|---:|
| Optional table lookup | 37 | 0 |
| Stale draft review | 391 | 391 |
| Historical selection | 190 | 22 |
| Historical cancellation | 273 | 73 |
| N01 | 841 | 202 |
| N02 | 1121 | 202 |
| N03 | 771 | 281 |
| N04 | 821 | 281 |
| Rendered Drive lookup | 101 | 2 |
| Total | 4546 | 1454 |

Stable writes 0 on both. Median summed SQL duration 1.6872 to 0.5998 ms. Migration alone cost 605 reads and 153 writes on this fixture. Index maintenance also adds writes on subsequent changes.

Replay four additional records from identical starting data. One new unpaid, one with an overdue N01 receipt, one recent paid with pending Drive card, one historical paid with pending N03. The seven resulting job tuples (registration, type, state, reason) and the pending Drive result matched. No external sends.

| Operation | Before reads / writes | After reads / writes |
|---|---:|---:|
| Insert synthetic changes | 35 / 54 | 35 / 58 |
| Nine statements after changes | 4637 / 24 | 1538 / 25 |
| Combined | 4672 / 78 | 1573 / 83 |

Separate local Node 24 SQLite timing check, same ratios scaled, five warmups and 30 alternating runs per version, prepared statements. Values in ms for a stable tick. Provider and network latency excluded.

| Registrations | Median before / after (lower middle sample) | p95 before / after |
|---|---:|---:|
| 100 | 1.142 / 0.299 | 1.843 / 0.616 |
| 500 | 5.581 / 1.768 | 6.976 / 2.266 |
| 1000 | 12.800 / 3.456 | 18.051 / 6.020 |
| 2000 | 30.566 / 7.362 | 54.861 / 11.486 |

## Release checks

Run npm run validate. After approval, check D1 headroom, apply 0024 before Worker rollout and verify the migration ledger and plans. The Worker works without these indexes too. Compare equal production periods for reads, writes, oldest pending job, retries, receipts and Drive latency. Do not extrapolate the fixture reduction to account usage. Revert the Worker if service regresses. The three independent indexes can remain during rollback or be removed by a follow-up migration. No data backfill or notification replay required.
