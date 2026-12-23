import { Modal } from '../components/ui/Modal.jsx';
import { AB_TESTS, setAbTest, useAbTest } from './abTests.js';

function AbTestRow({ name, test }) {
  const value = useAbTest(name);
  return (
    <fieldset className="ab-test">
      <legend>{test.label}</legend>
      {test.hint && <p className="ab-test-hint">{test.hint}</p>}
      {test.options.map((option) => (
        <label key={option.value} className="ab-test-option">
          <input
            type="radio"
            name={`ab-${name}`}
            value={option.value}
            checked={value === option.value}
            onChange={() => setAbTest(name, option.value)}
          />
          <span>
            {option.label}
            {option.value === test.defaultValue && <span className="ab-test-default"> (default)</span>}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** Admins: pick each A/B test's variant for this device (see abTests.js). */
export function AbTestsModal({ onClose }) {
  return (
    <Modal onClose={onClose} className="ab-tests-modal" labelledBy="ab-tests-title">
      <h3 id="ab-tests-title">A/B tests</h3>
      <p className="ab-tests-note">These apply to this browser only, and stay set after signing out.</p>
      {Object.entries(AB_TESTS).map(([name, test]) => (
        <AbTestRow key={name} name={name} test={test} />
      ))}
      <button type="button" onClick={onClose}>
        Done
      </button>
    </Modal>
  );
}
