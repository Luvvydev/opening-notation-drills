import assert from "assert";
import { VISION_MODES, visionTargets, visionBoardSquares, createVisionQueue, recommendedVisionMode,
  newVisionScore, recordVisionSelection, recordVisionSkip, visionAccuracy, visionRushScore,
  readVisionProgress, saveVisionProgress } from "./boardVision.js";
import pack from "../data/patternPuzzles.js";

const multi = "7k/8/8/3n1p2/8/8/2BR4/K7 w - - 0 1";
const black = "k7/3r4/8/8/3N4/8/8/7K b - - 0 1";
const free = "7k/8/8/3n4/8/8/3R4/K7 w - - 0 1";

test("Board Vision accepts multiple targets and both board orientations", () => {
  assert.deepStrictEqual(visionTargets(multi, "hanging"), ["d5", "f5"]);
  assert.deepStrictEqual(visionTargets(black, "hanging"), ["d4"]);
  assert.strictEqual(visionBoardSquares(multi, "white")[0].square, "a8");
  assert.strictEqual(visionBoardSquares(black, "black")[0].square, "h1");
  assert.strictEqual(visionBoardSquares(black, "black").find(x => x.square === "d4").label, "d4, white knight");
});

test("undefended targets do not need to be capturable and kings never count", () => {
  const fen = "7k/8/8/3n4/8/8/8/K7 w - - 0 1";
  assert.deepStrictEqual(visionTargets(fen, "hanging"), []);
  assert.deepStrictEqual(visionTargets(fen, "undefended"), ["d5"]);
  assert.deepStrictEqual(visionTargets(free, "hanging"), ["d5"]);
});

test("defenders and material exchanges distinguish losing, equal and winning captures", () => {
  assert.deepStrictEqual(visionTargets("7k/8/4p3/3n4/8/8/3R4/K7 w - - 0 1", "hanging"), []);
  assert.deepStrictEqual(visionTargets("7k/8/4p3/3q4/8/8/3R4/K7 w - - 0 1", "hanging"), ["d5"]);
  assert.deepStrictEqual(visionTargets("3r3k/8/8/3r4/8/8/3R4/K7 w - - 0 1", "hanging"), []);
  assert.deepStrictEqual(visionTargets("3r3k/8/8/3r4/8/8/3R4/K2R4 w - - 0 1", "hanging"), ["d5"]);
});

test("absolute pins prevent illegal captures and recaptures but still count as geometric defense", () => {
  const pinnedAttacker = "4r2k/8/8/8/8/3p4/4B3/4K3 w - - 0 1";
  assert.deepStrictEqual(visionTargets(pinnedAttacker, "hanging"), []);
  const pinnedDefender = "4k3/8/4p3/3n4/8/8/3R4/K3R3 w - - 0 1";
  assert.deepStrictEqual(visionTargets(pinnedDefender, "hanging"), ["e6", "d5"]);
  assert.deepStrictEqual(visionTargets(pinnedDefender, "undefended"), ["e6"]);
});

test("a king cannot capture onto an attacked square, even if the attacker is pinned", () => {
  assert.deepStrictEqual(visionTargets("5k2/8/5n2/3p4/3K4/8/8/5R2 w - - 0 1", "hanging"), ["f6"]);
});

test("threat recognition evaluates the other side's direct gains rather than the mover's captures", () => {
  const fen = "7k/8/8/3r4/8/8/3N4/K7 w - - 0 1";
  assert.deepStrictEqual(visionTargets(fen, "threats"), ["d2"]);
  assert.deepStrictEqual(visionTargets(fen, "hanging"), []);
  assert.deepStrictEqual(visionTargets("K7/3R4/8/8/3n4/8/8/7k b - - 0 1", "threats"), ["d4"]);
});

test("promotion captures are handled; forcing checks, en passant and invalid positions are excluded", () => {
  assert.deepStrictEqual(visionTargets("1r5k/P7/8/8/8/8/8/7K w - - 0 1", "hanging"), ["b8"]);
  assert.deepStrictEqual(visionTargets("7k/8/8/3pP3/8/8/8/K7 w - d6 0 2", "hanging"), []);
  for (const mode of Object.keys(VISION_MODES)) {
    assert.deepStrictEqual(visionTargets("4r2k/8/8/8/8/8/8/4K3 w - - 0 1", mode), []);
    assert.deepStrictEqual(visionTargets("invalid", mode), []);
  }
});

