import { createPortal } from 'react-dom';

/** The shared modal shell: a backdrop that closes on click, around a
 * `.modal` panel that doesn't. Rendered at the end of <body>, so no
 * ancestor's transform (a skin tilting its cards) can move it. */
export function Modal({ onClose, className, labelledBy, children }) {
  return createPortal(
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className={className ? `modal ${className}` : 'modal'}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        onClick={(event) => event.stopPropagation()}
      >
        {children}
      </div>
    </div>,
    document.body
  );
}
