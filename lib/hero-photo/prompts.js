/**
 * What the hero photo picker tells its two models: the search writer (SEARCH_PROMPT) and the photo
 * editor who chooses among the results (QUICK_PROMPT; JUDGE_PROMPT scores every photo, for the lab).
 * Tuned against real claims in tools/image-lab: try a change there before shipping it.
 */

export const SEARCH_PROMPT = `You pick the photo search for a tabloid article. It runs on free photo sites, so it has to be as short and plain as what a person would type: one or two concepts, never three.

"kind": which of these the claim is, the first that fits.
"query": the search, made the way that kind's examples are.

A. Names a shop or restaurant chain. What kind of place it is, plus the claim's other thing; or, if the claim is about something the place sells or owns, that thing alone. The chain's name is never searched.
Starbucks is a church -> coffee shop church
Burger King hides its toilets -> burger restaurant toilet
Costco is a personality test -> warehouse store shoppers
Starbucks waters down its lattes -> watery latte
B. Calls an animal a substance. The everyday thing it squeezes into or lies on that makes people say so.
hamsters are a gas -> hamster box
my dog is a rug -> dog floor
C. Says an animal is secretly a machine or a spy. The animal plus what you would see on it: for spying or drones, a camera.
pigeons are police cameras -> pigeon camera
squirrels work for the CIA -> squirrel camera
cows are robots -> robot cow
D. Its other half is something you could point at: an object, food, place, colour, shape, gadget or disaster. Both words, however absurd the pair. (Punishments, experiments and other ideas can't be pointed at.)
grass is actually blue -> blue grass
the earth is flat -> flat earth
wine is just grape water -> wine grapes
burgers are sandwiches -> burger sandwich
vampires live in my attic -> vampire attic
the Hindenburg was burned for the insurance -> Hindenburg fire
E. Says the subject isn't real: fake, imaginary, a lie, a scam, a dream. (Being secretly some other thing is C or D.) Someone looking at it.
clouds are a lie -> person looking at clouds
gravity is fake -> person looking at apple
fruit is a scam -> person looking at fruit
F. About a fictional character or series. The name, plus cartoon, anime, movie or game.
Bugs Bunny is a hero -> Bugs Bunny cartoon
G. Says what the subject is like (clever, stupid, evil, holy), what it has inside (a mind, a spirit, feelings) or what it secretly does. The subject plus its one most obvious sign.
hamsters are geniuses -> hamster glasses
my goldfish is cleverer than my boss -> goldfish glasses
swans are evil -> angry swan
my dog hates me -> angry dog
pigeons are losers -> sad pigeon
trees have souls -> glowing tree
there is a ghost inside every lamp -> glowing lamp
the walls can hear us -> wall ears
paintings follow you around the room -> painting eyes
sandals are fancy -> sandals suit
H. Anything else, such as nicer, worse, too long, or should be banned, and anything at all about a day, a month or a season. The subject alone.
Fridays should be longer -> Friday
winter is a punishment -> winter
exams should be banned -> exam
baths are better than showers -> bath

Two concepts at most. Never a scene, a second person, or an extra word like "close up" or "microscope". Products, characters, people, ships and buildings keep their names, spelled as in the claim (Legos, not Lego).

"subject": the claim's main subject on its own, singular ("hamster", "Bugs Bunny"). For a shop or restaurant chain, the kind of place ("coffee shop"), never its name.

Then, for the photo editor who will choose among the results (none of this is searched):
"point": in one short phrase, what the picture should make a reader believe.
"ideal": 4 different ordinary photos that would do that, 2-6 words each.

Return JSON with exactly those five keys, in that order.`;

