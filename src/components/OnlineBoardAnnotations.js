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

// Annotation geometry depends only on the selected squares, never on pieces
// or legal moves. Knight-distance arrows take the longer leg first.
export function annotationArrowGeometry(from, to, side) {
  const start = squareCenter(from, side), tip = squareCenter(to, side);
  const dx = tip[0] - start[0], dy = tip[1] - start[1];
  if (!dx && !dy) return null;
  const knight = Math.abs(dx * dy) === 2 && Math.abs(dx) + Math.abs(dy) === 3;
  const bend = knight ? (Math.abs(dx) === 2 ? [tip[0], start[1]] : [start[0], tip[1]]) : null;
  const unit = (a, b) => {
    const distance = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return [(b[0] - a[0]) / distance, (b[1] - a[1]) / distance];
  };
  const [sx, sy] = unit(start, bend || tip);
  const [hx, hy] = unit(bend || start, tip);
  const base = [tip[0] - hx * .43, tip[1] - hy * .43];
  const shaft = [[start[0] + sx * .24, start[1] + sy * .24], ...(bend ? [bend] : []), base];
  const head = [tip, [base[0] - hy * .25, base[1] + hx * .25], [base[0] + hy * .25, base[1] - hx * .25]];
  return { shaft, head };
}

export function BoardAnnotations({ arrows, side }) {
  if (!arrows.length) return null;
  return <svg className="lp-board-annotations" viewBox="0 0 8 8" aria-hidden="true">
    {arrows.map(key => {
      const geometry = annotationArrowGeometry(key.slice(0, 2), key.slice(2), side);
      if (!geometry) return null;
      const points = vertices => vertices.map(point => point.join(",")).join(" ");
      return <g key={key} data-annotation-arrow={key} fill="#f2b536" opacity=".78">
        <polyline points={points(geometry.shaft)} fill="none" stroke="#f2b536" strokeWidth=".21" strokeLinecap="butt" strokeLinejoin="miter" />
        <polygon points={points(geometry.head)} />
      </g>;
    })}
  </svg>;
}
