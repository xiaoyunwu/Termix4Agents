import { BellRing } from "lucide-react";

export function NeedsInput() {
  return (
    <span
      role="img"
      aria-label="Needs input"
      title="Needs input"
      className="mr-1.5 inline-flex align-middle"
      style={{ color: "#d97706" }}
    >
      <BellRing size={15} aria-hidden="true" />
    </span>
  );
}

export function Activity({ working }: { working: boolean }) {
  const label = working ? "Working" : "No visible progress";
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="mr-1.5 inline-block rounded-full align-middle"
      style={{
        width: 8,
        height: 8,
        backgroundColor: working ? "#22c55e" : "#94a3b8",
      }}
    />
  );
}
