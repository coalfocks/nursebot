import { expect, it } from 'vitest';
import { imagingOrderMatchesStudy } from './imagingOrderMatch';
const film = 'Portable AP chest — right subclavian CVC position and postplacement complication assessment; result pending';
it.each(['Portable AP chest radiograph for new respiratory symptoms after right subclavian central line placement.', 'CXR for concern for pneumothorax'])('matches generic X-ray using chest instructions: %s', instructions => {
  expect(imagingOrderMatchesStudy('X-ray', film, instructions)).toBe(true);
});
it.each([['X-ray',''], ['X-ray','Left wrist pain'], ['Wrist X-ray','chest symptoms also noted'], ['CT chest',''], ['X-ray','check line position'], ['Left femur X-ray','Chest pain also noted']])('never reveals chest film for %s / %s', (name,instructions) => {
  expect(imagingOrderMatchesStudy(name, film, instructions)).toBe(false);
});
it('accepts explicitly named portable chest orders', () => {
  expect(imagingOrderMatchesStudy('STAT portable chest X-ray',film)).toBe(true);
});
