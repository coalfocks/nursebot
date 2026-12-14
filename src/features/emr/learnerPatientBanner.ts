// Learner EMR patient banner (name, MRN, allergies) above the chart tabs. Presentation only.
//
// At normal heights it is sticky at the top of the scrolling chart column. On a SHORT viewport (<= 524 CSS px tall, e.g.
// 1280x720 at 150-300% browser zoom; 731x411 at 175%) a sticky banner takes a large share of the little chart area and
// covers the tab strip and the monitor's Full screen button after scrolling, so mouse clicks land on the banner. There it
// scrolls away with the page instead. 524 px is where the learner monitor's plot stack starts shrinking below its full
// height (PLOT_STACK_MAX_PX 490 + the 34 px monitor bar), i.e. the existing small-stack threshold.
export const SHORT_VIEWPORT_MAX_HEIGHT_PX = 524;

// Kept as one literal so Tailwind's content scan sees the arbitrary media variant.
export const LEARNER_PATIENT_BANNER_CLASS =
  'sticky top-0 z-20 [@media(max-height:524px)]:static border-b border-slate-950/40 bg-[hsl(var(--banner))] px-4 py-3 text-white shadow-md sm:px-6';
