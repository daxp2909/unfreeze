const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { loadApp } = require("./load-app");

const app = loadApp();
const run = code => vm.runInContext(code, app);
// Values from the VM context come from another realm; round-trip through JSON so deepEqual compares plain data.
const runJson = code => JSON.parse(JSON.stringify(run(code)));

test("golden specimens keep their verdicts after release gates", () => {
  const result = run(`GOLDEN_SAMPLES.map(s => ({ id: s.id, before: s.verdict, after: enforceReleaseGates(s, s.raw_text).verdict }))`);
  for (const r of result) assert.equal(r.after, r.before, `specimen ${r.id} changed verdict`);
});

test("bill with an action requirement and an unsubscribe footer is not 'no action'", () => {
  const bill =
    "ACME UTILITY | ACCOUNT NOTICE\nAmount due: $142.00 by March 3, 2027. Payment must be received no later than March 3, 2027 to avoid a late fee.\nTo stop marketing emails, unsubscribe at acme.com/unsubscribe.";
  const out = run(`analyzeOfflineFallback(${JSON.stringify(bill)})`);
  assert.equal(out.verdict, "ACTION_NEEDED");
});

test("cleanCopy keeps phone numbers, dates and hyphenated identifiers intact", () => {
  assert.equal(run(`cleanCopy("Call 800-555-0194")`), "Call 800-555-0194");
  assert.equal(run(`cleanCopy("Renew by 2026-12-10")`), "Renew by 2026-12-10");
  assert.equal(run(`cleanCopy("Visit my-site.gov")`), "Visit my-site.gov");
});

test("cleanCopy still removes dash punctuation from prose", () => {
  assert.equal(run(`cleanCopy("Pay now — it is due")`), "Pay now, it is due");
  assert.equal(run(`cleanCopy("A well-known rule")`), "A well known rule");
});

test("an unverified quote cannot support a 'no action' verdict", () => {
  const out = run(`enforceReleaseGates(
    { verdict: "NO_ACTION_APPARENT", verdict_rationale: { why: "x", exact_quote: "This sentence is not in the source at all." }, manageable_steps: [] },
    "Your balance is $50.00 due on the 5th of each month, pay by mail."
  )`);
  assert.equal(out.verdict_rationale._quote_verified, false);
  assert.equal(out.verdict, "UNCLEAR");
});

test("verified quote keeps a 'no action' verdict", () => {
  const raw = "THIS IS NOT A BILL. DO NOT SEND PAYMENT. Nothing else is required.";
  const out = run(`enforceReleaseGates(
    { verdict: "NO_ACTION_APPARENT", verdict_rationale: { why: "x", exact_quote: "THIS IS NOT A BILL. DO NOT SEND PAYMENT." }, manageable_steps: [] },
    ${JSON.stringify(raw)}
  )`);
  assert.equal(out.verdict, "NO_ACTION_APPARENT");
});

test("parseJsonSafe extracts the first JSON object from surrounding prose", () => {
  const out = run(`parseJsonSafe('Here you go: {"a": {"b": 1}} thanks, hope it helps {not json}')`);
  assert.deepEqual(JSON.parse(JSON.stringify(out)), { a: { b: 1 } });
});

test("parseJsonSafe rejects text with no JSON object", () => {
  assert.throws(() => run(`parseJsonSafe("no json here")`));
});

test("malformed AI fields are coerced to safe types", () => {
  const out = runJson(`enforceReleaseGates({
    verdict: "ACTION_NEEDED",
    verdict_rationale: { why: "x", exact_quote: 42 },
    dates: ["not an object", null, { date_text: "Dec 10, 2026", exact_quote: ["bad"] }],
    sender_expectations: "oops",
    manageable_steps: [{ instruction: "Do it", blockers: "none" }]
  }, "Some text that is long enough to pass the length gate here.")`);
  assert.equal(out.verdict_rationale.exact_quote, null);
  assert.ok(out.dates.every(d => d && typeof d === "object" && !Array.isArray(d)));
  assert.equal(out.dates.length, 1);
  assert.deepEqual(out.sender_expectations, []);
  assert.ok(Array.isArray(out.manageable_steps[0].blockers));
});

test("reference codes are long, unambiguous and not Math.random based", () => {
  const code = run(`makeResumeCode()`);
  assert.match(code, /^UF[0-9A-HJ-NP-Z]{10}$/);
  const codes = new Set(Array.from({ length: 200 }, () => run(`makeResumeCode()`)));
  assert.equal(codes.size, 200);
});

test("saved reference records expire after 24 hours", () => {
  const created = Date.parse("2026-11-30T12:00:00Z");
  const rec = { created_at: new Date(created).toISOString(), expires_at: new Date(created + 24 * 3600e3).toISOString() };
  assert.equal(run(`isRecordLive(${JSON.stringify(rec)}, ${created + 3600e3})`), true);
  assert.equal(run(`isRecordLive(${JSON.stringify(rec)}, ${created + 25 * 3600e3})`), false);
  assert.equal(run(`isRecordLive(null, ${created})`), false);
});

test("offline fallback is marked as an estimate", () => {
  const out = run(`analyzeOfflineFallback("Please call our office about your account balance today.")`);
  assert.equal(out.is_offline_estimate, true);
});
