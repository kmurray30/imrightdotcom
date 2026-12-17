import { useEffect, useState } from 'react';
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

export function HomePage() {
  const scramble = TEXT_GLITCH_SKINS.includes(useSkin());
  const [playing, setPlaying] = useState(true);
  const [replayKey, setReplayKey] = useState(0);
  const [leadDone, setLeadDone] = useState(false);
  // The example beliefs in the input wait for the title to finish typing the
  // first time, so the two don't type over each other.
  const [titleTyped, setTitleTyped] = useState(false);
  // ...and for the feed's cards on screen to finish loading in after it.
  const [feedBooted, setFeedBooted] = useState(false);
  useEffect(() => {
    if (!titleTyped || feedBooted) return undefined;
    const id = window.setTimeout(() => setFeedBooted(true), 5000); // never wait forever
    return () => window.clearTimeout(id);
  }, [titleTyped, feedBooted]);
  // Behind the "click to open" screen, the title waits for the click.
  const onHold = usePageOnHold();

  // Hovering the title plays it again (once it has finished).
  const replay = () => {
    if (playing) return;
    setPlaying(true);
    setLeadDone(false);
    setReplayKey((k) => k + 1);
  };

  return (
    <div className="home-page">
      <section className="hero">
        {scramble ? (
          <p className={`tagline is-scramble${playing ? ' is-scrambling' : ''}`} onPointerEnter={replay}>
            <span className="tagline-lead">
              <ScrambleText
                text={LEAD}
                delay={120}
                waiting={onHold}
                replayKey={replayKey}
                onTick={glitchTick}
                onDone={() => setLeadDone(true)}
              />
            </span>{' '}
            <span className="tagline-punch">
              <ScrambleText
                text={PUNCH}
                delay={GLITCH.lineBeatMs}
                waiting={!leadDone}
                replayKey={replayKey}
                onTick={glitchTick}
                onDone={() => {
                  setPlaying(false);
                  setTitleTyped(true);
                }}
              />
            </span>
          </p>
        ) : (
          <p className="tagline">
            <span className="tagline-lead">{LEAD}</span> <span className="tagline-punch">{PUNCH}</span>
          </p>
        )}
        <BeliefForm holdExamples={scramble && !(titleTyped && feedBooted)} />
      </section>
      <DiscoverFeed boot={scramble} ready={titleTyped} onBooted={() => setFeedBooted(true)} />
    </div>
  );
}
