# Taste

- When requesting an audit/review, expects a strictly read-only analysis — explicitly states "no code changes"; verification commands (typecheck/test/build) are acceptable but source files must not be modified. Confidence: 0.7
- Communicates in Chinese and expects responses/reports in Chinese. Confidence: 0.6
- Treats audits as iterative: after a report of findings, expects a follow-up pass that re-verifies each finding item-by-item (fixed / partially fixed / unfixed) against the current tree with evidence, rather than assuming fixes landed. Confidence: 0.6
- Prefers unresolved work surfaced as separate, explicitly labeled groups (partially-fixed vs unfixed) with the remaining gap and file:line evidence per item, rather than buried in one combined status table. Confidence: 0.6
