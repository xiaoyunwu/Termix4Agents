import type { TermixApp } from "@termix-ssh/plugin-sdk/frontend";
import { Layout } from "./Layout";
export function activate(app: TermixApp) {
  app.registerLayout({ id: "orca", label: "name", component: Layout });
}
