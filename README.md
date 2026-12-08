# Webhook Receipt Reconcile

Compare a sender's webhook delivery log with a receiver's durable receipt log without replaying any requests or reading payloads. Work from the same cutoff on both sides to distinguish ordinary retries from missing, late, or conflicting receipts.

## Quick start

Requires Node.js 20 or later, with no dependencies.

    node reconcile.mjs examples/batch.json
    node reconcile.mjs --strict examples/batch.json
    npm test

The synthetic demo contains one event in each outcome category. An extra receipt arrives one minute after the cutoff and is excluded. The on-time event has a retry, but its deadline stays anchored to its first delivery.

## Export format

Supply one JSON file with `asOf` (UTC timestamp), `deadlineSeconds` (positive integer, up to one year), `deliveries`, and `receipts`. Each delivery has `eventId`, `attemptId`, `at`, and `hash`. Each receipt uses `receiptId` in place of `attemptId`. Use UTC timestamps ending in `Z`, optionally with millisecond precision, and lowercase SHA-256 hex computed on the same payload representation at both ends. Use one stable event ID across attempts and record a receipt when processing has been durably accepted, not merely when a connection opens. Export both sides from before the earliest delivery that should count.

The tool de-duplicates identical rows by attempt/receipt ID and rejects conflicting reuse of the same ID. A new attempt ID with the original hash is counted as a retry. Distinct receipt IDs for one event are surfaced separately as `MULTIPLE_RECEIPTS`, which can indicate duplicate handling. Rows after the cutoff are counted but do not participate in matching.

| Status | Meaning |
| --- | --- |
| ON_TIME | Matching receipt observed by the first delivery's deadline, inclusive |
| LATE | Matching receipt observed after that deadline |
| PENDING | No matching receipt yet and deadline hasn't arrived |
| OVERDUE | No matching receipt and deadline has arrived |
| CONFLICT | Hashes disagree or a receipt predates the first recorded delivery |
| ORPHAN | Receipt observed without a delivery at the cutoff |

The JSON output includes the source IDs, reasons, status counts, and an explicit cutoff. A clean report exits 0. With `--strict`, any problem or duplicate receipt exits 1, while pending events remain allowed. Invalid input exits 2 in either mode.

This tool doesn't contact webhook endpoints. It reports what the logs support: missing exports, incompatible hashing, or clock skew can look like delivery problems. Inspect logged source IDs before deciding to retry or repair an event. Do not export payloads or secrets.

MIT licensed.
