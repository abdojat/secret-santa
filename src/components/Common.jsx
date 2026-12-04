import { useEffect, useRef } from 'react';
export function Logo({ small = false, onHome }) {
  return (
    <a className={`brand ${small ? 'brand-small' : ''}`} href="/" onClick={(event) => {
      event.preventDefault();
      onHome();
    }} aria-label="Secret Santa home">
      <span className="brand-mark" aria-hidden="true">🎁</span>
      <span>secret<span className="brand-santa">santa</span></span>
    </a>
  );
}

export function Snow() {
  return <div className="snow" aria-hidden="true">{Array.from({ length: 14 }, (_, index) =>
    <i key={index} style={{ '--i': index }} />
  )}</div>;
}

export function ErrorMessage({ children }) {
  return children ? <p className="error-message" role="alert">{children}</p> : null;
}

export function Modal({ title, children, onClose, className = '' }) {
  const element = useRef(null);
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const nodes = () => [...element.current.querySelectorAll('button:not(:disabled), input:not(:disabled), a[href], [tabindex="0"]')];
    nodes()[0]?.focus();
    const key = event => {
      if (event.key === 'Escape') close.current();
      if (event.key === 'Tab') {
        const list = nodes(), first = list[0], last = list.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('keydown', key); document.body.style.overflow = overflow; previous?.focus(); };
  }, []);
  return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={element} className={`modal ${className}`} role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <button className="icon-button modal-close" type="button" aria-label="Close dialog" onClick={onClose}>&times;</button>
      <h2 id="modal-title">{title}</h2>{children}
    </section>
  </div>;
}
