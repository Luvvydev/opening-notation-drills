import React, { useLayoutEffect, useRef, useState } from "react";
import Chessboard from "chessboardjsx";
import { BOARD_THEMES, PIECE_THEMES, getPublicBoardAppearance } from "../theme/boardThemes";
import { readBoardPreviewSettings } from "../theme/useBoardPreviewSettings";

// The example knight fork used by the original static preview.
const FEN = "3k3r/5N1p/8/8/8/8/P7/4K3 b - - 0 1";
const CHECKMATE_FEN = "6k1/5pQ1/5K1p/8/8/8/8/8 b - - 0 1";
const targetStyle = { backgroundColor: "rgba(244,197,66,.4)", boxShadow: "inset 0 0 0 2px #f4c542" };

export default function TrainingPatternPreview({ id, settings, variant }) {
  const frame = useRef(null);
  const [width, setWidth] = useState(0);
  const appearance = settings ? getPublicBoardAppearance(settings) : readBoardPreviewSettings();
  useLayoutEffect(() => {
    const measure = () => {
      if (frame.current) setWidth(Math.floor(frame.current.clientWidth / 8) * 8 || 96);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (observer && frame.current) observer.observe(frame.current);
    window.addEventListener("resize", measure);
    return () => { if (observer) observer.disconnect(); window.removeEventListener("resize", measure); };
  }, []);
  return <span className="training-pattern-preview" ref={frame} aria-hidden="true" style={{ display: "block", width: "100%", aspectRatio: "1", overflow: "hidden", borderRadius: 5, pointerEvents: "none" }}>
    {width > 0 && <span style={{ display: "block", position: "relative", width, margin: "0 auto" }}>
      <Chessboard id={id} width={width} position={variant === "checkmate" ? CHECKMATE_FEN : FEN} orientation="white" showNotation={false}
        {...BOARD_THEMES[appearance.boardTheme]} pieceTheme={PIECE_THEMES[appearance.pieceTheme] || undefined}
        squareStyles={variant === "checkmate" ? { g7: targetStyle, g8: targetStyle } : { d8: targetStyle, h8: targetStyle }} transitionDuration={0} draggable={false} arePiecesDraggable={false} />
      {variant !== "checkmate" && <svg viewBox="0 0 8 8" aria-hidden="true" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
        <path d="M5.5 1.5H3.5V.7 M5.5 1.5H7.5V.7" fill="none" stroke="#f4c542" strokeWidth=".14" strokeLinejoin="round" opacity=".85" />
        <path d="M3.5 .46l-.24 .35h.48z M7.5 .46l-.24 .35h.48z" fill="#f4c542" opacity=".85" />
      </svg>}
    </span>}
  </span>;
}
