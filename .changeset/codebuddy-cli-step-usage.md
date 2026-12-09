---
"@juejin-opensource/jusage-core": patch
---

Count CodeBuddy CLI usage for every step of a turn instead of only the final assistant message. Newer CodeBuddy versions write each step's usage on tool calls and reasoning records, so the panel only saw the last step and reported a small fraction of the real tokens. Records written for the same step (a `message` plus its `reasoning`, or several tool calls of one response) are collapsed so tokens are not counted twice, and CLI turns now show their own project name instead of `unknown`.
