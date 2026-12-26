import React, { useState } from 'react';

export function getReportEvidence(game, result) {
  const id = game?.fairPlayImport?.id;
  const own = game?.searchedPlayerSide;
  if (game?.fairPlayImport?.sourceType !== 'lichess' || !/^[a-z\d]{8}$/i.test(id || '') || !['white', 'black'].includes(own) || !['1-0', '0-1', '1/2-1/2'].includes(game.result)) return null;
  const side = own === 'white' ? 'black' : 'white';
  const opponent = game.headers?.[side === 'white' ? 'White' : 'Black'];
  if (!opponent || !/^[a-z\d_-]{1,40}$/i.test(opponent)) return null;
  const evidence = result?.[side];
  const gameUrl = 'https://lichess.org/' + id;
  const lines = [
    'Player: ' + opponent,
    'Game: ' + gameUrl,
    'ChessDrills Fair Play screening: ' + (Number.isFinite(evidence?.score) ? evidence.score + '/100 (' + evidence.label + ')' : evidence?.label || 'Not available'),
  ];
  if (Number.isFinite(evidence?.usableMoves)) lines.push('Usable moves: ' + evidence.usableMoves);
  if (evidence?.basis) lines.push('Screening method: ' + (evidence.basis === 'combined' ? 'Stockfish and Maia' : 'Stockfish'));
  if (evidence?.clockEvidence) lines.push('Move timing contributed to the screening estimate.');
  (evidence?.reviewMoves || []).forEach(move => {
    lines.push('Move ' + Math.ceil(move.ply / 2) + (move.ply % 2 ? '. ' : '… ') + move.san + ' (estimated human move probability: ' + move.chance + '%) ' + gameUrl + '#' + move.ply);
  });
  lines.push('These are screening estimates, not proof of cheating. Please review the game independently.');
  return { opponent, gameUrl, text: lines.join('\n'), reportUrl: 'https://lichess.org/report?username=' + encodeURIComponent(opponent) };
}

export default function FairPlayReport({ evidence }) {
  const [copied, setCopied] = useState(false);
  if (!evidence) return null;
  return <div className="gr-fair-report">
    <p>Screening signals are not proof of cheating. Report only if you have a genuine concern.</p>
    <strong>{evidence.opponent}</strong>
    <a href={evidence.gameUrl} target="_blank" rel="noopener noreferrer">View game on Lichess</a>
    <textarea aria-label="Fair Play evidence summary" readOnly value={evidence.text} onFocus={event => event.target.select()} rows={5} />
    <div className="gr-fair-report-actions">
      <button className="gr-button gr-button-secondary" type="button" onClick={async () => {
        try { await navigator.clipboard.writeText(evidence.text); setCopied(true); } catch (_) { setCopied(false); }
      }}>{copied ? 'Copied' : 'Copy evidence'}</button>
      <a href={evidence.reportUrl} target="_blank" rel="noopener noreferrer">Report on Lichess</a>
    </div>
  </div>;
}
