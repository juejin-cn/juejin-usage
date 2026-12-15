---
"@juejin-opensource/jusage-core": patch
---

Bill `reasoning_output_tokens` at the output rate for Codex and Every Code. Both
parsers already store `output_tokens` and `reasoning_output_tokens` as disjoint
fields, so the old zero-cost special case under-reported those rows (issue #351).
