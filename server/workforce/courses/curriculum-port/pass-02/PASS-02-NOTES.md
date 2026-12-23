# Skilled curriculum port — pass 02

This pass adds 30 source lesson JSON files and 20 assessor assessment JSON files to PR #1320.

## Construction-site source mapping

The approved construction-site clean-up track has no dedicated directory under `curriculum/courses/`. Its specific lessons are in `curriculum/shared/cleaning/` and carry the canonical course IDs `construction` and `postcon`. This resolves the earlier folder-location gap without inventing a course folder.

The ten construction-site-specific lessons are staged, but no exact-ID assessment files for those ten lessons were found in the Skilled assessment directory. They remain draft content and are recorded as assessment gaps.

## Shared lesson content

Twenty cleaning lessons that are pinned to one or more in-scope tracks are staged with their corresponding assessment files. Original source paths, IDs, course pins and statuses are recorded in the pass manifest.

## Safety and publication state

All 759 unique lesson files in the selected Skilled course tracks are currently marked `DRAFT` in the normalization index; none is publication-approved. This batch is staged and unmounted. Nothing here grants a licence, authorizes regulated work or makes content learner-visible.

The exact source commit is recorded in `CURRICULUM-PORT-MANIFEST.json`.