# Local Pipeline Scripts Scaffold (Phase 5 → Stage 4 → Step 4.1)

> **Status:** Directory scaffold only. No normalization modules or CLI implementations exist yet. Do not add network calls, automated downloads, Firebase/Firestore integrations, or secrets.

## Planned Layout

```text
local-backtest-data/scripts/
├── README.md                    # This scaffold guide & approved clarifications
├── lib/                         # Pure ES2022 modules (*.ts, zero node:* imports) — Step 4.2
│   └── .gitkeep
├── parse-alfred-local.mjs       # Planned local-only CLI wrapper — Step 4.4
├── parse-fx-local.mjs           # Planned local-only CLI wrapper — Step 4.4
├── build-dataset-bundle.mjs     # Planned local-only CLI wrapper — Step 4.4
└── validate-bundle.mjs          # Planned local-only CLI wrapper — Step 4.4
```

## Runtime & TypeScript Isolation

- Future Node CLI entrypoints use **`.mjs`** so root `tsconfig.json` (`"types": ["vite/client"]`) remains completely untouched.
- Future modules under `scripts/lib/` will remain pure ES2022 TypeScript (zero `node:*` imports) so they stay compatible with root `tsc --noEmit` and Vitest without adding dependencies.

## Approved Step 4 Clarifications

1. **Archive download timestamps (`archiveDownloadedAtUtc` / `collectedAtUtc`):**
   - Require **explicit operator confirmation** when recording when an archive was downloaded/collected.
   - Local file modification time (`mtime`) is **supporting evidence only** and must never be silently treated as the authoritative download timestamp.
2. **`P_rel` from a 1-minute candle:**
   - When sourced from a 1-minute OHLC bar `[T, T+1m)` open, `P_rel` is a **bar-open proxy**, not an exact first post-release quote/tick.
   - `P_rel` remains stored solely in the local `provenance_manifest.json` sidecar (clearly identified as a bar-open proxy when sourced from 1-minute bars), while schema `v1.0` maps strictly pre-release `P_pre` to `priceAtRelease`.

## Restrictions

- No real data downloads or network requests.
- No modifications to `src/`, backtest importer, backtest engine, scoring logic, Firestore rules, or root configuration files.
- Do not proceed to Step 4.2 without review and approval.
