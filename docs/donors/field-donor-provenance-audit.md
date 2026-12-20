# Field donor provenance: pinned-main audit (#1215)

Target commit: `4c6f1941a22ecd9cf17aece6c7c7c158087f0471`; donor commit: `e74cfa4523de1fc33fa7c7b867cc90accecc2923`. Two JSON shards in `audit/` contain all manifest rows, independently compared with exact Git trees (regular tracked blobs only). The scripts read a local Git object store without modifying either checkout; no network or runtime activation. Run `node docs/donors/tools/audit-field-donor-provenance.mjs <target-commit> <local-donor-repo> <donor-commit>` from the Titan Zero repository. Nonzero exit means unresolved provenance, not necessarily a release defect. Scope is the 18 discovered top-level field/hierarchy-source manifests at this exact commit, not all donor trees, open PRs or unmanifested files. The 20 earlier-PR references remain pending until their declared destinations exist on main; do not recopy them.

## Combined results

```json
{
  "manifests": 18,
  "invalidManifests": 0,
  "rows": 668,
  "source": {
    "verified": 668
  },
  "target": {
    "verified": 648,
    "reference_pending": 20
  },
  "kinds": {
    "original": 611,
    "reference": 20,
    "derivative": 37
  },
  "duplicateDestinationGroups": 0,
  "sourceAliasGroups": 1
}
```

The source and target checks are separate. Derivative entries are checked against their separately declared target hash. Caller and regression file presence is only a declared path check, not proof of mounting, authorization or test execution. Duplicate destination groups and source aliases are diagnostic, not automatic deletion instructions. No dependency closure, source rights clearance, runtime parity or release readiness is inferred. Original tests and native integration still need their owning reviewers. At creation, the combined native release repair is tracked separately by #1246; this audit does not change CI rules or the app.

## After release repair and archive relocation

Main `25b0568e711657b455d0c77f241eb1838de145d8` was independently audited after #1246 and #1255. The updated discovery supports the canonical `vendor/field-service-workforce-originals/field-*/SOURCE-MANIFEST*.json` layout without accepting arbitrary nested vendor directories. See `audit/field-provenance-25b0568e-part1.json` and part2 for exact row evidence.

```json
{
  "manifests": 18,
  "invalidManifests": 0,
  "rows": 668,
  "source": {
    "verified": 668
  },
  "target": {
    "verified": 648,
    "reference_pending": 20
  },
  "kinds": {
    "original": 611,
    "reference": 20,
    "derivative": 37
  },
  "duplicateDestinationGroups": 0,
  "sourceAliasGroups": 1
}
```

This is a second pinned snapshot, not an additional intake. It does not establish redistribution rights or production integration. The 20 pending #1197 references remain separately tracked; #1263 is still outside main at this pin.

## Audit boundary

The read-only audit and its regression fixtures live with donor evidence, outside ordinary application and tooling paths. Run `node --test docs/donors/tools/field-donor-provenance.test.mjs` explicitly. The existing archive isolation guard and standard runtime test command remain unchanged. This offline audit does not import donor code.
