// Pure state rules (no imports from the app, so `node --test` can run them).
//
// Persisted state is { mode: "off" | "list", watch: [terminal addresses] }.
//
// "all" (auto-accept every agent) is deliberately NEVER persisted and never read back:
// it lasts only as long as the panel the person clicked it in. Anything that resumes
// "accept everything" silently, after reopening the panel or restarting the app, would
// press Enter on prompts nobody chose to automate.

/** Whatever is in storage -> a safe persisted state. A stored "all" (or garbage) becomes "list". */
export function normalize(raw) {
  const mode = raw && raw.mode === "off" ? "off" : "list";
  const watch = Array.isArray(raw?.watch) ? [...new Set(raw.watch.filter((x) => typeof x === "string"))] : [];
  return { mode, watch };
}

/** The mode in force: the session-only "all" wins over the persisted off/list. */
export const effectiveMode = (persisted, allOn) => (allOn ? "all" : persisted.mode);

/** Is this terminal's agent to be auto-accepted? */
export const wants = (mode, watch, address) => mode === "all" || (mode === "list" && watch.includes(address));

/** What is allowed to be written to storage: never "all". */
export const forStorage = (state) => ({ mode: state.mode === "off" ? "off" : "list", watch: normalize(state).watch });
