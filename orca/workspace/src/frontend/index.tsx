import type { TermixApp } from "@termix-ssh/plugin-sdk/frontend";
import { Server, SquareTerminal } from "lucide-react";
import { Hosts, Workspace, NewSession } from "./Hosts";
export function activate(app: TermixApp) {
  app.registerPanel("orca_hosts", () => <Hosts />);
  app.registerRailItem({
    id: "orca_hosts",
    icon: Server,
    titleKey: "hosts",
    electronOnly: true,
    group: "objects",
    permission: "use",
  });
  app.registerComponent("orca.hosts", Hosts);
  app.registerComponent("orca.newSession", NewSession);
  app.registerTab("orca_terminal", Workspace, {
    titleKey: "terminal",
    icon: SquareTerminal,
    multiInstance: true,
    hostless: true,
    inLayouts: false,
  });
}
