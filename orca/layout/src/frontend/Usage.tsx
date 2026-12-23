import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";

type Limit = { percent: number; reset?: number | null };
export type UsageReport =
  | { kind: "member"; fiveHour: Limit | null; weekly: Limit | null }
  | { kind: "api"; tokens: number | null }
  | { kind: "signedOut" | "outdated" | "noPlan" };
type ReadUsage = () => Promise<UsageReport | null>;

function Meter({
  provider,
  label,
  limit,
}: {
  provider: string;
  label: string;
  limit: Limit | null;
}) {
  return (
    <div className="agents-usage-window">
      <div className="flex justify-between gap-3">
        <span>{label}</span>
        <strong>{limit ? limit.percent + "% used" : "Unavailable"}</strong>
      </div>
      {limit && (
        <progress
          className="agents-usage-meter"
          aria-label={provider + " " + label + " usage"}
          value={limit.percent}
          max={100}
        />
      )}
      {limit?.reset && (
        <p className="text-muted-foreground">
          Resets{" "}
          {new Date(limit.reset * 1000).toLocaleString(undefined, {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          })}
        </p>
      )}
    </div>
  );
}

function UsageCard({
  read,
  provider,
}: {
  read: ReadUsage;
  provider: "OpenAI" | "Claude";
}) {
  const cli = provider === "OpenAI" ? "Codex" : "Claude Code";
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
  return (
    <div className="agents-card" role="group" aria-label={provider + " usage"}>
      <div className="agents-row">
        <strong>{provider}</strong>
        <button
          type="button"
          className="agents-back"
          aria-label={"Refresh " + provider + " usage"}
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
          "Checking " + cli + " usage…"
        ) : !report ? (
          "Usage unavailable. Check that " + cli + " is installed and online."
        ) : report.kind === "signedOut" ? (
          "Sign in to " + cli + " to see usage."
        ) : report.kind === "outdated" ? (
          "Update Claude Code to see plan usage, then refresh."
        ) : report.kind === "noPlan" ? (
          "Claude plan limits don’t apply to this API account."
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
          report.kind === "member" && (
            <>
              <Meter
                provider={provider}
                label="5 hours"
                limit={report.fiveHour}
              />
              <Meter provider={provider} label="Weekly" limit={report.weekly} />
            </>
          )
        )}
      </div>
    </div>
  );
}

export function Usage({
  read,
  readClaude,
}: {
  read: ReadUsage;
  readClaude: ReadUsage;
}) {
  return (
    <section aria-labelledby="agents-usage">
      <h2 id="agents-usage">Usage</h2>
      <UsageCard provider="OpenAI" read={read} />
      <UsageCard provider="Claude" read={readClaude} />
    </section>
  );
}
