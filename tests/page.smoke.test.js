// Browser-level smoke test: loads index.html in jsdom and runs the main user flows.
// Needs the dev dependency: npm install (jsdom). Skipped when jsdom is not installed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

let JSDOM, VirtualConsole;
try {
  ({ JSDOM, VirtualConsole } = require("jsdom"));
} catch (_) {
  JSDOM = null;
}

const INDEX = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const tick = (ms = 50) => new Promise(r => setTimeout(r, ms));

test("page flows: offline analysis, reference code save/resume, expiry, Escape", { skip: !JSDOM && "jsdom not installed" }, async () => {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", e => errors.push(String(e.message || e)));
  const alerts = [];
  const dom = new JSDOM(INDEX, {
    runScripts: "dangerously",
    pretendToBeVisual: true,
    url: "https://example.test/",
    virtualConsole: vc,
    beforeParse(w) {
      w.alert = m => alerts.push(m);
      w.HTMLElement.prototype.scrollIntoView = () => {};
    }
  });
  const w = dom.window;
  const d = w.document;
  await tick(100);

  // Offline analysis of an action-required bill with an unsubscribe footer.
  d.getElementById("customInputText").value =
    "ACME UTILITY | ACCOUNT NOTICE\nAmount due: $142.00 by March 3, 2027. Payment must be received no later than March 3, 2027 to avoid a late fee.\nTo stop marketing emails, unsubscribe at acme.com/unsubscribe.";
  d.getElementById("analyzeBtn").click();
  await tick();
  assert.ok(d.querySelector(".stamp").className.includes("stamp-ACTION_NEEDED"));
  const notice = d.getElementById("gentleNotice");
  assert.ok(notice.classList.contains("active") && /offline estimate/i.test(notice.textContent));

  // Save a reference code, then resume it.
  d.getElementById("saveCodeBtn").click();
  await tick();
  const code = (alerts.at(-1).match(/Code: (UF\w+)/) || [])[1];
  assert.match(code, /^UF[23456789A-HJ-NP-Z]{10}$/);
  const stored = JSON.parse(w.localStorage.getItem("uf_links"));
  assert.ok(stored[code].expires_at);

  d.getElementById("openResumeModalBtn").click();
  d.getElementById("resumeCodeInput").value = code;
  d.getElementById("submitResumeCodeBtn").click();
  await tick(100);
  assert.ok(d.querySelector(".stamp").className.includes("stamp-ACTION_NEEDED"));

  // An expired local record must not be restored.
  const map = JSON.parse(w.localStorage.getItem("uf_links"));
  map.UFEXPIRED123 = { verdict: "NO_ACTION_APPARENT", plain_purpose: "x", steps_json: [], expires_at: "2000-01-01T00:00:00Z" };
  w.localStorage.setItem("uf_links", JSON.stringify(map));
  alerts.length = 0;
  d.getElementById("resumeCodeInput").value = "UFEXPIRED123";
  d.getElementById("submitResumeCodeBtn").click();
  await tick();
  assert.ok(alerts.some(a => /No active 24 hour record found/.test(a)));

  // Escape closes the policy modal.
  d.getElementById("openPolicyModalBtn").click();
  assert.ok(d.getElementById("policyModal").classList.contains("open"));
  d.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape" }));
  assert.ok(!d.getElementById("policyModal").classList.contains("open"));

  // Q&A with no AI backend is labelled as a guess, not an answer.
  d.getElementById("qaInput").value = "When is the deadline for paying?";
  d.getElementById("qaBtn").click();
  await tick();
  assert.match(d.getElementById("qaReplyBox").textContent, /AI answer unavailable|does not state/i);

  // Upload control stays keyboard reachable.
  assert.notEqual(w.getComputedStyle(d.getElementById("fileUploadInput")).display, "none");

  assert.deepEqual(errors, [], "no uncaught page errors");
  w.close();
});
