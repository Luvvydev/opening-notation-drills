export const BOARD_THEMES = {
  chesscom: {
    lightSquareStyle: { backgroundColor: "#EEEED2" },
    darkSquareStyle: { backgroundColor: "#769656" }
  },
  lichess: {
    lightSquareStyle: { backgroundColor: "#f0d9b5" },
    darkSquareStyle: { backgroundColor: "#b58863" }
  },
  darkblue: {
    lightSquareStyle: { backgroundColor: "#aad3df" },
    darkSquareStyle: { backgroundColor: "#3a6ea5" }
  }
  ,purpleblack: {
    lightSquareStyle: { backgroundColor: "#B7B1FF" },
    darkSquareStyle: { backgroundColor: "#3A2C6E" }
  }
};

export const DEFAULT_THEME = "chesscom";

export const PIECE_THEMES = {
  default: null,
  wikipedia: "https://unpkg.com/chessboardjsx@1.3.0/dist/img/chesspieces/wikipedia/{piece}.png",
  alpha: "https://unpkg.com/chessboardjsx@1.3.0/dist/img/chesspieces/alpha/{piece}.png",
  highcontrast: "https://unpkg.com/chessboardjsx@1.3.0/dist/img/chesspieces/alpha/{piece}.png"
};

export function getPublicBoardAppearance(settings, fallback) {
  const hasTheme = (themes, value) => typeof value === "string" && Object.prototype.hasOwnProperty.call(themes, value);
  const pickTheme = (themes, saved, previous, defaultValue) => {
    if (hasTheme(themes, saved)) return saved;
    return hasTheme(themes, previous) ? previous : defaultValue;
  };

  return {
    boardTheme: pickTheme(BOARD_THEMES, settings?.boardTheme, fallback?.boardTheme, DEFAULT_THEME),
    pieceTheme: pickTheme(PIECE_THEMES, settings?.pieceTheme, fallback?.pieceTheme, "default")
  };
}
