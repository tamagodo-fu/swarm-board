import "@astryxdesign/core/reset.css";
import "@astryxdesign/core/astryx.css";
import { createRoot } from "react-dom/client";
import { App } from "./app.tsx";
import { connect } from "./live.ts";
import { fail, loadOrgs, refresh } from "./store.ts";

createRoot(document.getElementById("root")!).render(<App />);

try {
  await loadOrgs();
  await refresh();
  connect();
} catch (e) {
  fail(e);
}
