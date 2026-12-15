---
"@juejin-opensource/jusage-core": patch
---

Read Qoder App credentials on Windows with the App's own Chromium key (`Local State` + DPAPI + AES-256-GCM) instead of our Electron `safeStorage`, and support the CN App build (`com.qodercn.app.stable`) with its `openapi.qoder.com.cn` endpoint.
