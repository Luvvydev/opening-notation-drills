import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import WorkspaceIcon from "./WorkspaceIcon";
import { achievementCollection } from "../training/achievements";
import "./ProfileAchievements.css";

const paths = {
  calendar: "M5 5h14v16H5z M8 3v4 M16 3v4 M5 10h14 M8 14h2 M14 14h2 M8 17h2",
  target: "M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18 M12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10 M12 11v2"
};

function BadgeIcon({ item }) {
  return <span className={"achievement-icon" + (item.earned ? " is-earned" : "")} aria-hidden="true">
    {paths[item.icon] ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={paths[item.icon]} /></svg> : <WorkspaceIcon name={item.icon} />}
  </span>;
}

function AchievementCollection({ collection, publicView, close, trigger }) {
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const dialog = useRef(null);
  const closeButton = useRef(null);
  const earned = collection.filter(item => item.earned).length;
  const filtered = collection.filter(item => (filter === "all" || (filter === "earned" ? item.earned : !item.earned)) &&
    (item.title + " " + item.requirement + " " + item.category).toLowerCase().includes(search.trim().toLowerCase()));
  useEffect(() => {
    const returnFocus = trigger.current;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    if (closeButton.current) closeButton.current.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      if (returnFocus && returnFocus.isConnected) returnFocus.focus();
    };
  }, [trigger]);

  function keyboard(event) {
    if (event.key === "Escape") { event.preventDefault(); close(); return; }
    if (event.key !== "Tab") return;
    const elements = Array.from(dialog.current.querySelectorAll("button:not(:disabled), input:not(:disabled)"));
    const first = elements[0], last = elements[elements.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); if (last) last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); if (first) first.focus(); }
  }

  return createPortal(<div className="achievement-overlay" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
    <section ref={dialog} className="achievement-dialog" role="dialog" aria-modal="true" aria-labelledby="achievement-title" onKeyDown={keyboard}>
      <header className="achievement-dialog-header">
        <div><h2 id="achievement-title">Achievements</h2><p>{publicView ? earned + " earned" : earned + " of " + collection.length + " unlocked"}</p></div>
        <button ref={closeButton} type="button" className="achievement-close" onClick={close} aria-label="Close achievements"><WorkspaceIcon name="close" /></button>
      </header>
      {!publicView && <div className="achievement-filters" aria-label="Filter achievements">
        {[["all", "All"], ["earned", "Earned"], ["locked", "Locked"]].map(([value, label]) => <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}
      </div>}
      {collection.length > 8 && <input className="achievement-search" type="search" aria-label="Search achievements" placeholder="Search achievements" value={search} onChange={event => setSearch(event.target.value)} />}
      <div className="achievement-list">
        {filtered.map(item => <article key={item.id} className={"achievement-item" + (item.earned ? " is-earned" : "")}>
          <BadgeIcon item={item} />
          <div className="achievement-item-copy">
            <h3>{item.title}</h3>
            <p>{item.requirement}</p>
            {!item.earned && <div className="achievement-progress"><div role="progressbar" aria-label={item.title + " progress"} aria-valuemin={0} aria-valuemax={item.target} aria-valuenow={item.progress}><span style={{ width: item.progress / item.target * 100 + "%" }} /></div><small>{item.progress}/{item.target}</small></div>}
          </div>
          <span className="achievement-status">{item.earned ? "Earned" : "Locked"}</span>
        </article>)}
        {!filtered.length && <p className="achievement-empty">No achievements to show.</p>}
      </div>
    </section>
  </div>, document.body);
}

export default function ProfileAchievements({ metrics, publicView = false }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  const collection = achievementCollection(metrics, publicView);
  const earned = collection.filter(item => item.earned);
  if (publicView && !earned.length) return null;
  return <div className="profile-achievements">
    <button ref={trigger} className="achievement-trigger" type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <WorkspaceIcon name="trophy" />
      <span>Achievements</span>
      <span className="achievement-count">{publicView ? earned.length : earned.length + "/" + collection.length}</span>
      <WorkspaceIcon name="arrow" className="achievement-arrow" />
    </button>
    {open && <AchievementCollection collection={collection} publicView={publicView} close={() => setOpen(false)} trigger={trigger} />}
  </div>;
}
