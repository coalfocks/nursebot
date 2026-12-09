import { describe, expect, it } from 'vitest';
import { isCelsiusTemperature, normalizeTemperatureC, normalizeTemperatureF } from './temperature';

describe('temperature normalization', () => {
  it('treats low values as Celsius', () => {
    expect(isCelsiusTemperature(37)).toBe(true);
    expect(normalizeTemperatureF(37)).toBe(98.6);
    expect(normalizeTemperatureC(37)).toBe(37);
  });

  it('treats high values as Fahrenheit', () => {
    expect(isCelsiusTemperature(98.6)).toBe(false);
    expect(normalizeTemperatureF(98.6)).toBe(98.6);
    expect(normalizeTemperatureC(98.6)).toBe(37);
  });

  it('normalizes a fever written in Celsius', () => {
    expect(normalizeTemperatureF(38.9)).toBe(102);
    expect(normalizeTemperatureC(38.9)).toBe(38.9);
  });

  it('returns undefined for missing or invalid values', () => {
    expect(normalizeTemperatureF(undefined)).toBeUndefined();
    expect(normalizeTemperatureF(null)).toBeUndefined();
    expect(normalizeTemperatureF(0)).toBeUndefined();
    expect(normalizeTemperatureF(Number.NaN)).toBeUndefined();
    expect(normalizeTemperatureC(undefined)).toBeUndefined();
  });

  it('does not re-scale values already in the Fahrenheit range', () => {
    expect(normalizeTemperatureF(102.1)).toBe(102.1);
    expect(normalizeTemperatureF(80)).toBe(80);
  });
});
