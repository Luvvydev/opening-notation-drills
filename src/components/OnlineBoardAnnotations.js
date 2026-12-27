import React, { useCallback, useEffect, useRef, useState } from "react";

const squareOf = target => {
  const square = target?.closest?.("[data-squareid]")?.getAttribute("data-squareid");
  return /^[a-h][1-8]$/.test(square || "") ? square : null;
};

export function useBoardAnnotations(gameId, enabled, ply) {
  const [marks, setMarks] = useState({ squares: [], arrows: [] });
  const origin = useRef(null);
  const clear = useCallback(() => {
    origin.current = null;
    setMarks(prev => prev.squares.length || prev.arrows.length ? { squares: [], arrows: [] } : prev);
  }, []);
  useEffect(() => { clear(); }, [gameId, enabled, ply, clear]);
  useEffect(() => {
    const cancel = event => { if (event.type === "blur" || event.button === 2) origin.current = null; };
    // The capture handler on the board receives mouseup first.
    window.addEventListener("mouseup", cancel);
    window.addEventListener("blur", cancel);
    return () => { window.removeEventListener("mouseup", cancel); window.removeEventListener("blur", cancel); };
  }, []);
  const handlers = {
    onMouseDownCapture: event => {
      if (event.button === 0) { clear(); return; }
      if (event.button !== 2 || !enabled) return;
      origin.current = squareOf(event.target);
      if (origin.current) { event.preventDefault(); event.stopPropagation(); }
    },
    onMouseUpCapture: event => {
      if (event.button !== 2 || !enabled) return;
      const from = origin.current, to = squareOf(event.target);
      origin.current = null;
      if (!from || !to) return;
      event.preventDefault();
      event.stopPropagation();
      setMarks(prev => {
        if (from === to) return { ...prev, squares: prev.squares.includes(from) ? prev.squares.filter(sq => sq !== from) : [...prev.squares, from] };
        const key = from + to;
        return { ...prev, arrows: prev.arrows.includes(key) ? prev.arrows.filter(a => a !== key) : [...prev.arrows, key] };
      });
    },
    onContextMenuCapture: event => {
      if (enabled && squareOf(event.target)) { event.preventDefault(); event.stopPropagation(); }
    }
  };
  return { ...marks, clear, handlers };
}

export function squareCenter(square, side) {
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]) - 1;
  return side === "black" ? [7.5 - file, rank + .5] : [file + .5, 7.5 - rank];
}

export function BoardAnnotations({ arrows, side }) {
  if (!arrows.length) return null;
  return <svg className="lp-board-annotations" viewBox="0 0 8 8" aria-hidden="true">
    {arrows.map(key => {
      const [x, y] = squareCenter(key.slice(0, 2), side);
      const [tx, ty] = squareCenter(key.slice(2), side);
      const distance = Math.hypot(tx - x, ty - y);
      const dx = (tx - x) / distance, dy = (ty - y) / distance;
      const bx = tx - dx * .36, by = ty - dy * .36;
      return <g key={key} data-annotation-arrow={key} fill="#e34949" opacity=".85">
        <line x1={x} y1={y} x2={bx} y2={by} stroke="#e34949" strokeWidth=".15" strokeLinecap="round" />
        <polygon points={`${tx},${ty} ${bx - dy * .21},${by + dx * .21} ${bx + dy * .21},${by - dx * .21}`} />
      </g>;
    })}
  </svg>;
}
