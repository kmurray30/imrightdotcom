# Roadmap, December 2026

Kyle's feedback from Dec 18–21 plus the GPT report
(`docs/gpt-product-growth-report-2026-12.md`), merged into one list and put in order.
Status: **draft, waiting on Kyle's answers** (questions at the bottom).

Order of work: quick fixes first, then measuring things, and only then the big changes
(models, intent routing, images, feed ranking), so each change can be judged against
real numbers.

---

## Stage 0: Quick fixes and polish (small, ship one by one)

| # | Item | Notes from the code |
|---|---|---|
| 0.1 | **Example claims repeat before the whole list has been shown** | `useAnimatedPlaceholder.js` shuffles once each time the page loads. Within one visit there are no repeats, but every new visit or navigation starts a fresh shuffle, so it feels random. Fix: save the shuffled order and position in localStorage and carry on from there across visits. |
| 0.2 | **Add the best real user claims to the examples**, plus personal ones like "My friend Derek is a huge simp" | The examples come from `/api/placeholder-suggestions` (the DB pool). I'd pick candidates from public articles with the most engagement and you approve them. |
| 0.3 | **Slower example typing** | User feedback. The speed is set in `config/placeholder_animation_speed.txt`. |
| 0.4 | **Stop the typing animation and sound when the input is off screen** | User feedback. Pause the example typing (and its key sounds) while the input isn't visible. |
| 0.5 | **"Every BS alert said Strawman"** | Not a code bug: each section is checked in its own separate call, so no call knows what the others picked. Fix: one call for all sections, or pass in the types already used, plus a rule to use a different kind per section unless it's truly the same error. |
| 0.6 | **Defend the claim exactly as stated** ("the sky is purple" became "purple skies are physically real") | Prompt fix in the conspirator, tabloid and headline stages: defend the claim as bombastically as it was made and never soften it into something more defensible. The joke is the overconfidence. Add the sky case to the evals. |
| 0.7 | **"The model wouldn't write a title for this one"** | The reroll returns `no_headline` when the output is empty, too long, multi-line or matches the refusal regex. Fix: look up which of those it was in the logs, retry once, and make the message friendlier. Covered by 0.8 too. |
| 0.8 | **Handle moderation refusals smoothly** (e.g. "too sexual") | Every stage should detect a refusal and fall back: retry with a softer framing, then a fallback model (see 2.3), then an in-character message such as "Our investigators declined to touch this one." Never a raw error. |
| 0.9 | **Report button for offensive articles** (done) | In the article's ⋯ menu. Three readers reporting an article take it off the feeds until an admin decides on the Feedback page. |
| 0.10 | **Hamburger button redesign** | Need a direction from you (see questions). |
| 0.11 | **More on-theme title card text** | Need to confirm what "title card" means (see questions). |
| 0.12 | **Article glitch decode: all at once on load, or as you scroll** | One tester found the scroll decode too busy. Option: decode the whole article once when the page opens, then leave it alone. Could be a setting or an A/B test (see questions). |

## Stage 1: Measure first (needed before scaling or switching models)

### 1.1 Per-user tracking
The questions you want answered:
- How many visitors come back?
- Does making a claim predict coming back?
- Of people who return once, how many become regulars?

That needs:
- A stable anonymous visitor id, which already exists in `server/auth/identity.js`, joined to the account after sign-up.
- An event stream: visit, claim submitted, article viewed (own or other), share clicked, shared link opened (with the referrer article), sign-up, like/bookmark/comment, reroll.
- Cohort dashboards: D1/D7/D30 retention, retention split by "made a claim on first visit", visits per week for returners, the funnel from landing to claim to article to share to the recipient opening it to the recipient making their own claim (the viral loop), and time to the first article.
- Also tracked:
  - Share rate per article.
  - Views per generated article (needed for the money math).
  - How far people scroll into an article.
  - Whether RealityCheck alerts get opened.
  - Which examples get clicked or copied.
  - Bounces during the progress card.

