/**
 * Testimony: what the claimant told the site when it asked them a couple of questions before
 * writing (personal claims such as "my friend Derek is a huge simp"; pipeline/router/). Kept on
 * the article (articleData.testimony) so a reroll uses it again.
 *
 * Shape: [{ question, answer }], at most MAX_ITEMS, each answer cut to MAX_ANSWER characters.
 */

const MAX_ITEMS = 3;
const MAX_QUESTION = 200;
const MAX_ANSWER = 600;

/** Cleans what the browser sent: drops anything that isn't a question with an answer. */
export function cleanTestimony(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => ({
      question: String(item?.question ?? '').trim().slice(0, MAX_QUESTION),
      answer: String(item?.answer ?? '').trim().slice(0, MAX_ANSWER),
    }))
    .filter((item) => item.question && item.answer)
    .slice(0, MAX_ITEMS);
}

/** The testimony as lines for a prompt, or '' when there is none. */
export function testimonyLines(testimony) {
  const items = cleanTestimony(testimony);
  return items.map((item) => `- Asked "${item.question}", they said: "${item.answer}"`).join('\n');
}
