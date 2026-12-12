// Prints the synthetic monitoring fixture configs as JSON (used by the preview seed). Bundled with esbuild, not shipped.
import { FIXTURE_CONFIGS } from '../../src/monitoring-preview/fixtures';
console.log(JSON.stringify(FIXTURE_CONFIGS));