**Tool:** I'd recommend **PostHog** instead of Grafana for this part.
- It does product analytics natively: retention, funnels, cohorts, paths, session replay and feature flags (which also covers A/B tests).
- The UI is much friendlier than Grafana's.
- It has a large free tier, then pay as you go.
- It has an official MCP server, so Claude can query it directly.

Grafana stays good for low-level metrics such as latency and spend. Logs and traces can stay in Railway, which I can already query. That would retire most of the Grafana dashboards.

### 1.2 Cost audit (is the estimate right?)
- The pricing table (`lib/grok-pricing.json`) lists 4.1-fast and 4.7. Check that every call is priced with **its own model's rates**: the GPT report saw a 4.7 title call logged at cheap-model cost.
- Check reasoning tokens (counted twice or missed?), cached-input discounts, and retries.
- Reconcile a day of logged costs against the xAI invoice.
- Hidden costs that aren't logged:
  - Railway CPU/RAM per generation (embeddings, the wiki index).
  - Link checks.
  - Image storage and egress.
  - The backfill jobs (image backfill, counterargument backfill, listing editor).
- Output: real cost per article, p50/p95, broken down by stage.

### 1.3 Speed audit
Stage timings come from the traces (the headline stage was ~26 s of ~60 s in one sample). Things to look at:
- What can run in parallel.
- Lower reasoning effort for the title.
- Smaller prompts.
- Starting the headline earlier.
- Streaming the article sooner.

### 1.4 Claim-type audit from the logs
Redo the GPT report's classification on current logs, including everything since Dec 20. List every way people phrase claims and check that the planned routes (Stage 3) cover each one.

### 1.5 Eval set
50–100 real, anonymized claims covering every claim type, plus the hard cases (sky is purple, personal roasts, true facts). This is the yardstick for Stages 2–4. It reuses the Workshop compare tooling.

## Stage 2: Cheaper, smarter, funnier models and prompts

- **2.1 A/B models per stage** on the eval set:
  - Baselines: the current Grok 4.1 Fast and 4.7 (title).
  - Candidates: **DeepSeek V4.1 Flash** and **GLM 5.3 Flash**, plus one or two others from the GPT report's list.
  - Score cost, speed, how often the output format breaks, and blind funniness picks by you.
  - Any "funniest models in 2026" claims get checked against our own evals, not leaderboards.
  - Note: neither DeepSeek nor GLM is on this environment's network allowlist yet. Use them through OpenRouter, or add their API hosts.
- **2.2 Cheaper titles without losing quality.** In order of what I'd try:
  1. A compact brief instead of the whole article.
  2. A cheap model writes 4–6 differently angled candidates in one call, then a small judge picks one.
  3. Headline "families" as structures, not fill-in templates (literal conclusion, disproportionate response, forensic detail, deadpan contradiction).
  4. A cascade: try the cheap model first and fall back to 4.7 only when the judge scores low.
  5. Fine-tuning only after we have our own preference data. The parked "A/B titles by clicks" idea produces exactly that data.
- **2.3 Fallback model for refusals:** if DeepSeek won't touch a topic (China-sensitive or otherwise), Jev routes it to GLM or Grok.
- **2.4 Funnier article bodies:** carry the title's comedy rules into the body prompt (specific detail, deadpan escalation, absurd inflated significance). Watch for every article sounding the same by checking variety across the eval set.
- **2.5 Source relevance audit:** measure how often citations actually support the paragraph they're attached to. Tighten the filter step and check against the evals so the jokes don't suffer.
- **2.6 Cost to rewrite all public articles:** (article count) × (new per-article cost). I'll compute it once 1.2 and 2.1 give real numbers. It's probably cheap if the new pipeline lands near the 0.2–0.3¢ target.

### 2.x Faster articles: open the page while the body is still being written (built)

- One LLM stream: a short plan (theory, best facts, sections), then the body. The title is its own small call, started the
  moment the plan is in; it reads only the plan. Five titles, and the model picks one. The page opens with title, photo and
  intro at ~14-15 s (it was ~28 s) and fills in as each section is finished.
