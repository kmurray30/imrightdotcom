# Writing lab

Tries article and headline prompts on 12 claims, side by side with the published versions. Not part of the site:
nothing here changes what the site writes until the prompts are copied to `pipeline/stages/`.

    node tools/writing-lab/lab.mjs <run> body=body6 head=head5 [claims=socks,cats]   # run from this folder
    node tools/writing-lab/show.mjs <run> [claim words]     # read the articles
    node tools/writing-lab/tics.mjs <run> [<run>]           # counts habits, missing links and lengths

`set.json` has each claim's published article and freshly found sources. `runs/` keeps the rounds worth reading.

| Prompt | What changed |
|---|---|
| body1 / head1 | Straight news voice in the tradition of The Onion. Lost the argument, and "X has not commented" came every few lines |
| body2 / head2 | A theory of the case first (who is behind it, what they gain), and a deduction ending every section. The big step up |
| body3 / head3 | Literal instead of metaphors; facts only from the sources |
| body4 / head4 | "That is not X. That is Y." once per article (the model mostly ignores this); shorter headlines |
| body5 | That reversal planned in advance: no better, dropped |
| body6 / head5 | The current candidates. `fold.mjs` removes some of the reversals in code |

Headlines: 20 candidates from two calls, then `judge2` scores them three times in different orders and the best average wins
(at most 16 words, prompt examples excluded). About 4 seconds. The same judge could rank the feed by how funny the titles are.
Two runs of the judge agree 0.73 with each other, and 0.56 with GLM.

Known weak spots: claims whose sources are off topic ("spending time with your mom" found a man named John Money), and
an article with no sources at all makes its facts up.
