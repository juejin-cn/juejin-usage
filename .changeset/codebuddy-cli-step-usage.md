---
"@juejin-opensource/jusage-core": patch
---

Count CodeBuddy CLI usage for every step of a turn instead of only the final assistant message. Newer CodeBuddy versions write each step's usage on tool-call and reasoning records, so the panel showed only the last step and reported a small fraction of the real tokens. Records written for the same step are collapsed so tokens are not counted twice, CLI turns now use their own project name instead of `unknown`, and the first sync after upgrading replays both CodeBuddy channels so already-collected history is corrected without double counting.