- The photo search still starts from the claim at second 0. One search.
- If the stream breaks off, resume from the last finished section. The article stays out of the feed until it's done.
- Blind title test (11 claims, Good/Eh/Bad): best of five from the plan, DeepSeek picking 4/6/1; one title from the plan
  3/7/1; best of five, Jev picking 4/4/3; one title from the finished article 4/3/4. So nothing is lost by not waiting.
- **One-theory articles** (not built) (writing lab round 2, prompt 3: pick a culprit, research it a second time, argue only that) are the
  exception, not the default: only when the first research turns up a really fun opportunity, like the Alabama sock town.
  Everything else gets a normal article, without the second research.

## Stage 3: Intent routing ("embrace how people actually use it")

One cheap router call before the pipeline decides the route:

| Input | Route |
|---|---|
| Absurd or public claim | The current pipeline. |
| **Personal** ("my sister is annoying", "Derek is a simp") | Ask 1–2 questions to get ammo ("What has Derek done?"). The answers become "testimony" in the article. Default to an **unlisted** link meant for sending to the person, not the public feed. |
| Opinion or fandom ("cereal is soup", "Platinum is the best Pokémon game") | Proceed, treating the taste as hard science. |
| Obviously true ("Elvis is dead") | A short in-character response ("Even mainstream sources have reluctantly conceded this point"), then **Build my case anyway**. The green "No BS detected" alerts already cover sections that are true. |
| Nuanced or partly true | Proceed; satirize the overconfidence. |
| Question with no stance | "Our investigators require a conclusion." Offer two stances to pick from. |
| Nonsense, tests, "imright.com is wrong" | Canned easter-egg responses: instant and free. |
| Harmful (hate, medical misinformation, accusations) | Point the satire at the bad reasoning; never produce a persuasive standalone version of the claim. |

The router also saves money: the canned routes skip the full ~60 s pipeline.

## Stage 4: Better images, nearly free

- **4.1 Serper.dev test**: 2,500 free searches.
  - Run the same "visual punchline" queries (e.g. "real photo of a cat behind an executive desk") through Pixabay, Serper unfiltered (as a quality reference only, never published) and Serper with the usage-rights filter.
  - Measure the funny-and-usable hit rate. At 0.1¢/search used only as a fallback, that's about 0.02¢/article.
- **4.2 Gratisography as a first pass**: no API and about 700 images, so this would mean indexing the library once (licence check first). Pixabay remains the fallback.
- **4.3 Image validator**: score each candidate on "does it fit the joke" with CLIP (already in the pipeline) or a cheap vision model, and reject generic stock photos.
- **4.4 Better queries**: ask for a visual punchline scene, not the topic keyword.
- GIPHY and KLIPY terms ban caching and permanent use. Skip them unless they give written permission.

## Stage 5: Scale

- **5.1 Feed ranking** ("bubble up the funniest and clickiest"):
  - Record impressions so we have click-through rate per card.
  - Score = smoothed CTR + likes, shares and read-through, with time decay, and Jev's quality score as the starting prior for new articles.
  - Explore/exploit so new articles still get a few impressions.
  - Then the title A/B from `parked-ideas.md`.
- **5.2 Capacity**: there's no honest number today without a load test. Known limits:
  - One Railway service.
  - The ~2 GB wiki index in RAM.
  - xAI rate limits and credits (we've seen 403 credit errors).
  - In-memory run state.
  - Plan: a load test with a mocked LLM, then the real one at low concurrency.
- **5.3 Before any promotion**:
  - A global spend circuit breaker and per-IP/visitor generation limits, actually enforced.
  - A queue with a concurrency cap.
  - CDN caching for article reads and images.
- **5.4 Growing fast**: move generation to queue workers apart from the web server, keep images in object storage, and run the wiki index as its own service. I'll give a cost-per-scale estimate after 1.2 and 5.2.
- **5.5 Money**: see the GPT report's section 10. AdSense was rejected; look at alternative networks and sponsorships. The key number is views per generated article × net RPM vs cost per article, which needs 1.1 and 1.2 first.

---

## Questions for Kyle

See the chat message that came with this file; answers get folded back in here.
