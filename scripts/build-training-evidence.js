// Rebuild from the shipped course catalog and CC0 puzzle pack, never client claims.
// Uses the existing CRA Babel toolchain and chess.js; no Functions dependency changes.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const babel = require("@babel/core");
const { Chess } = require("chess.js");
const root = path.resolve(__dirname, "..");
const modules = new Map();
function load(relative) {
  const file = path.resolve(root, relative);
  if (modules.has(file)) return modules.get(file).exports;
  const mod = { exports: {} };
  modules.set(file, mod);
  const code = babel.transformSync(fs.readFileSync(file, "utf8"), {
    babelrc: false, configFile: false, plugins: [require("@babel/plugin-transform-modules-commonjs")]
  }).code;
  const localRequire = name => {
    if (!name.startsWith("./") && !name.startsWith("../")) throw new Error("Unexpected catalog import: " + name);
    return load(path.resolve(path.dirname(file), name + ".js"));
  };
  new Function("require", "module", "exports", code)(localRequire, mod, mod.exports);
  return mod.exports;
}
const uci = m => m.from + m.to + (m.promotion || "");
const move = value => ({ from: value.slice(0, 2), to: value.slice(2, 4), promotion: value[4] });
const canonical = fen => fen.split(" ").slice(0, 2).join(" ");
const hash = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const openings = {};
for (const set of load("src/openings/openingCatalog.js").OPENING_CATALOG) {
  const lines = {};
  // All current courses permit free Learn mode; fail closed for new restricted catalogs.
  if (set.access !== "free" || set.earlyAccessUntil) continue;
  const seen = new Set();
  openingLine: for (const line of set.lines) {
    if (seen.has(line.id)) continue;
    seen.add(line.id);
    const game = new Chess();
    if (line.startFen && line.startFen !== "start" && !game.load(line.startFen)) {
      console.warn("Excluded invalid opening FEN:", set.key, line.id);
      continue;
    }
    const start = game.fen().split(" ").slice(0, 4).join(" ");
    const played = [];
    let playerMoves = 0;
    for (const san of line.moves) {
      if (game.turn() === set.playerColor) playerMoves++;
      const result = game.move(san);
      if (!result) {
        console.warn("Excluded invalid opening move:", set.key, line.id, san);
        continue openingLine;
      }
      played.push(uci(result));
    }
    if (!playerMoves || played.length > 128) continue;
    lines[line.id] = [ "opening:" + hash([start, set.playerColor, played]), played ];
  }
  openings[set.key] = lines;
}
const patterns = {};
for (const rows of Object.values(load("src/data/patternPuzzles.js").default)) {
  for (const [id, fen, raw] of rows) {
    const game = new Chess(fen);
    const line = raw.split(" ");
    if (!game.move(move(line.shift()))) throw new Error("Invalid pattern start " + id);
    const identity = canonical(game.fen());
    const actual = [];
    const solutions = [];
    for (let index = 0; index < line.length; index++) {
      // PatternTraining accepts alternate immediate mates. Verify those too.
      if (index % 2 === 0) {
        for (const candidate of game.moves({ verbose: true })) {
          if (!candidate.san.endsWith("#")) continue;
          solutions.push([...actual, uci(candidate)]);
        }
      }
      const applied = game.move(move(line[index]));
      if (!applied) throw new Error("Invalid pattern line " + id);
      if (index % 2 === 0) actual.push(uci(applied));
    }
    solutions.push(actual);
    const entry = [identity, [...new Map(solutions.map(solution => [solution.join(" "), solution])).values()]];
    if (Object.hasOwn(patterns, id) && JSON.stringify(patterns[id]) !== JSON.stringify(entry)) throw new Error("Duplicate pattern ID " + id);
    patterns[id] = entry;
  }
}
const output = path.join(root, "functions/trainingEvidence.json");
fs.writeFileSync(output, JSON.stringify({ openings, patterns }) + "\n");
console.log("Opening lines:", Object.values(openings).reduce((n, lines) => n + Object.keys(lines).length, 0), "Patterns:", Object.keys(patterns).length);
