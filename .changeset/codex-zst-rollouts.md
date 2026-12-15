---
"@juejin-opensource/jusage-core": patch
"@juejin-opensource/jusage-dashboard": patch
---

Support zstd-compressed Codex rollout logs (`.jsonl.zst`), rotated multi-segment rollouts, and paginated subagent/fork rollouts with a one-shot rescan migration to retract stale `codex-ledger` rows; use exact per-source daily metrics when filtering dashboard trends by tool and hide misleading `0 次请求` captions when request counts are unavailable.
