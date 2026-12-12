// Backend for the PRIVATE learner-UI preview (synthetic, isolated). Runs the real generate-feedback source in-process against
// the disposable preview database (through its own PostgREST) with a stubbed model, and validates the same user JWTs the
// preview gateway issues. The gateway proxies /functions/v1/generate-feedback here.
//   ACCOUNTS=<accounts.json> REST=http://127.0.0.1:55632 PORT=55633 MODEL_DELAY_MS=2500 deno run -A ui-backend.ts <candidate-dir>
import { createHmac, timingSafeEqual } from 'node:crypto';
import { model, startHarness } from './harness.ts';

const [candidateDir] = Deno.args;
if (!candidateDir) { console.error('usage: ui-backend.ts <candidate-dir containing functions/>'); Deno.exit(2); }
const accountsPath = Deno.env.get('ACCOUNTS');
if (!accountsPath) { console.error('ACCOUNTS=<accounts.json> is required'); Deno.exit(2); }
const accounts = JSON.parse(await Deno.readTextFile(accountsPath));
const secret: string = accounts.jwt_secret;

const verify = (token: string): { id: string } | null => {
  const [h, p, s] = token.split('.');
  if (!h || !p || !s) return null;
  const good = createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url');
  if (s.length !== good.length || !timingSafeEqual(Buffer.from(s), Buffer.from(good))) return null;
  try {
    const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(p.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
    if (claims.exp && claims.exp < Date.now() / 1000) return null;
    return typeof claims.sub === 'string' ? { id: claims.sub } : null;
  } catch { return null; }
};

model.delayMs = Number(Deno.env.get('MODEL_DELAY_MS') ?? 2500); // long enough to see the "generating" state
await startHarness({
  dirs: { t: `${candidateDir.replace(/\/$/, '')}/functions` },
  port: Number(Deno.env.get('PORT') ?? 55633),
  restUrl: Deno.env.get('REST') ?? 'http://127.0.0.1:55632',
  jwtSecret: secret,
  resolveUser: verify,
});
console.log(`ui-backend on ${Deno.env.get('PORT') ?? 55633}`);
await new Promise(() => {});
