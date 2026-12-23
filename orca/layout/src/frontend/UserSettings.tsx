import { Usage, type UsageReport } from "./Usage";
import { ArrowLeft, Minus, Plus, RotateCcw, Settings } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  applyFont,
  currentFont,
  defaultFont,
  fontFamily,
  fontKey,
  loadFont,
  type TerminalFont,
} from "../../../terminal-font";
import "./settings.css";

type Profile = { id: string; name: string; login: string };
type Bridge = {
  agentsProfile(): Promise<Profile | null>;
  agentsFonts(): Promise<string[]>;
  agentsUsage(provider: "openai" | "claude"): Promise<UsageReport | null>;
};
const desktop = () =>
  (window as unknown as { electronAPI?: Bridge }).electronAPI;

const readUsage = async () =>
  (await desktop()?.agentsUsage?.("openai")) ?? null;
const readClaude = async () =>
  (await desktop()?.agentsUsage?.("claude")) ?? null;

export function useProfile() {
  const [profile, setProfile] = useState<Profile | null>(null);
  useEffect(() => {
    let alive = true;
    void desktop()
      ?.agentsProfile?.()
      .then((user) => {
        if (!alive || !user) return;
        applyFont(loadFont(user.id));
        setProfile(user);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return profile;
}

export function ProfileButton({
  profile,
  open,
  onClick,
}: {
  profile: Profile | null;
  open: boolean;
  onClick: () => void;
}) {
  const initials = profile?.name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
  return (
    <button
      type="button"
      className="agents-profile"
      title="User settings"
      aria-current={open ? "page" : undefined}
      disabled={!profile}
      onClick={onClick}
    >
      <span className="agents-avatar" aria-hidden="true">
        {initials || "…"}
      </span>
      <span className="truncate">{profile?.name ?? "User settings"}</span>
      <Settings size={17} aria-hidden="true" />
    </button>
  );
}

export function UserSettings({
  profile,
  back,
}: {
  profile: Profile;
  back: () => void;
}) {
  const [font, setFont] = useState(currentFont);
  const [families, setFamilies] = useState<string[]>([]);
  const [error, setError] = useState("");
  const backButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    backButton.current?.focus();
    void desktop()
      ?.agentsFonts?.()
      .then(setFamilies)
      .catch(() => setFamilies([]));
  }, []);
  function change(next: TerminalFont) {
    setFont(next);
    applyFont(next);
    try {
      localStorage.setItem(fontKey(profile.id), JSON.stringify(next));
      setError("");
    } catch {
      setError("Changes apply until you quit. Couldn’t save preferences.");
    }
  }
  return (
    <section
      className="agents-settings"
      aria-label="User settings"
      onKeyDown={(event) => {
        if (event.key === "Escape") back();
      }}
    >
      <div className="agents-content">
        <button ref={backButton} className="agents-back" onClick={back}>
          <ArrowLeft size={16} />
          Back to workspace
        </button>
        <h1>User settings</h1>
        <p className="text-muted-foreground">
          {profile.name}
          {profile.login && profile.login !== profile.name
            ? " · " + profile.login
            : ""}
        </p>
        <Usage read={readUsage} readClaude={readClaude} />
        <h2>Terminal</h2>
        <div className="agents-card">
          <div className="agents-row">
            <label htmlFor="agents-font-family">Font family</label>
            <select
              id="agents-font-family"
              value={font.family}
              onChange={(event) =>
                change({ ...font, family: event.target.value })
              }
            >
              <option value="">System monospace</option>
              {Array.from(new Set([...families, font.family]))
                .filter(Boolean)
                .map((name) => (
                  <option value={name} key={name}>
                    {name}
                  </option>
                ))}
            </select>
          </div>
          <div className="agents-row">
            <span id="agents-size">Font size</span>
            <div
              className="agents-stepper"
              role="group"
              aria-labelledby="agents-size"
            >
              <button
                aria-label="Decrease font size"
                disabled={font.size <= 10}
                onClick={() => change({ ...font, size: font.size - 1 })}
              >
                <Minus size={16} />
              </button>
              <output aria-label="Font size">{font.size} px</output>
              <button
                aria-label="Increase font size"
                disabled={font.size >= 32}
                onClick={() => change({ ...font, size: font.size + 1 })}
              >
                <Plus size={16} />
              </button>
            </div>
          </div>
          <div
            className="agents-sample"
            aria-label="Terminal preview"
            style={{ fontSize: font.size, fontFamily: fontFamily(font.family) }}
          >
            <span>~ $</span> echo "Hello, world!"
            <br />
            Hello, world!
            <br />
            <span>~ $</span> ▍
          </div>
        </div>
        <div className="agents-row">
          {error ? (
            <p role="alert">{error}</p>
          ) : (
            <span className="text-muted-foreground">
              Changes save automatically on this computer.
            </span>
          )}
          <button className="agents-back" onClick={() => change(defaultFont)}>
            <RotateCcw size={14} />
            Reset to defaults
          </button>
        </div>
      </div>
    </section>
  );
}
