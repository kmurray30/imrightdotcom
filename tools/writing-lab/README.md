# Writing lab

Tries article and headline prompts on 12 claims, side by side with the published versions. Not part of the site:
nothing here changes what the site writes until the prompts are copied to `pipeline/stages/`.

    node tools/writing-lab/lab.mjs <run> body=body6 head=head5 [claims=socks,cats]   # run from this folder
    node tools/writing-lab/show.mjs <run> [claim words]     # read the articles
    node tools/writing-lab/tics.mjs <run> [<run>]           # counts habits, missing links and lengths

**The prompts in this folder were rejected** (about 10% as good as the old writing): they asked for funny. The judge liked
them, so it doesn't share the site's taste either; don't rank anything with it. The work goes on in `grok/`, below.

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

## grok/

Starts from the prompts used before the switch to DeepSeek, word for word (`body_old`, `head_old`), and adds a few plain rules
drawn from Onion headlines (`_plus2`), without asking for jokes: the claim is fact, one idea per headline, one strange thing among
ordinary details, the surprise last. The Grok that wrote the old articles is retired; `grok-4.20-0309-non-reasoning` is the closest left.

    node lab.mjs <run> body=body_old bm=grok-4.20-0309-non-reasoning head=head_old hm=grok-4.7 [from=<run>]   # bm/hm=ds for DeepSeek

`data.mjs` makes the data for `page.html`, the page where each version gets rated.

## round2/

DeepSeek only, 12 new claims, built from the comments on `grok/`. What those said about titles: say the claim plainly; normal
word order, nothing compressed into a riddle; both halves must obviously belong together; only facts the article has; no obscure
fact or anecdote without the claim; simple is fine ("Spend More Time With Your Mom, and You Could End Up Rich" was the favourite);
and when a title takes a specific angle, the whole article has to be about it.

- `h_simple`: just the claim. `h_reason`: the claim and a reason. Both on an article from the live prompt.
- `h_angle` + `angle` + `body_angle`: picks one theory from the first research, researches that further, and writes the whole
  article about it. Adds about 4 seconds (2 to pick, 2 to research, more when Wikipedia is slow).

`node lab.mjs [simple] [reason] [angle] [anglehead]` redoes those parts.

## titles/

A blind test: is a title written from a short plan as good as one written from the finished article? If so, the page can open
with its title while the body is still streaming. `lab.mjs` writes plan and body in one stream (`stream.txt`), and as soon as
the plan is in, writes one title from it, and five more that the model and Jev each pick from. `runs/key.json` says which is which.

`cal.mjs` checks the pickers against the editor's own comments: of 84 pairs, Jev chose the title they liked 40 times and
DeepSeek 46, so neither is to be trusted with their taste yet.

## ratings/

The editor's own scores, 1 to 5. The live copy is the `scores` collection in the comparison page's database; `ratings.json` is
everything scored before round 4. `import.mjs` made it: Good/Eh/Bad became 4/3/1 (`original` keeps the word), and titles that
only had a comment got a score guessed from it (`guessed`).

`judge.mjs` scores titles from those examples. Run on its own it checks itself, leaving out each claim's own scores: it put the
better of two titles for the same claim first 58% of the time (42 pairs, so within luck), against 48% with no examples.

`round4.mjs` makes the blind round: today's live title, ten from `ten_prompt.txt` and five from `short_prompt.txt`, with the
judge's best, its worst (of the ten) and a random one of each shown. `runs/key-r4.json` says which is which. The breakfast claim is
not a fair test: the Kellogg's title is one of the examples.
