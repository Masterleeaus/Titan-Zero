# Skilled curriculum port — pass 01

This directory contains a first source-preserving batch from `Masterleeaus/Skilled` for the Titan Zero course integration described in issue #631.

## What this pass contains

- The first available lesson file from each of the 22 course folders located for the 23 approved tracks.
- The 10 Skilled property-maintenance partner-module lessons, retained as shared module files.
- A source-to-target manifest with canonical course IDs, original paths, lesson IDs, source statuses and the exact Skilled commit.

## Porting boundary

Source lesson JSON is copied without editorial rewrite. Every lesson is retained in its source status; the imported samples are drafts. This pass is **staged and not mounted** in the learner retrieval path, so none of this content is published or available to learners. Existing publication, assessment-answer privacy, tenancy and verified-competency controls remain authoritative.

The construction-site clean-up course is in the approved scope, but its folder-to-source-file location was not resolved from the current Skilled course directory map. The manifest records that gap rather than guessing. Resolve the source mapping before importing its content.

The remaining lessons and assessments for all tracks, the canonical curriculum structure, shared lesson pins, review disposition, native persistence and UI/API integration remain future passes. Do not infer course completion from this sample batch.