test("queues deduplicate boards, avoid recent positions and exclude empty answers", () => {
  const data = { 500: [["first", free], ["duplicate", free.replace("0 1", "1 9")], ["second", multi], ["black", black], ["bad", "invalid"]] };
  const queue = createVisionQueue(data, "hanging", 10, () => .999, ["first"]);
  assert.deepStrictEqual(queue.map(x => x.id), ["second", "black", "first"]);
  assert(queue.every(x => x.targets.length > 0));
  assert.strictEqual(createVisionQueue(data, "hanging", 1, () => .999).length, 1);
});

test("the supplied real-game puzzle pack has ample unique multi-target and both-color positions in every mode", () => {
  for (const mode of Object.keys(VISION_MODES)) {
    const queue = createVisionQueue(pack, mode, Infinity, () => .5);
    assert(queue.length >= 1000, `${mode}: expected at least 1000 eligible positions`);
    assert(queue.filter(item => item.targets.length > 1).length >= 100);
    assert(queue.some(item => item.turn === "w") && queue.some(item => item.turn === "b"));
    assert.strictEqual(new Set(queue.map(item => item.fen.split(" ").slice(0, 2).join(" "))).size, queue.length);
    assert(queue.every(item => new Set(item.targets).size === item.targets.length));
  }
});

test("score and accuracy penalize incorrect selections and skipped targets without counting them as solved", () => {
  let score = newVisionScore();
  score = recordVisionSelection(score, true, false);
  score = recordVisionSelection(score, true, true);
  score = recordVisionSelection(score, false, false);
  score = recordVisionSelection(score, true, false);
  score = recordVisionSkip(score, 2);
  assert.deepStrictEqual(score, { correct: 3, wrong: 1, missed: 2, solved: 1, skipped: 1, streak: 0, bestStreak: 2 });
  assert.strictEqual(visionAccuracy(score), 50);
  assert.strictEqual(visionRushScore(score), 0);
  assert.strictEqual(visionAccuracy(newVisionScore()), 0);
});

test("personal bests are per user, exercise and mode; early exits cannot set rush records", () => {
  const data = new Map();
  const storage = { getItem: key => data.get(key) || null, setItem: (key, value) => data.set(key, value) };
  const score = { ...newVisionScore(), correct: 8, wrong: 2, bestStreak: 4 };
  assert.strictEqual(saveVisionProgress(null, "hanging", true, score, ["p1"], storage, false).best, 0);
  assert.strictEqual(saveVisionProgress(null, "hanging", true, score, ["p2"], storage).best, 6);
  const lower = { ...newVisionScore(), correct: 3, bestStreak: 3 };
  assert.strictEqual(saveVisionProgress(null, "hanging", true, lower, ["p3", "p2"], storage).best, 6);
  assert.deepStrictEqual(readVisionProgress(null, storage)["hanging.rush"], { best: 6, bestStreak: 4, recent: ["p3", "p2", "p1"] });
  assert.deepStrictEqual(readVisionProgress("member", storage), {});
  assert.strictEqual(saveVisionProgress("member", "threats", false, score, ["p1"], storage).best, 0);
  assert.strictEqual(readVisionProgress("member", storage)["hanging.rush"], undefined);
  assert.strictEqual(saveVisionProgress(null, "hanging", true, score, [], { getItem: () => { throw Error(); }, setItem: () => { throw Error(); } }).saved, false);
});

test("review recommendations only use measured Board Vision related categories", () => {
  assert.strictEqual(recommendedVisionMode([{ key: "hanging" }]), "threats");
  assert.strictEqual(recommendedVisionMode([{ key: "opponent" }]), "threats");
  assert.strictEqual(recommendedVisionMode([{ key: "fork" }]), null);
  assert.strictEqual(recommendedVisionMode([]), null);
});
