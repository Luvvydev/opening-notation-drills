import React from 'react';
import { render } from '@testing-library/react';
import FairPlayReport, { getReportEvidence } from './FairPlayReport';
const game = { result: '1-0', searchedPlayerSide: 'white', headers: { White: 'Own', Black: 'Other' }, fairPlayImport: { sourceType: 'lichess', id: 'abcd1234' } };
test('report identifies the actual opposite player and game, and only states measured evidence', () => {
  const evidence = getReportEvidence(game, { white: { score: 5 }, black: { score: 40, label: 'Worth reviewing', usableMoves: 22, reviewMoves: [{ ply: 4, san: 'Nf6', chance: 4 }] } });
  expect(evidence.opponent).toBe('Other');
  expect(evidence.text).toContain('40/100');
  expect(evidence.text).toContain('https://lichess.org/abcd1234#4');
  expect(evidence.text).toContain('not proof');
  expect(evidence.text).not.toContain('5/100');
  const ui = render(<FairPlayReport evidence={evidence} />);
  expect(ui.getByRole('link', { name: 'Report on Lichess' }).href).toContain('https://lichess.org/report');
  expect(ui.getByRole('textbox').value).toBe(evidence.text);
});
test('cannot report unknown, active, or non-Lichess game', () => {
  expect(getReportEvidence({ ...game, result: '*' })).toBeNull();
  expect(getReportEvidence({ ...game, searchedPlayerSide: undefined })).toBeNull();
  expect(getReportEvidence({ ...game, fairPlayImport: { sourceType: 'chesscom', id: 'abcd1234' } })).toBeNull();
  expect(getReportEvidence({ ...game, searchedPlayerSide: 'black' }).opponent).toBe('Own');
});
