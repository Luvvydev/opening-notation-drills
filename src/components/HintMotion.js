import React, { useLayoutEffect, useRef } from "react";
import { startPieceMotion } from "./pieceMotion";
import "./HintMotion.css";

export function HintPieceMotion({ square, enabled = true }) {
  if (!enabled || !/^[a-h][1-8]$/.test(square || "")) return null;
  return <style>{`@media (prefers-reduced-motion: no-preference) {
    .hint-motion-board[data-hint-piece="${square}"]:not(:active) [data-squareid="${square}"] [data-testid$="-${square}"]:not(.piece-motion-moving) {
      animation: shared-hint-piece-nudge 2.4s ease-in-out infinite;
    }
  }`}</style>;
}

export function hintArrowMotionStyle(from, to, cell, knight = false) {
  if (!from || !to) return {};
  let dx = to.x - from.x;
  let dy = to.y - from.y;
  if (knight) {
    if (Math.abs(dx) > Math.abs(dy)) dx = 0;
    else dy = 0;
  }
  const length = Math.hypot(dx, dy) || 1;
  return { "--hint-arrow-x": `${dx / length * cell * .09}px`, "--hint-arrow-y": `${dy / length * cell * .09}px` };
}

// Animate only an actual committed move, never a reset or board flip.
export function useTrainingPieceMotion(frame, move, fen, orientation) {
  const previous = useRef(null);
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = { fen, orientation };
    if (!move || !last || last.fen === fen || last.orientation !== orientation) return undefined;
    let disposed = false;
    let motion;
    Promise.resolve().then(() => {
      if (disposed) return;
      motion = startPieceMotion(frame.current, move);
      if (motion) motion.finished.then(motion.cancel);
    });
    return () => { disposed = true; if (motion) motion.cancel(); };
  }, [frame, move, fen, orientation]);
}

export function HintMoveArrow({ move, orientation, id }) {
  if (!/^[a-h][1-8][a-h][1-8]/.test(move || "")) return null;
  const center = (square) => {
    const file = square.charCodeAt(0) - 97, rank = Number(square[1]) - 1;
    return orientation === "black" ? { x: 7.5 - file, y: rank + .5 } : { x: file + .5, y: 7.5 - rank };
  };
  const from = center(move.slice(0, 2)), to = center(move.slice(2, 4));
  const dx = to.x - from.x, dy = to.y - from.y;
  const knight = Math.abs(dx * dy) === 2;
  const corner = Math.abs(dx) > Math.abs(dy) ? { x: to.x, y: from.y } : { x: from.x, y: to.y };
  const unit = (a, b) => { const n = Math.hypot(b.x-a.x,b.y-a.y) || 1; return { x:(b.x-a.x)/n, y:(b.y-a.y)/n }; };
  const first = unit(from, knight ? corner : to), last = unit(knight ? corner : from, to);
  const start = { x:from.x+first.x*.30, y:from.y+first.y*.30 }, end = { x:to.x-last.x*.12, y:to.y-last.y*.12 };
  const r = .16;
  const path = knight ? `M${start.x},${start.y} L${corner.x-first.x*r},${corner.y-first.y*r} Q${corner.x},${corner.y} ${corner.x+last.x*r},${corner.y+last.y*r} L${end.x},${end.y}` : `M${start.x},${start.y} L${end.x},${end.y}`;
  return <svg className="shared-hint-overlay" viewBox="0 0 8 8" aria-hidden="true">
    <defs><marker id={id} markerWidth="3" markerHeight="3" refX="2.5" refY="1.5" orient="auto"><path d="M0,0 L3,1.5 L0,3 Z" fill="currentColor" /></marker></defs>
    <g className="shared-hint-svg-motion" style={{ "--hint-svg-x": last.x * .09, "--hint-svg-y": last.y * .09 }}><path d={path} fill="none" stroke="currentColor" strokeWidth=".09" strokeLinecap="round" strokeLinejoin="round" markerEnd={`url(#${id})`} /></g>
  </svg>;
}
