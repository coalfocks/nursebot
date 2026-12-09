// Temperature unit normalization.
//
// `vital_signs.temperature` has historically been written in both Fahrenheit
// (98.6) and Celsius (37) by different authoring paths. Display code assumed
// Fahrenheit, so Celsius rows rendered as e.g. 2.8°C. Normalize on read instead
// of trusting the stored unit.

const CELSIUS_MAX = 50; // anything below this is a plausible °C reading
const FAHRENHEIT_MIN = 80; // anything at/above this is a plausible °F reading

export const isCelsiusTemperature = (value: number | null | undefined): boolean =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 && value < CELSIUS_MAX;

export const isFahrenheitTemperature = (value: number | null | undefined): boolean =>
  typeof value === 'number' && Number.isFinite(value) && value >= FAHRENHEIT_MIN;

/** Return the value in °F regardless of the unit it was stored in. */
export const normalizeTemperatureF = (value: number | null | undefined): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  if (isCelsiusTemperature(value)) return Number(((value * 9) / 5 + 32).toFixed(1));
  return value;
};

/** Return the value in °C regardless of the unit it was stored in. */
export const normalizeTemperatureC = (value: number | null | undefined): number | undefined => {
  const f = normalizeTemperatureF(value);
  if (f === undefined) return undefined;
  return Number((((f - 32) * 5) / 9).toFixed(1));
};
