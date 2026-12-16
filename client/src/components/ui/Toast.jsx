import { useEffect, useState } from 'react';

const EVENT = 'imright:toast';

/** Shows a short message at the bottom of the screen ("Link copied"), like a phone app does. */
export function showToast(message) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: message }));
}

/** Mounted once (App.jsx): where showToast's messages appear. */
export function Toaster() {
  const [toast, setToast] = useState(null);

  useEffect(() => {
    let timer;
    function onToast(event) {
      clearTimeout(timer);
      setToast({ message: event.detail, key: Date.now() });
      timer = setTimeout(() => setToast(null), 2600);
    }
    window.addEventListener(EVENT, onToast);
    return () => {
      window.removeEventListener(EVENT, onToast);
      clearTimeout(timer);
    };
  }, []);

  return (
    <div className="toast-region" role="status" aria-live="polite">
      {toast && (
        <div key={toast.key} className="toast">
          {toast.message}
        </div>
      )}
    </div>
  );
}