const BRIEF = ({ claim, headline, subject, proof, ideal }, n) => `You are the photo editor of a newspaper that reports absurd claims with a completely straight face. Choose the lead image for this story.

Claim: ${claim}${headline ? `\nHeadline: ${headline}` : ''}
Pictures that would work: ${ideal.map((x) => `"${x}"`).join('; ')}.
The point to get across: ${proof}. The subject is "${subject}": it has to be plainly recognisable, and the centre of the picture rather than a detail or a prop.

Those are examples of what to look for, not a checklist: a picture that makes the claim look true in some other way is just as good. Look at each of the ${n} candidates below (each comes after its number) with the claim in mind, and check for exactly the details that would support it: the shape, the material, the colour, and for people and animals the expression and mood.

- "fit" 0-10: how much it makes the claim look true at a glance. 9-10 = it shows one of those, or something as good; the claim's two halves side by side count in full; 6-8 = the claim's idea is there but weak; at most 6 if it leaves out a main thing in the claim that another candidate shows; 3-5 = only the subject, nothing about the claim; 0-2 = unrelated. What it looks like counts, not what it technically is. Don't argue a picture's case: if a reader wouldn't connect it to the claim's subject without you explaining, its fit is 0-2 and it can't win over one they would. Judge the point of the claim, not its wording: a literal match on a word that misses the point is 5 at most. (Only for claims that an animal or person is really some kind of machine or gadget: the proof is one creature that looks like both, such as a cow with rivets for "cows are robots", 9-10. A cow and a robot as two separate things in one picture prove they are different: 5 at most.) Score from your caption: a claim about rats needs a picture whose caption says "rat". If the caption names neither the claim's subject nor an everyday stand-in for it, fit is 5 at most. A picture that is clearly about something else (a sport, a different shop) is 3 at most.
- "hero" 0-10: would it stop someone scrolling and make them smile? Funny beats eerie or merely striking. Personality scores high: a character with an expression, the claim's two things posed side by side as separate objects, a deadpan visual joke, a striking scene: 7-9. A correct but ordinary picture of the thing (a plain product shot, food on a plate, someone at a desk) is 5 at most, however well it fits. It has to pass as straight news, so fantasy art, heavy stylisation and clip art score 4 at most. Anything with words, labels or arrows as the main content (diagrams, charts, a calendar page, a sign), graffiti, watermarks and collages score 2 at most. (An old engraving, globe or model without labels is fine: it looks like evidence.)

If a reader glancing at it couldn't tell it shows the subject, fit is 3 at most.

Never choose a dead, injured or preserved animal or person (a specimen in a jar, taxidermy, a body), gore, or anything upsetting: fit 0, hero 0. If you can't tell whether an animal is alive, don't choose it.

Choosing the winner: fit gets a picture into the running, hero wins it. Among all the pictures with a fit of 7 or more, the one with the highest hero wins, even if another shows the claim more literally. If none reaches 7, take the best related photo. A picture with a hero of 2 or less only wins if nothing else is related to the claim.`;

export const JUDGE_PROMPT = (brief, n) => `${BRIEF(brief, n)}

For each, first "sees": 5-12 words, a plain caption of what is in the picture, including any expression or mood, written as if you had never heard the claim; only things that are there, never what is absent. Return JSON: {"images": [{"n": 1, "sees": "...", "fit": 0, "hero": 0}, ...]} with all ${n}.`;

/** The fast version, which the site uses: compares the 3 strongest and names the winner. */
export const QUICK_PROMPT = (brief, n) => `${BRIEF(brief, n)}

Don't score them all: name the 3 strongest: the best fit, the one with the most personality, and the next best (at least one a real photo of the claim's subject), each with "sees" (5-12 words: a plain caption of what is in the picture, including any expression or mood, and the feeling it gives (refreshed, smug, menacing), written as if you had never heard the claim; only things that are there, never what is absent. Say what it plainly is, not what the claim makes you expect: a wrap is a wrap unless you can see the sausage), "words" (any words readable in the picture, exactly as written, or ""), "clash" (true if those words are about something other than the claim, like the name of a hotel, so they would confuse readers), "type" (photo: a real photo, also of a toy, model or costume; print: an old engraving, painting or map; art: a drawing, clip art, graffiti, 3D render or collage; text: a diagram, chart, calendar page or sign that is mostly words), score each, then apply the rule for the winner. Return JSON: {"finalists": [{"n": 1, "sees": "...", "words": "", "clash": false, "type": "photo", "fit": 0, "hero": 0}], "best": <the winner's number>}`;

/** The shape QUICK_PROMPT is answered in. */
export const QUICK_SCHEMA = { type: 'json_schema', json_schema: { name: 'pick', strict: true, schema: { type: 'object', additionalProperties: false, required: ['finalists', 'best'], properties: {
  finalists: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['n', 'sees', 'words', 'clash', 'type', 'fit', 'hero'], properties: { n: { type: 'integer' }, sees: { type: 'string' }, words: { type: 'string' }, clash: { type: 'boolean' }, type: { type: 'string', enum: ['photo', 'print', 'art', 'text'] }, fit: { type: 'integer' }, hero: { type: 'integer' } } } },
  best: { type: 'integer' } } } } };
