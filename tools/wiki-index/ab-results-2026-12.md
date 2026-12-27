# Self-hosted span index vs. hybrid (WikiVectors + link store), December 2026

The comparison behind the switch to `WIKI_SEARCH_PROVIDER=hybrid`. Real visitors' claims, the same
search terms given to both; made with `scripts/ab-capture.js`. Medians unless said otherwise.

| 42 claims, no errors on either side | index | hybrid |
| --- | --- | --- |
| search time per article | 2.8 s | 5.5 s (before link lookups overlapped the searches; first live article: 4.9 s) |
| links given to the writer, after the dead-link check | 41.3 (fewest 26) | 39.0 (fewest 13) |
| links before that check | 51.9 | 48.1 |
| dead or blocked links | 10.8 | 9.5 |
| search terms that found nothing | 0% | 0% |
| Wikipedia articles drawn on | 28.3 | 21.2 |
| different sites linked | 26.4 | 25.0 |

About 12 links per claim were found by both.

Articles: 36 claims written once from each side, same writer. Two blind judges per pair, with the
order swapped; one pair went unjudged (the judges declined a hateful claim), so 35 count.

| | index | hybrid | tie |
| --- | --- | --- | --- |
| "which would you rather read and share" | 35 | 34 | 1 |
| "which has the better evidence" | 29 | 25 | 16 |
| citations per article | 10.4 | 10.9 | |
| cited source backs the linked words (150 each) | 90% | 89% | |

Net preference for hybrid, from -1 to 1: overall -0.01 (95%: -0.31 to 0.27), evidence -0.06
(-0.31 to 0.21). So no difference was found, but a sample this size can't rule out a modest one.

When WikiVectors refuses (quota used up or down), the run falls back to MediaWiki's keyword search
after 0.5 to 11 s, depending on the error, with fewer pages.

The index's results for all 524 claims (`ab-test-data.tar.gz`) were given to the site's owner to keep
with the database archive, so a later search can still be compared with it. They hold visitors'
claims, so they aren't in this repo.
