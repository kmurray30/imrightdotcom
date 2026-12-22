# Image lab

Tries hero-image searches for real claims and has a vision model judge every result, to decide how the
pipeline picks pictures. Not part of the site. See `run.mjs` for how to run it.

`runs/` keeps every run: the prompts, every search, every image with its scores and the judge's reason,
timings and costs (`<run>.json`), and the contact sheet (`<run>.html`). Feedback on a run refers to it by
name.

| Run | What changed |
|---|---|
| run4 | Safe and stretch searches (Kyle's examples in the prompt), one judge call per image, "real photo" scoring |
| run5 | Judge: one call per search with all candidates side by side; "would a reader see it as X"; separate looks score; renders and illustrations allowed. Stretch prompt with examples from other claims |
| run6 | Stretch prompt: the subject plus one twist that sells the claim, 4 candidates then the likeliest to exist. 12 claims |
