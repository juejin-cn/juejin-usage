---
"@juejin-opensource/jusage-core": patch
---

Count CodeBuddy CLI usage per step instead of only on the final assistant message, so turns that only write usage on tool calls no longer show up as zero. Records written for the same step (a `message` plus its `reasoning`, or several tool calls of one response) are collapsed so tokens are not counted twice, and CLI turns now show their own project name instead of `unknown`.
