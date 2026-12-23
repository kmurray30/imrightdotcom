# Image lab

Tries hero-image searches for real claims and has a vision model judge every result, to decide how the
pipeline picks pictures. Not part of the site. See `run.mjs` for how to run it.

The picker is live on the site: its code and prompts are in `lib/hero-photo/`, and the lab runs that same code
(`picker.mjs`). The search for animals that are secretly machines (kind C, "birds are drones -> bird camera") was
added without a `check-searches.mjs` run; run that before the next change to `SEARCH_PROMPT`.

`runs/` keeps every run: the prompts, every search, every image with its scores and the judge's reason,
timings and costs (`<run>.json`), and the contact sheet (`<run>.html`). Feedback on a run refers to it by
name.

| Run | What changed |
|---|---|
| run4 | Safe and stretch searches (Kyle's examples in the prompt), one judge call per image, "real photo" scoring |
| run5 | Judge: one call per search with all candidates side by side; "would a reader see it as X"; separate looks score; renders and illustrations allowed. Stretch prompt with examples from other claims |
| run6 | Stretch prompt: the subject plus one twist that sells the claim, 4 candidates then the likeliest to exist. 12 claims |
| run7 | `run.mjs` rewritten: one Serper search over Pexels, Unsplash and Commons + two Pixabay ones, one judge call, 256px images sent as data, 7 judge models on the same images. Stretch limited to two concepts |
| run8 | 10 images; "quick" judge that only names the winner; more judge models |
| run9 | Quick judge compares 3 finalists; the search keeps the odd subject and skips the claim's action; 6 unseen claims |
| run10 | GPT-6 Luna called directly at OpenAI: faster than Grok and 60% cheaper, picks about as good (right on purple sky, wrong on rat chef). The judge to use |
| run11 | Judge gets the claim, the headline and a wish list of 4 ideal pictures (never searched); mood and expression; art and clip art capped. 24 claims, 12 unseen |
| run12 | Search kept to "X Y" when the claim says X is Y; printed words lose |
| run13 | An unphotographable Y becomes a person reacting to X |
| run14 | Neutral descriptions and "no explaining needed": stops the judge talking itself into unrelated pictures. |
| run15 | 30 claims (6 new). Simpler wish lists; fit gets a picture into the running and hero wins it; strict reply format, one retry, then Google's first result (a cut-off reply left run14's ghost with no winner). "Person looking at X" overused |
| run16 | "sign" field: what the idea looks like in a photo; person looking at X only when there is none |
| run17 | Winner rule applied in code. Replaying run14's line-ups 6 times each: whole pineapple 6/6, googly eyes 6/6, "Monday 17" graphic 0/6. Picked a preserved cat in a jar |
| run18 | "brand"/"kind" fields, swapped in code. A symbolic example made searches poetic (chains, handcuffs) and lost the stargazer |
| run19 | No symbols; claims that something isn't real always get a person looking at it (4/4 for stars); nothing dead, preserved or upsetting. |
| run20 | Captions say only what is there (run19: 67 of 89 had a negative, now 0 of 84). Unfair run: Pixabay refused 48 photos (429, about 100 requests a minute) |
| run21 | Pixabay cached on disk and waited for; "type" per image, so art, graffiti and signs lose to any photo of the subject; fit scored from the caption. Broke the pineapple (0/6 on replay) |
| run22 | Shortlist = best fit, most personality, next best: pineapple back to 6/6. |
| run23 | 36 claims (Naruto, Homer, Walmart, 3 more). Searches: temperature 0, numbered rules, names always kept, "proof" (what photo would prove it). Judge: gets the subject and the proof instead of the search words, reports readable words, misleading ones lose, captions say the mood. The search instructions had not changed since run19: run22's odd searches were chance |
| run24 | Rule order and wording. "Naruto fan happy" found nothing, so a bridge won |
| run25 | Fewer than 3 photos from Google: one more search with the best of the wish list (7 of 36 claims). |
| run26-29 | Search prompt rewritten: seven kinds of claim with example searches, instead of a list of rules, and the wanted photo is written after the search so it can't steer it. Two concepts at most, the claim's own words first, the headline no longer sent. One Google search again (run25's second one is gone) |
| run30 | A photo with misleading words no longer gets the judge's favourite bonus ("HOTEL"). The version to build |

`check-searches.mjs` asks for every claim's search several times and compares it with `approved-searches.json`, the searches known to work. Run it after any change to `SEARCH_PROMPT`, and keep those claims out of the prompt. run30's version: 164 of 170 match.

The picker itself is in `picker.mjs`. Checking a change:

- `gold.json` has the photos the site's owner named as the best for 16 claims. `gold.mjs run30` grades a run: runs 24 to 30 got 6, 6, 8, 11, 12, 13 and 15.
- One run is partly luck, because the judge wavers on close calls: judging run30's photos ten times over gets about 70% gold, not 15 of 16. `rejudge.mjs run30 10 gold` measures that, with only the judge (OpenAI). Compare versions this way.
- Backup judge: `JUDGE='deepinfra deepseek-v4.1-flash' rejudge.mjs run30 3 gold` chose a graded photo 34 of 48 times, against Luna's 37 and Qwen4-35B's 34. The site asks it when OpenAI doesn't answer.
- `run.mjs` and `check-searches.mjs` call the search writer, which is DeepSeek on DeepInfra. `rejudge.mjs` and `gold.mjs` don't.

After run30: a creature that looks like a machine beats a creature next to a machine ("birds are government drones": the mechanical bird won 10 of 10, before 1 of 8). Taking the majority of three judges only added 2 to 4 points, so it isn't used. Still to do: the search for that claim. "bird camera" finds a pigeon wearing a camera, which won 5 of 5; "bird drone", "robot bird" and "mechanical bird" are weaker.

`run-v1.mjs` made runs 5 and 6. `sheet.mjs` makes a run's contact sheet.

Kyle's feedback: runs 5-6 stretches went too far (two concepts at most: "man stars", "glowing cell", "purple sky");
labelled diagrams are bad heroes; the title should inform the search; the slowest call matters, not the average.
Known weak spot in run9: "purple sky" still picks a weakly purple picture with Grok (Haiku 5.5 got it right).
