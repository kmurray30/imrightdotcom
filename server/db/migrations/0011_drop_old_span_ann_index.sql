-- The binary-quantized ANN index from wiki_searcher/scripts/create-ann-index.js (about 3 GB). Span
-- search has used the in-RAM index (wiki_searcher/spanIndex.js) since December 2026, and nothing
-- reads this one.
DROP INDEX IF EXISTS wiki_citation_spans_ann;
