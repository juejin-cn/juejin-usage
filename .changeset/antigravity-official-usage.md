---
"@juejin-opensource/jusage-core": patch
"@juejin-opensource/jusage-dashboard": patch
---

Switch Antigravity quota reading to official `agy usage --json` CLI and local daemon RPC only, removing direct OAuth token access and `cloudcode-pa.googleapis.com` API fallback to avoid Google account policy risk; also surface reset-time details and Claude/GPT pools cleanly on the Antigravity card.
