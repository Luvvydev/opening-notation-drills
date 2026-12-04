export const OPENING_PUZZLE_TAGS = {
  london: ["Queens_Pawn_Game_London_System"],
  sicilian: ["Sicilian_Defense", "Sicilian_Defense_Closed", "Sicilian_Defense_Dragon_Variation"],
  ruy: ["Ruy_Lopez"],
  friedliver: ["Italian_Game_Two_Knights_Defense_Fried_Liver_Attack", "Italian_Game"],
  stafford: ["Petrov_Defense_Stafford_Gambit", "Petrov_Defense"],
  carokann: ["Caro_Kann_Defense"],
  qga: ["Queens_Gambit_Accepted"],
  qgd: ["Queens_Gambit_Declined"],
  italian: ["Italian_Game"],
  kingsindian: ["Indian_Defense_Kings_Indian_Variation", "Kings_Indian_Defense"],
  french: ["French_Defense"],
  englund: ["Englund_Gambit"],
  english: ["English_Opening"],
  scotchgame: ["Scotch_Game"],
  vienna: ["Vienna_Game", "Vienna_Gambit"],
  viennaCounter: ["Vienna_Game", "Vienna_Gambit"],
  rousseauGambit: ["Italian_Game_Rousseau_Gambit", "Italian_Game"],
  bishopsOpening: ["Bishops_Opening"],
  kingsgambit: ["Kings_Gambit"],
  danishGambit: ["Danish_Gambit"],
  petrov: ["Petrov_Defense"],
  scandinavian: ["Scandinavian_Defense"],
  vantKruijs: ["Vant_Kruijs_Opening"]
};

export function getOpeningPuzzleTagHints(openingKey) {
  return OPENING_PUZZLE_TAGS[openingKey] || [];
}
