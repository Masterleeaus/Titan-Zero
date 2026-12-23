# Fabric for development agents

This is offline development tooling for GitHub agents, not a deployed plugin installer or an activation boundary. It works on a checkout with Node 22.13+ and does not require an application server, database, AI provider, or npm installation for the focused checks.

## Use on every relevant donor-package task

1. Resume the existing package issue and reconcile donor source, current main, existing integration code and active claims. Use the canonical development registry, not a second catalogue.
2. Run the existing Fabric registry CLI before selecting or changing a capability. Read its blockers and impact report; a missing inventory means unknown impact, not zero dependencies.
3. Obtain an owner-reviewed source passport, exact artifact bytes and canonical capability dependency snapshot from the existing importer and package owners. Use the preparation CLI to check these inputs. Do not invent metadata to make a candidate pass.
4. Reuse original modules and tests, connect them through canonical Titan Zero services, and test real callers. The candidate result is not installation or approval evidence.
5. Run the focused Fabric suite before opening a relevant PR. Record exact head, source identity, commands/results, remaining blockers and real workflow evidence. Hand off for independent review and keep the existing full PR gates.

## Commands available on current main

Run from the repository root:

```sh
node --test --experimental-transform-types tests/integration-fabric/*.test.*
node --experimental-transform-types scripts/fabric-prepare.mjs registry docs/donors/CAPABILITY_REGISTRY.json intelligence.intent.recognition
node --experimental-transform-types scripts/fabric-prepare.mjs prepare candidate.json source.zip
```

The last command needs your local candidate JSON with passport, capabilityRequirements and canonicalSnapshot, plus the exact donor artifact. Use local approved source files; do not commit archives, private storage locators or credentials.

Exit codes: 0 = offline candidate; 1 = blocked; 2 = invalid input. All outputs are non-authorizing. The expanded package/language/parity/bundle/substitute CLI is available after #951; check the actual CLI version on your checkout.

## Local ZIP inventory preflight

Python 3 standard library only; no installation, extraction or donor execution. Run from the checkout:

```sh
python3 scripts/fabric-inventory.py source.zip > inventory-report.json
python3 scripts/fabric-inventory.py source.zip --inventory-only > inventory.json
node --experimental-transform-types scripts/fabric-prepare.mjs languages inventory.json
```

The report binds the archive SHA-256 and per-file hashes to the bytes actually inspected; the inventory-only mode emits the existing language preparation input shape. Keep these local reports private. ZIP-only, maximum 32 MiB compressed, 8 MiB per file, 64 MiB declared expanded size and 5,000 entries. Rejects unsafe paths, unsupported entry types, duplicate paths and selected sensitive filenames; this is not a comprehensive secret scan or safe extraction authorization. Review the license, dependency manifest, host dependencies and owner evidence separately. The #857 owner retains the canonical importer and promotion boundary.

Run its focused tests with `python3 tests/integration-fabric/test_fabric_inventory.py`.

## Generate source-bound adapter and test drafts

From the checkout, provide an approved local donor ZIP, a canonical capability ID and a new local output directory:

```sh
node --experimental-transform-types scripts/fabric-scaffold.mjs source.zip finance.margin /tmp/finance-draft
node --test --experimental-transform-types /tmp/finance-draft/adapter.draft.test.mjs
```

Prefer this single preparation command when both inventory and adapter drafts are needed: the generator preserves `inventory-report.json`, `inventory.json` and `language-report.json` in the same new local workspace, eliminating repeated scanning and classification. The full inventory retains the exact inspected archive digest; the inventory-only file remains compatible with the existing CLI. These are private development evidence, not approvals or reusable trusted caches. Revalidate artifact bytes before relying on previously generated reports.

The generator reuses the ZIP preflight and language classifier, producing a package plan with archive/member hashes and original test paths, one unconnected TypeScript adapter draft per detected language, an empty parity fixture draft and a test harness. It never overwrites an existing directory. Keep the drafts outside the repository until reviewed. The generated test deliberately fails until parity observations are supplied; a later match verifies comparison only, not execution or provenance. The refusal tests verify the **draft**, not a working adapter. Replace the draft with the reviewed typed contract and actual canonical caller, bind the exact candidate artifact, run original tests and real mounted workflow acceptance before claiming integration. No automatic extraction, installation, donor execution, registration or activation. Generated host adapter drafts do not implement PHP/Python/Rust transports.

## Validate artifact-bound parity evidence

Once real original and candidate observations have been recorded, run:

```sh
node --experimental-transform-types scripts/fabric-validate.mjs source.zip candidate.zip observations.json
```

The command hashes both actual local artifacts, checks their digests against the observation suite and compares the supplied outputs with the independently expected values using the merged laboratory. Exit 0 = evidence-match (not certification); 1 = blocked by artifact or parity mismatch; 2 = invalid inputs. Reports contain hashes, counts and error categories, not raw observations. Preserve original and mounted workflow execution evidence, exact build identity, provenance and owner review separately; the validator cannot prove the observations were generated by the supplied artifacts. Keep source and candidate files local. The existing focused GitHub workflow automatically runs the validator's regression tests, not private donor artifacts.

## GitHub feedback

The Fabric development feedback workflow runs on relevant PR path changes or manual dispatch (after the workflow is on the default branch). It runs the focused suite without npm ci, then adds aggregate canonical registry metadata-gap counts to the Actions job summary. Missing metadata remains visible without blocking unrelated development. Invalid registry shape or test failures fail the focused job. It is not a replacement for full PR checks, security, review, tenant isolation, real package tests or deployment gates. Do not publish private archive contents or raw parity observations in PR logs.

## Next integration steps

Importer #857 owns archive inspection and the normalized inventory; Fabric consumes it. Shared gateway contract #853, canonical registration #854 and receipts/lifecycle #858 remain separate authorities. No automatic untrusted code execution, dependency installation or activation. Prioritize actual repeatable package delivery, not additional disconnected helper functions. Track remaining work on #864 and the owning product package issue.
