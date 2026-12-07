---
"@juejin-opensource/jusage-core": patch
---

Switch Antigravity quota reading to official `agy usage --json` CLI and local daemon RPC only, removing direct OAuth token access and `cloudcode-pa.googleapis.com` API fallback to avoid Google account policy risk.
