// EMR Monitoring API (production). Routes live in router.ts; the pure monitoring logic is bundled from
// src/features/emr/monitoring/server/handlers.ts into handlers.generated.mjs (scripts/build-emr-monitoring-handlers.mjs).
// Secrets: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY (provided by the platform). Nothing else.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { handleRequest } from "./router.ts";

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });

Deno.serve((req) => handleRequest(req, {
  async verifyUser(token) {
    // Supabase Auth verifies signature, expiry and that the token belongs to a real user (anon/service keys fail here).
    const { data, error } = await admin.auth.getUser(token);
    if (error || !data?.user?.id) return null;
    return data.user.id;
  },
  async rpc(name, args) {
    const { data, error } = await admin.rpc(name, args);
    return { data, error: error ? { code: error.code, message: error.message } : null };
  },
  log: (...a) => console.error(...a),
}));
