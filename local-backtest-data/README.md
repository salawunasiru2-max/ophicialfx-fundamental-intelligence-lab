# OPHICIALFX — Local Historical Data Pipeline Workspace

> **Status:** Phase 5 → Stage 4 → Step 3 Scaffold Only.  
> **No real historical data has been downloaded.** No automated API scripts, network requests, Firebase/Firestore integrations, or deployment steps exist here.

## Purpose

This standalone, free-only workspace lives outside `src/` to isolate future **off-browser** historical economic and FX data collection and normalization from the browser application, Firestore rules, scoring engine, and public GitHub repository.

All real downloaded archives, raw ALFRED CSVs, locally held Dukascopy/HistData 1-minute FX files, normalized bundles, generated manifests, and proprietary research notes (e.g., ISM) **must remain local and gitignored**.

## Directory Layout

```text
local-backtest-data/
├── .gitignore                              # Blocks raw, normalized, archives, secrets, outputs
├── .env.example                            # Variable names only (no secrets, no VITE_*)
├── README.md                               # This guide & approved normalization rules
├── config/
│   └── series-mapping.json                 # Approved Batch 1–3 indicator & FX mappings
├── templates/
│   ├── provenance_manifest.template.json   # Local-only audit sidecar template
│   └── validation_report.template.json     # Pre-import QA validation report template
├── fixtures/
│   └── synthetic/
│       ├── README.md                       # Synthetic-only disclosure
│       └── synthetic-validation-cases.json # 12+ clearly labelled synthetic test cases
├── tests/
│   └── syntheticNormalizationRules.test.ts # Pure local Vitest validation suite
├── raw/                                    # (GITIGNORED — create locally when Step 4 approved)
│   ├── alfred/
│   ├── fx/
│   │   ├── dukascopy/
│   │   └── histdata/
│   └── schedules/
├── normalized/                             # (GITIGNORED — schema-v1.0 outputs)
│   └── <datasetId>/
└── reports/                                # (GITIGNORED — validation reports)
```

## Approved Normalization Rules (Stage 4 Step 2 Specification)

1. **Preserve first-release and revised vintages separately.** Emit separate rows sharing the canonical `releaseId` (`<indicatorId>__<referencePeriod>`): `revisionNumber: 0` with `vintageStatus: "first_release"`, and `revisionNumber >= 1` with `vintageStatus: "revised"` and `revisedFromValue` pointing to the prior revision. Reconstruct `previousPeriodValue` strictly as-of the same vintage date.
2. **Never substitute revised actuals for first-release actuals.** Historical evaluation must never leak subsequent revisions into initial release records.
3. **Never fabricate consensus figures.** Leave `consensusValue: null` when no free, verifiable event-day consensus exists. Do not substitute quarterly SPF medians or estimates.
4. **Use verified release timestamps and correct timezone conversion.** ALFRED vintage dates (`YYYY-MM-DD`) carry no clock time and cannot alone supply `sourcePublishedUtc`. Never copy `scheduledReleaseUtc` into `sourcePublishedUtc`.
   - Strict mode (`requireSourcePublishedUtc: true`, `allowScheduledAnchorFallback: false`): rejects missing `sourcePublishedUtc` with `MISSING_SOURCE_PUBLISHED_TIMESTAMP`.
   - Explicit opt-in fallback (`requireSourcePublishedUtc: false`, `allowScheduledAnchorFallback: true`): leaves `sourcePublishedUtc: null` and emits visible `SCHEDULED_ANCHOR_FALLBACK_USED` / `anchorSource: "scheduled_fallback"`. Note that `backtestEngine.ts` defaults `allowScheduledAnchorFallback` to `true` if omitted, so strict callers must pass `false` explicitly.
   - Official U.S. release schedules use `America/New_York` DST rules (e.g., `08:30 ET` = `13:30:00Z` in winter EST, `12:30:00Z` in summer EDT).
5. **Handle HistData fixed EST as `UTC-5` without DST.** Always add exactly `+5 hours` to HistData timestamps year-round. Never apply `America/New_York` DST rules to HistData.
6. **Keep Dukascopy timestamps in UTC.** No offset adjustment is applied.
7. **Map `P_pre` to `priceAtRelease`.** Define `P_pre` as the close of the last completed 1-minute bar (or quote) **strictly before** anchor `T` (e.g., bar `[13:29:00Z, 13:30:00Z)` close for `T = 13:30:00Z`). Never use the opening price of the bar starting at `T` (`[13:30:00Z, 13:31:00Z)` open) as `P_pre`. Record `P_rel` (first quote/bar open at `>= T`) only in the local `provenance_manifest.json` sidecar because schema `v1.0` has a single anchor price field (`priceAtRelease`).
8. **Use completed post-event bars for reaction horizons.** Measure `priceAt15m`, `priceAt30m`, `priceAt1h`, and `priceAt4h` from completed bars ending at/matching `T + 15m`, `T + 30m`, `T + 1h`, and `T + 4h` (within explicit local staleness tolerance).
9. **Never interpolate missing market prices.** Missing or stale bars emit `null` — never forward-fill, backfill, or interpolate. Non-null prices must be strictly positive (`> 0`).
10. **Respect `collectedAtUtc` and evaluation-clock restrictions.** `collectedAtUtc` represents archive collection/download time, separate from `releaseTimestampUtc` and post-release observation timestamps. Under existing schema `v1.0` importer and engine rules, whenever non-null, `collectedAtUtc` must satisfy `collectedAtUtc >= releaseTimestampUtc` AND `collectedAtUtc <= evaluationAsOfUtcMs`. For counterfactual replays pinned before the download date, leave `collectedAtUtc: null` in the import bundle and keep the true download timestamp in `provenance_manifest.json`.
11. **Preserve source provenance and licensing restrictions.**
    - Raw Dukascopy and HistData files stay local and must never enter public GitHub.
    - ISM PMI series were removed from FRED in June 2016 and remain manual local research only.
    - ADP Terms prohibit public/commercial reuse and recurring automated access; modern `ADPMNUSNERSA` is kept strictly separate from discontinued legacy `NPPTTL` (never spliced across the mid-2022 methodology break).
    - JSON release bundles must populate `revision.sourceName` (the existing importer reads `rawRevisionObj?.sourceName` and ignores top-level `release.sourceName`).
    - Canonical FX/index registry only: reject `XAUUSD`, `DX-Y.NYB`, `ICE:DXY`, `$DXY`, `UDX/USD`, and daily-only `DTWEXBGS`.

## Running Synthetic Validation Tests

No network access or real data is required:

```bash
npx vitest run local-backtest-data/tests/syntheticNormalizationRules.test.ts
```

## Explicit Restrictions

- Do not download real historical datasets in Step 3.
- Do not add automated API clients or fetch calls.
- Do not integrate Firebase, Firestore, Cloud Functions, Cloud Run, or paid services.
- Do not commit real datasets, credentials, or `.env` files.
- Do not proceed to Step 4 without explicit review and approval.
