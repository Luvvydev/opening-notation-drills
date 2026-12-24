// Run from the project root whenever the CC0 puzzle pack or vision rules change.
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
async function loadModule(relative) {
  const content = fs.readFileSync(path.join(root, relative), "utf8");
  return import("data:text/javascript;base64," + Buffer.from(content).toString("base64"));
}
async function main() {
  const { default: pack } = await loadModule("src/data/patternPuzzles.js");
  const { visionTargets, VISION_MODES } = await loadModule("src/training/boardVision.js");
  const evidence = Object.create(null);
  const identities = new Set();
  for (const rows of Object.values(pack)) {
    for (const [id, fen] of rows) {
      const canonical = fen.split(" ").slice(0, 2).join(" ");
      if (identities.has(canonical)) continue;
      identities.add(canonical);
      if (Object.hasOwn(evidence, id)) throw new Error("Duplicate puzzle ID: " + id);
      const targets = Object.fromEntries(Object.keys(VISION_MODES)
        .map(mode => [mode, visionTargets(fen, mode).sort()])
        .filter(([, squares]) => squares.length));
      if (Object.keys(targets).length) evidence[id] = { canonical, targets };
    }
  }
  const output = path.join(root, "functions/visionEvidence.json");
  fs.writeFileSync(output, JSON.stringify(evidence) + "\n");
  console.log("Verified position entries:", Object.keys(evidence).length);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
