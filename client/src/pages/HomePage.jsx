import { useState } from 'react';
import { BeliefForm } from '../components/idea-input/BeliefForm.jsx';
import { DiscoverFeed } from '../components/discover/DiscoverFeed.jsx';
import { ScrambleText } from '../components/ui/ScrambleText.jsx';
import { useSkin } from '../skins/skinState.js';
import { TEXT_GLITCH_SKINS } from '../skins/skins.js';
import { GLITCH } from '../components/ui/glitchText.js';
import { glitchTick } from '../skins/crt/crtAudio.js';
import { usePageOnHold } from '../skins/crt/gate.js';

const LEAD = 'State any belief.';
const PUNCH = "We'll prove you right.";

// The title types itself out once per page load: not again on a tap, a scroll
// that starts on it, or coming back from an article.
let typedOnce = false;

export function HomePage() {
  const scramble = TEXT_GLITCH_SKINS.includes(useSkin());
  const [leadDone, setLeadDone] = useState(false);
  // The example beliefs in the input wait for the title to finish typing the
  // first time, so the two don't type over each other.
  const [titleTyped, setTitleTyped] = useState(typedOnce);
  // Behind the "click to open" screen, the title waits for the click.
  const onHold = usePageOnHold();

  return (
    <div className="home-page">
      <section className="hero">
        {scramble && !titleTyped ? (
          <p className="tagline is-scramble is-scrambling">
            <span className="tagline-lead">
              <ScrambleText
                text={LEAD}
                delay={120}
                waiting={onHold}
                onTick={glitchTick}
                onDone={() => setLeadDone(true)}
              />
            </span>{' '}
            <span className="tagline-punch">
              <ScrambleText
                text={PUNCH}
                delay={GLITCH.lineBeatMs}
                waiting={!leadDone}
                onTick={glitchTick}
                onDone={() => {
                  typedOnce = true;
                  setTitleTyped(true);
                }}
              />
            </span>
          </p>
        ) : (
          <p className={scramble ? 'tagline is-scramble' : 'tagline'}>
            <span className="tagline-lead">{LEAD}</span> <span className="tagline-punch">{PUNCH}</span>
          </p>
        )}
        <BeliefForm holdExamples={scramble && !titleTyped} />
      </section>
      <DiscoverFeed boot={scramble} />
    </div>
  );
}
