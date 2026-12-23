import type { TermixApp } from "@termix-ssh/plugin-sdk/frontend";
import { Layout } from "./Layout";
export function activate(app: TermixApp) {
  app.registerAction(
    "orca-layout.sessionFlag",
    (tabId: unknown, flag: unknown, value: unknown) => {
      if (
        typeof tabId !== "string" ||
        typeof value !== "boolean" ||
        (flag !== "waiting" && flag !== "working")
      )
        return;
      window.dispatchEvent(
        new CustomEvent(flag === "waiting" ? "orca-question" : "orca-working", {
          detail: { tabId, [flag]: value },
        }),
      );
    },
  );
  app.registerLayout({ id: "orca", label: "name", component: Layout });
}
