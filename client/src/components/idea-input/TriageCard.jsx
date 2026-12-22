import { useEffect, useRef, useState } from 'react';

/**
 * The site's answer before it writes anything (pipeline/router/): for a claim about someone in the
 * reader's life, a couple of questions; for a plain truth, congratulations; for a question, stances
 * to pick from; for a dig at the site, serene self-assurance. Every route can still build the case.
 */
export function TriageCard({ triage, onBuild, onPickStance, onCancel }) {
  const { route, reply, questions = [], stances = [] } = triage;
  const [answers, setAnswers] = useState(() => questions.map(() => ''));
  const firstFieldRef = useRef(null);
  useEffect(() => firstFieldRef.current?.focus(), []);

  const testimony = questions
    .map((question, index) => ({ question, answer: answers[index].trim() }))
    .filter((item) => item.answer);

  function submit(event) {
    event.preventDefault();
    onBuild({ testimony, personal: route === 'personal' });
  }

  return (
    <form className={`triage-card is-${route}`} onSubmit={submit} aria-live="polite">
      <p className="triage-kicker">{KICKERS[route]}</p>
      <p className="triage-reply">{reply}</p>

      {route === 'personal' && (
        <>
          {questions.map((question, index) => (
            <label key={question} className="triage-question">
              <span>{question}</span>
              <textarea
                ref={index === 0 ? firstFieldRef : undefined}
                rows={2}
                maxLength={600}
                value={answers[index]}
                onChange={(event) => setAnswers((old) => old.map((value, i) => (i === index ? event.target.value : value)))}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
              />
            </label>
          ))}
          <p className="triage-note">First names only. The article stays off the public feed: you get a link to send.</p>
        </>
      )}

      {route === 'no_stance' && (
        <div className="triage-stances">
          {stances.map((stance) => (
            <button key={stance} type="button" className="triage-stance" onClick={() => onPickStance(stance)}>
              {stance}
            </button>
          ))}
        </div>
      )}

      <div className="triage-actions">
        {route !== 'no_stance' && (
          <button type="submit" className="button-primary">
            {route === 'personal' ? (testimony.length ? 'Build my case' : 'Build it without evidence') : 'Build my case anyway'}
          </button>
        )}
        <button type="button" className="link-button triage-cancel" onClick={onCancel}>
          {route === 'no_stance' ? 'I’ll type my own' : 'Never mind'}
        </button>
      </div>
    </form>
  );
}

const KICKERS = {
  personal: 'Evidence required',
  plain_truth: 'Verdict: already correct',
  no_stance: 'Conclusion required',
  about_site: 'Inquiry noted',
};
