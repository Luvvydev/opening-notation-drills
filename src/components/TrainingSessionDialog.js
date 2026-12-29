import React, { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

export default function TrainingSessionDialog({ title, onClose, children, wide = false }) {
  const panel = useRef(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement;
    const element = panel.current;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    element.querySelector("button").focus();
    const keys = event => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close.current();
      } else if (event.key === "Tab") {
        const controls = Array.from(element.querySelectorAll("button:not(:disabled), select:not(:disabled), a[href], video[controls], input:not(:disabled)"));
        const first = controls[0], last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", keys, true);
    return () => {
      document.removeEventListener("keydown", keys, true);
      document.body.style.overflow = oldOverflow;
      if (previous && document.contains(previous)) previous.focus();
    };
  }, []);
  return createPortal(<div className="training-session-overlay" onClick={onClose}>
    <section ref={panel} className={`training-session-dialog${wide ? " training-session-dialog-wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}
      onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <header><h2>{title}</h2><button type="button" className="training-dialog-close" aria-label="Close" onClick={onClose}>×</button></header>
      {children}
    </section>
  </div>, document.body);
}
