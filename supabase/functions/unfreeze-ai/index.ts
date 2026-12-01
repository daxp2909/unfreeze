// Unfreeze AI proxy (Supabase Edge Function). DRAFT: review before deploying.
//
// Why this exists: the browser only holds the publishable key, so this function
// is the only place the model-provider key lives. It limits what a caller can ask
// for: an allow-listed model, bounded message sizes, a capped output length, and
// a per-client request rate.
//
// Provider: Groq (matches the live project, which already stores GROQ_API_KEY).
// The live function on project fvovdlkknnvjxktccdfa is a simpler version of this
// file. Replace it only after testing this one against the live project.
//   - ALLOWED_ORIGINS is a comma-separated list of the site(s) serving index.html.
//   - SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase at runtime.

import { createClient } from "npm:@supabase/supabase-js@2";

const MODEL_ALLOWLIST = new Set([
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
  "qwen/qwen3.8-27b",
]);

const MAX_BODY_BYTES = 14 * 1024 * 1024; // covers one compressed page photo (about 10 MB raw)
const MAX_TEXT_CHARS = 60_000;           // app-side limit is 45,000 characters
const MAX_IMAGE_DATA_URL_CHARS = 13_000_000;
const MAX_OUTPUT_TOKENS = 2_000;
const RATE_LIMIT_PER_MINUTE = 20;

const LLM_API_URL = "https://api.groq.com/openai/v1/chat/completions";
const LLM_API_KEY = Deno.env.get("GROQ_API_KEY") ?? "";
const ALLOWED_ORIGINS = (Deno.env.get("ALLOWED_ORIGINS") ?? "")
  .split(",")
  .map(s => s.trim())
  .filter(Boolean);

const admin = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
);

function corsHeaders(origin: string | null): Record<string, string> {
  const allowed = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0] ?? "null";
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function fail(status: number, code: string, message: string, origin: string | null) {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders(origin) },
  });
}

function clientKey(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for") ?? "";
  return "ip:" + (fwd.split(",")[0].trim() || "unknown");
}

// Returns an error message when the message list is outside the limits, otherwise null.
function validateMessages(messages: unknown): string | null {
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 4) {
    return "messages must be an array of 1 to 4 items";
  }
  for (const m of messages) {
    if (!m || typeof m !== "object") return "each message must be an object";
    const content = (m as { content: unknown }).content;
    if (typeof content === "string") {
      if (content.length > MAX_TEXT_CHARS) return "message text is too long";
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (part?.type === "text" && typeof part.text === "string") {
          if (part.text.length > MAX_TEXT_CHARS) return "message text is too long";
        } else if (part?.type === "image_url") {
          const url = part.image_url?.url;
          if (typeof url !== "string" || !url.startsWith("data:image/")) return "image must be a data URL";
          if (url.length > MAX_IMAGE_DATA_URL_CHARS) return "image is too large";
        } else {
          return "unsupported content part";
        }
      }
    } else {
      return "message content must be a string or an array";
    }
  }
  return null;
}

Deno.serve(async req => {
  const origin = req.headers.get("origin");

  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });
  if (req.method !== "POST") return fail(405, "method_not_allowed", "POST only", origin);
  if (ALLOWED_ORIGINS.length && (!origin || !ALLOWED_ORIGINS.includes(origin))) {
    return fail(403, "origin_not_allowed", "This site is not allowed to use the service.", origin);
  }
  if (!LLM_API_KEY) return fail(500, "not_configured", "GROQ_API_KEY is not set.", origin);

  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return fail(413, "payload_too_large", "Request is too large.", origin);

  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return fail(413, "payload_too_large", "Request is too large.", origin);

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw);
  } catch {
    return fail(400, "bad_json", "Body must be JSON.", origin);
  }

  const model = String(body.model ?? "");
  if (!MODEL_ALLOWLIST.has(model)) return fail(400, "model_not_allowed", `Model ${model} is not available.`, origin);

  const problem = validateMessages(body.messages);
  if (problem) return fail(400, "invalid_messages", problem, origin);

  const allowed = await admin.rpc("consume_rate_limit", {
    p_key: clientKey(req),
    p_max: RATE_LIMIT_PER_MINUTE,
    p_window_seconds: 60,
  });
  if (allowed.error) return fail(503, "rate_limit_unavailable", "Please try again shortly.", origin);
  if (allowed.data !== true) return fail(429, "rate_limited", "Too many requests. Wait a minute and retry.", origin);

  // Forward only the fields we understand. Everything else from the browser is dropped.
  const forward: Record<string, unknown> = {
    model,
    messages: body.messages,
    temperature: Math.min(Math.max(Number(body.temperature ?? 0), 0), 0.5),
    max_tokens: MAX_OUTPUT_TOKENS,
  };
  if (body.response_format && (body.response_format as { type?: string }).type === "json_object") {
    forward.response_format = { type: "json_object" };
  }

  const upstream = await fetch(LLM_API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${LLM_API_KEY}` },
    body: JSON.stringify(forward),
  });

  const text = await upstream.text();
  return new Response(text, {
    status: upstream.status,
    headers: { "Content-Type": "application/json", ...corsHeaders(origin) },
  });
});
