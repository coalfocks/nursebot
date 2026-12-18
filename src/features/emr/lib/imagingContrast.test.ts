import { describe, expect, it } from 'vitest';
import { inferContrast, contrastSubtitle } from './imagingContrast';

describe('imaging protocol', () => {
  it.each([
    ['CT (Without Contrast)', 'without'], ['MRI (Without Contrast)', 'without'],
    ['CT (With Contrast)', 'with'], ['MRI (With Contrast)', 'with'],
    ['CT without IV contrast', 'without'], ['MRI with intravenous contrast', 'with'],
    ['CT non-contrast', 'without'], ['Noncontrast CT', 'without'],
    ['MRI no contrast', 'without'], ['CT without fracture', null],
    ['CT', null], ['CT with concern for contrast reaction', null],
    ['MRI with and without contrast', null], ['CT without and with contrast', null],
    ['CT with oral contrast without IV contrast', null],
  ])('%s', (title, expected) => expect(inferContrast(title)).toBe(expected));

  it('does not contradict or duplicate an explicit title on saved studies', () => {
    expect(contrastSubtitle('CT (Without Contrast)', 'with')).toBeNull();
    expect(contrastSubtitle('CT (With Contrast)', 'without')).toBeNull();
    expect(contrastSubtitle('MRI with and without contrast', 'with')).toBeNull();
    expect(contrastSubtitle('CT (Without Contrast)', 'without')).toBeNull();
  });

  it('keeps structured details for generic titles', () => {
    expect(contrastSubtitle('CT head', 'without')).toBe('Without contrast');
    expect(contrastSubtitle('MRI', 'with')).toBe('With contrast');
    expect(contrastSubtitle('CT', null)).toBeNull();
  });
});
