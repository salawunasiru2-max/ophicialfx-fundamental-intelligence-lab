# Synthetic Validation Fixtures (NOT REAL DATA)

Every file inside `fixtures/synthetic/` contains **100% synthetic test inputs** created solely to verify Phase 5 → Stage 4 normalization rules and schema-`v1.0` importer compatibility.

- **None** of the numbers, prices, timestamps, or release rows represent real historical economic releases or real FX market observations.
- Every fixture object is explicitly tagged with `"dataClassification": "SYNTHETIC_TEST_FIXTURE_NOT_REAL_DATA"`.
- Never load these fixtures into production scoring, live evaluations, or published research reports.
