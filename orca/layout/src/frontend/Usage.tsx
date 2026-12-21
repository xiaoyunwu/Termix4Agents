import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";

export type UsageReport =
  | { kind: "member"; percent: number | null; reset?: number | null }
  | { kind: "api"; tokens: number | null }
  | { kind: "signedOut" };

export function Usage({ read }: { read: () => Promise<UsageReport | null> }) {
  const [report, setReport] = useState<UsageReport | null>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    const load = async () => {
      const next = await read().catch(() => null);
      if (active) setReport(next);
    };
    void load();
    return () => {
      active = false;
    };
  }, [read, revision]);
  const percent = report?.kind === "member" ? report.percent : null;
  return (
    <section aria-labelledby="agents-usage">
      <h2 id="agents-usage">Usage</h2>
      <div className="agents-card">
        <div className="agents-row">
          <strong>OpenAI</strong>
          <button
            type="button"
            className="agents-back"
            aria-label="Refresh OpenAI usage"
            disabled={report === undefined}
            onClick={() => {
              setReport(undefined);
              setRevision((n) => n + 1);
            }}
          >
            <RefreshCw size={14} /> Refresh
          </button>
        </div>
        <div role="status">
          {report === undefined ? (
            "Checking Codex usage…"
          ) : !report ? (
            "Usage unavailable. Check that Codex is installed and online."
          ) : report.kind === "signedOut" ? (
            "Sign in to Codex to see usage."
          ) : report.kind === "api" ? (
            <>
              <div className="flex justify-between gap-3">
                <span>API</span>
                <strong>
                  {report.tokens === null
                    ? "Token count unavailable"
                    : report.tokens.toLocaleString() + " tokens"}
                </strong>
              </div>
              <p className="text-muted-foreground mt-2">
                Recorded API sessions on this computer
              </p>
            </>
          ) : (
            <>
              <div className="flex justify-between gap-3">
                <span>Membership</span>
                <strong>
                  {percent === null
                    ? "Weekly usage unavailable"
                    : percent + "% used this week"}
                </strong>
              </div>
              {percent !== null && (
                <progress
                  className="agents-usage-meter"
                  aria-label="Weekly membership usage"
                  value={percent}
                  max={100}
                />
              )}
              {report.reset && (
                <p className="text-muted-foreground">
                  Resets{" "}
                  {new Date(report.reset * 1000).toLocaleString(undefined, {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
