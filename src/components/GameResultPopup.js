import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './GameResultPopup.css';

export const PREVIEW_GRADES = [
  ['brilliant', 'Brilliant', '!!'], ['critical', 'Great', '!'],
  ['best', 'Best', '★'], ['excellent', 'Excellent', '✓']
];

export default function GameResultPopup({ title, outcome, reason, detail, players, ratingChange, review, analyze, onReview, onNewGame, onClose, multiplayer = false }) {
  const [armed, setArmed] = useState(false);
  const [preview, setPreview] = useState(null);
  const [failed, setFailed] = useState(false);
  const dialog = useRef(null);
  useEffect(() => {
    const previous = document.activeElement;
    if (dialog.current) dialog.current.focus();
    const timer = setTimeout(() => setArmed(true), 450);
    return () => { clearTimeout(timer); if (previous?.isConnected) previous.focus(); };
  }, []);
  useEffect(() => {
    if (!review || !analyze) return undefined;
    const controller = new AbortController();
    Promise.resolve().then(() => {
      if (!controller.signal.aborted) return analyze(review, controller.signal);
      return null;
    }).then(result => {
      if (!controller.signal.aborted) {
        if (result) setPreview(result);
        else setFailed(true);
      }
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [review, analyze]);
  const handleKey = event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
    if (event.key === 'Tab') {
      const buttons = [...dialog.current.querySelectorAll('button:not(:disabled)')];
      if (!buttons.length) { event.preventDefault(); return; }
      const first = buttons[0], last = buttons[buttons.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog.current)) {
        event.preventDefault(); first.focus();
      }
    }
  };
  return createPortal(
    <div className="cd-result-backdrop">
      <section className={'cd-result-dialog is-' + outcome + (multiplayer ? ' is-multiplayer' : '')} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={dialog} onKeyDown={handleKey}>
        <button className="cd-result-close" type="button" aria-label="Dismiss game result" disabled={!armed} onClick={onClose}>×</button>
        <div className="cd-result-heading">
          <span className="cd-result-emblem" aria-hidden="true">{outcome === 'win' ? '♔' : outcome === 'loss' ? '♚' : outcome === 'draw' ? '½' : '♟'}</span>
          <h2>{title}</h2>
          <p>{reason}{detail ? ' · ' + detail : ''}</p>
        </div>
        {players && <div className="cd-result-players">{players.map(player =>
          <div key={player.side} className={'cd-result-player' + (player.won ? ' is-winner' : '')}>
            {player.avatar ? <img src={player.avatar} alt="" /> : <span className="cd-result-avatar" aria-hidden="true">{player.name.slice(0, 2).toUpperCase()}</span>}
            <span>{player.name}</span>{multiplayer && Number.isFinite(player.rating) && <span className="cd-result-player-rating">{player.rating}{player.provisional ? '?' : ''}</span>}{player.won && <span className="cd-result-winner">Winner</span>}
          </div>)}</div>}
        {Number.isFinite(ratingChange) && <div className="cd-result-rating">Rating change <strong className={ratingChange < 0 ? 'is-negative' : ''}>{ratingChange > 0 ? '+' : ''}{ratingChange}</strong></div>}
        {review && <div className="cd-result-preview" aria-live="polite">
          {preview ? <>
            <div className="cd-result-counts">{(multiplayer ? PREVIEW_GRADES.filter(([key]) => key !== 'excellent') : PREVIEW_GRADES).map(([key, label, symbol]) => <div key={key} className={'cd-result-grade is-' + key}><i aria-hidden="true">{symbol}</i><strong>{preview.counts[key] || 0}</strong><small>{label}</small></div>)}</div>
            <p className="cd-result-coach">{preview.summary}</p>
          </> : <p className="cd-result-loading">{failed ? 'Move analysis is available in Game Review.' : 'Analyzing your moves…'}</p>}
        </div>}
        <div className="cd-result-actions">
          {onReview && <button type="button" className="cd-result-review" disabled={!armed} onClick={onReview}>Game Review</button>}
          <button type="button" disabled={!armed} onClick={onNewGame}>New Game</button>
        </div>
      </section>
    </div>, document.body
  );
}
