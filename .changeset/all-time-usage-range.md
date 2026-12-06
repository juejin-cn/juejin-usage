---
'@juejin-opensource/jusage-core': minor
'@juejin-opensource/jusage': minor
---

Add a display-only「全部 / 累计」range that aggregates every locally retained day. Selecting it widens only the local collect floor and rescans parsers for history; the upload floor (`statsSince`) stays on the 90-day contract, so cloud sync and the leaderboard are unchanged. The dashboard, tray popover and notch receipt expose the new chip, and the UI states that cloud/leaderboard totals remain 90-day.
