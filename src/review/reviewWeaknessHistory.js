import { isTrainingAccount } from '../training/trainingAccounts';
import { buildThreatSession } from './threatTraining';
import { saveWeaknessHistory } from './weaknessInsights';

// Only completed analyses of linked, provider-imported games can affect this
// private history. A pasted PGN or a review of someone else's game is not evidence.
export function recordReviewedWeakness(storage, uid, accounts, gameData) {
  const identity = gameData?.trainingAccount;
  const source = gameData?.weaknessGame;
  if (!uid || !identity || !source || source.sourceType !== identity.source ||
      !isTrainingAccount(accounts, identity.source, identity.username) ||
      !['white', 'black'].includes(identity.side) ||
      source[identity.side]?.name?.trim().toLowerCase() !== identity.username.trim().toLowerCase() ||
      typeof source.id !== 'string' || !source.id ||
      !Number.isFinite(source.playedAt) || source.playedAt <= 0 ||
      typeof source.speedClass !== 'string' || !source.speedClass ||
      typeof source.isRated !== 'boolean') return false;

  const ownMoves = (gameData.moves || []).filter(move => move.color === (identity.side === 'white' ? 'w' : 'b'));
  if (!ownMoves.length || !ownMoves.every(move => move.evaluationBefore?.lines?.length &&
      move.evaluationAfter?.lines?.length && typeof move.classification === 'string')) return false;

  // Use the linked player's side even if the viewer has flipped the board.
  const { gameResults } = buildThreatSession([{ sourceGame: source, gameData: { ...gameData, orientation: identity.side } }]);
  return saveWeaknessHistory(storage, uid, identity.source, identity.username, gameResults) === true;
}
