// Loads the pure (non-DOM) logic from index.html into a sandboxed VM context.
// index.html stays the single source of truth: this reads its inline <script>,
// stops before the UI controller (which touches the DOM), and evaluates the rest.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const INDEX_PATH = path.join(__dirname, "..", "index.html");
const UI_MARKER = "// ==================== UI CONTROLLER";

function extractLogicSource() {
  const html = fs.readFileSync(INDEX_PATH, "utf8");
  const anchor = html.indexOf("const PUBLIC_CONFIG = window.PUBLIC_CONFIG");
  if (anchor === -1) throw new Error("Could not find PUBLIC_CONFIG in index.html");
  const start = html.lastIndexOf("<script>", anchor);
  const end = html.indexOf(UI_MARKER, anchor);
  if (start === -1 || end === -1) throw new Error("Could not locate logic block in index.html");
  return html.slice(start + "<script>".length, end);
}

function loadApp() {
  const context = vm.createContext({
    window: {
      PUBLIC_CONFIG: {
        SUPABASE_URL: "",
        SUPABASE_ANON_KEY: "",
        EDGE_FUNCTION_NAME: "unfreeze-ai"
      }
    },
    sessionStorage: { getItem: () => null, setItem: () => {} },
    crypto: globalThis.crypto,
    console
  });
  vm.runInContext(extractLogicSource(), context, { filename: "index.html" });
  return context;
}

module.exports = { loadApp, extractLogicSource };
