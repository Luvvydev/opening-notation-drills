import React, { useEffect, useRef, useState } from "react";
import "./ProfileHint.css";

// Small metadata disclosures: hover, keyboard focus or tap, without layout changes.
export default function ProfileHint({ id, label, content, className = "", children }) {
  const root = useRef(null);
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const close = () => { setOpen(false); setPinned(false); };

  useEffect(() => {
    if (!open) return;
    const dismissOutside = event => {
      if (!root.current?.contains(event.target)) { setOpen(false); setPinned(false); }
    };
    const dismissKey = event => {
      if (event.key === "Escape") { setOpen(false); setPinned(false); }
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", dismissKey);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("keydown", dismissKey);
    };
  }, [open]);

  return <span ref={root} className={("profile-hint " + className).trim()}
    onMouseEnter={() => setOpen(true)} onMouseLeave={() => { if (!pinned && !root.current?.contains(document.activeElement)) setOpen(false); }}>
    <button type="button" className="profile-hint-trigger" aria-label={label} aria-describedby={id}
      onFocus={() => setOpen(true)} onBlur={close}
      onClick={() => { if (pinned) close(); else { setPinned(true); setOpen(true); } }}>
      {children}
    </button>
    <span id={id} role="tooltip" className="profile-hint-content" hidden={!open}>{content}</span>
  </span>;
}
