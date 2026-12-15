/** The shared modal shell: a backdrop that closes on click, around a
 * `.modal` panel that doesn't. */
export function Modal({ onClose, className, children }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className={className ? `modal ${className}` : 'modal'}
        role="dialog"
        aria-modal="true"
        onClick={(event) => event.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
