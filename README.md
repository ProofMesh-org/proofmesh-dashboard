# proofmesh-dashboard

> [!CAUTION]
> **DEPRECATED & ARCHIVED — DO NOT USE IN PRODUCTION OR LOCAL OPS**
>
> `ProofMesh-org/proofmesh-dashboard` has been formally **retired and scheduled for archival** (`DEC-18` / `ESC-T08-01` Option A).
>
> **本仓库已正式弃用并归档。** 请迁移至官方 `proofmesh-web` 管理后台（`/admin`）。`pm_admin_panel.py` 现已替换为 fail-closed 弃用桩程序：不再启动本地 HTTP 服务、不再发起网络请求、不再读取任何令牌，执行后立即向 `stderr` 输出迁移提示并以退出码 `2` 退出。

## Migration Guide — Use `proofmesh-web` Admin UI (`/admin`)

All live read-only operational views formerly shadowed by this standalone tool are natively supported in **`proofmesh-web`'s `/admin` console**:

- Production console: `https://proofmesh.goldbach.tech/admin`
- Self-hosted deployments: `https://<your-proofmesh-host>/admin`

### Why `proofmesh-dashboard` Was Retired

`proofmesh-web` `/admin` already covers 100% of this repository's live read-only views with full security and automated test coverage:

- **Covered live endpoints**:
  - `/api/admin/overview`
  - `/api/verifiers`
  - `/api/admin/settings`
  - `/api/admin/github`
  - `/api/admin/goldbach*`
  - `/api/goldbach/sync-health`
  - `/api/goldbach/reflux-congestion`
  - `/api/goldbach/task-breaker`
- **Security & quality advantages in `proofmesh-web` `/admin`**:
  - GitHub OAuth & Bearer authentication (eliminating unauthenticated local `/api/status` exposure and DNS-rebinding risk).
  - Strict Content-Security-Policy (CSP) and reverse-proxy hardening.
  - Automated contract & Vitest CI coverage (eliminating drift such as polling retired `/api/admin/verifiers/health-events` endpoints).

### What Changed in This Archival Release

1. **`pm_admin_panel.py`** was replaced with a minimal fail-closed deprecation stub:
   - Prints migration instructions pointing operators to `proofmesh-web` `/admin` on `stderr`.
   - Exits immediately with status code **`2`**.
   - Performs **zero HTTP listening**, **zero outbound network/subprocess calls**, and **zero credential/token-file/environment handling** (so existing cron/automation scripts fail loudly and safely without exposing a local proxy or leaking tokens).
2. **`run.bat`** and **`ui.html`** were removed (preserved in git history for archival reference).
3. **`test_pm_admin_panel.py`** was updated to verify the fail-closed `exit 2` stub and absence of server/network/credential surface.
4. **Repository archival**: Repository administrators should archive this repository on GitHub (`gh repo archive ProofMesh-org/proofmesh-dashboard`).

### Verification

```bash
python3 -m py_compile pm_admin_panel.py test_pm_admin_panel.py
python3 -m unittest test_pm_admin_panel.py
```

## Repository Files

| File | Description |
|---|---|
| `pm_admin_panel.py` | Fail-closed deprecation stub (writes migration notice to `stderr`, exits `2`) |
| `test_pm_admin_panel.py` | Unit tests verifying fail-closed `exit 2` behavior and zero server/credential surface |
| `README.md` | Deprecation/archival notice and migration guide to `proofmesh-web` `/admin` |
| `.gitignore` | Ignores local `.token`, `__pycache__/`, `*.pyc` |
| `docs/preview-admin-view-mock.png` | Historical V1.2 mock rendering preview (archived reference) |

> Removed upon retirement (available in git history): `run.bat`, `ui.html`.

---

## Historical Context (V1.2 — Retired)

This repository previously hosted a standalone read-only Python + single-page HTML admin panel (V1.2). Monitoring continues to live in `ProofMesh-observability`, and all admin console workflows now live in `proofmesh-web` (`/admin`).

![管理视图渲染效果（历史 mock 数据预览）](docs/preview-admin-view-mock.png)
