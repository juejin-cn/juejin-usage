---
"@juejin-opensource/jusage-core": patch
---

Bill Codex / Every Code reasoning tokens at the output rate. The parsers already stored `reasoning_output_tokens` separately from `output_tokens`, but pricing skipped them for these two sources, so estimated cost was undercounted — roughly 2.4% for a typical 30-day Codex history and more on reasoning-heavy sessions. Historical local buckets are corrected automatically; no migration needed. Cloud-side cost (the public API backend, not in this repo) needs the same rule to stay consistent with the local panel.
