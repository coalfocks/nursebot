import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import { LEARNER_PATIENT_BANNER_CLASS, SHORT_VIEWPORT_MAX_HEIGHT_PX } from './learnerPatientBanner';
import { PLOT_STACK_MAX_PX, VIEWPORT_MARGIN_PX } from './monitoring/chartLayout';

const css = async (classes: string) =>
  (await postcss([tailwindcss({ content: [{ raw: `<div class="${classes}"></div>` }], corePlugins: { preflight: false }, theme: { extend: {} } })])
    .process('@tailwind utilities;', { from: undefined })).css.replace(/\s+/g, ' ');

describe('learner patient banner on short viewports', () => {
  it('uses the monitor small-stack threshold (stack max + 34 px bar)', () => {
    expect(SHORT_VIEWPORT_MAX_HEIGHT_PX).toBe(PLOT_STACK_MAX_PX + VIEWPORT_MARGIN_PX);
  });
  it('is sticky at normal heights and scrolls away (position: static) at or below the threshold', async () => {
    const classes = LEARNER_PATIENT_BANNER_CLASS.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(['sticky', 'top-0', 'z-20']));
    expect(classes).toContain(`[@media(max-height:${SHORT_VIEWPORT_MAX_HEIGHT_PX}px)]:static`);
    const out = await css(LEARNER_PATIENT_BANNER_CLASS);
    const sticky = out.indexOf('position: sticky');
    const media = out.search(new RegExp(`@media ?\\(max-height: ?${SHORT_VIEWPORT_MAX_HEIGHT_PX}px\\)`));
    expect(sticky).toBeGreaterThanOrEqual(0);
    expect(media).toBeGreaterThan(sticky); // the short-height override comes after (wins over) the sticky rule
    expect(out.slice(media)).toMatch(/position: static/);
    // only the height query: width-only short screens are not affected
    expect(out).not.toMatch(/@media ?\(max-width/);
  });
  it('the learner EMR page uses it for the patient banner (admin layout unchanged)', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../pages/EmrDashboard.tsx'), 'utf8');
    expect(src).toMatch(/data-testid="emr-patient-header"\s+className=\{showAdminLayout \? 'bg-card border-b border-border p-6' : LEARNER_PATIENT_BANNER_CLASS\}/);
  });
});
