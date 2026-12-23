import { fileURLToPath } from "node:url";
import type {
  PluginContext,
  PluginSshHost,
} from "@termix-ssh/plugin-sdk/backend";

const format = "#{uid}/#{pid}/#{start_time}/#{session_id}";
const row = format + " #{session_name}";
const listArgs = ["-L", "default", "-N", "list-sessions", "-F", row];
const stale = "Session changed or ended. Refresh and select again.";
export type HostId = number | `ts-${string}`;
export type Session = {
  host: HostId;
  scope: string;
  target: string;
  name: string;
};

export function checkTarget(target: unknown): asserts target is string {
  if (typeof target !== "string" || !/^\d+\/\d+\/\d+\/\$\d+$/.test(target))
    throw Error(stale);
}

export function guarded(
  target: string,
  action: "attach-session" | "kill-session",
) {
  checkTarget(target);
  const id = target.split("/")[3];
  return [
    "-L",
    "default",
    "-N",
    "if-shell",
    "-F",
    "-t",
    id,
    "#{==:" + format + "," + target + "}",
    action === "attach-session"
      ? `set-option -t '${id}' status on ; set-option -t '${id}' status-style default ; set-option -t '${id}' 'status-format[0]' ' ' ; attach-session -t '${id}'`
      : `kill-session -t '${id}'`,
    "display-message -p stale",
  ];
}

// Only fixed tmux arguments and checked decimal IDs cross the SSH shell.
function remote(args: string[]) {
  return (
    'ts_exe=$(readlink "/proc/$PPID/exe" 2>/dev/null || :); case "$ts_exe" in */resources/orca-tailscale/tailscaled) PATH="${ts_exe%/orca-tailscale/tailscaled}/orca-tools/bin:$PATH";; esac; PATH="$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin" LC_ALL=C exec tmux ' +
    args.map((a) => "'" + a.replaceAll("'", "'\\''") + "'").join(" ")
  );
}
export const remoteList = remote(listArgs);
export const remoteAttach = (target: string) =>
  remote(["-u", ...guarded(target, "attach-session")]);
export function scopeOf(host: PluginSshHost) {
  return JSON.stringify([host.id, host.ip, host.port, host.username]);
}

type Output = { stdout: string; stderr: string; code: number | null };
export function inventory(
  result: Output,
  host: HostId,
  scope: string,
  allowEmpty = true,
): Session[] {
  const { code, stdout, stderr } = result;
  if (code === 127) throw Error("tmux missing");
  if (code !== 0) {
    if (
      allowEmpty &&
      /^(no server running on [^\n]+|error connecting to [^\n]+ \(No such file or directory\)|no sessions)$/.test(
        stderr.trim(),
      )
    )
      return [];
    throw Error("Cannot read tmux server");
  }
  return stdout
    .replace(/\n$/, "")
    .split("\n")
    .map((line) => {
      const space = line.indexOf(" ");
      const target = line.slice(0, space);
      checkTarget(target);
      if (space < 1 || !line.slice(space + 1))
        throw Error("Invalid tmux output");
      return { host, scope, target, name: line.slice(space + 1) };
    });
}

const recoveryScript = fileURLToPath(new URL("./recover.py", import.meta.url));
async function local(
  ctx: PluginContext,
  args: string[],
  cwd?: string,
  file = "tmux",
) {
  try {
    const child = await ctx.process.run(file, args, {
      captureOutput: true,
      ...(cwd ? { cwd } : {}),
      timeoutMs: 5000,
      env: { LC_ALL: "C" },
    });
    const { code, output } = await child.exited;
    if (!output || output.truncated) throw Error("Incomplete tmux output");
    return { code, stdout: output.stdout, stderr: output.stderr };
  } catch (e) {
    if (cwd && /ENOENT|ENOTDIR|EACCES/.test(String(e)))
      throw Error("Cannot start tmux in the selected directory");
    throw Error(
      /ENOENT/.test(String(e)) ? "tmux missing" : "Local tmux failed",
    );
  }
}

export async function remoteHost(ctx: PluginContext, id: number) {
  if (
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    (await ctx.settings.getHost(id, "enableOrca")) !== true
  )
    throw Error("Host not enabled");
  const host = await ctx.hosts.get(id);
  if (!host) throw Error("SSH denied");
  return scopeOf({ ...host });
}

export function connectionError(e: unknown) {
  const message = String(e);
  if (/recheck required/i.test(message))
    return "Tailscale SSH recheck required";
  if (/host key|fingerprint|host denied.*verification/i.test(message))
    return "SSH host key verification failed";
  if (/auth|denied|permission|forbidden/i.test(message)) return "SSH denied";
  if (
    /offline|unreachable|ECONN|timed? ?out|ENOTFOUND|EHOST|ENET/i.test(message)
  )
    return "Host offline";
  return "SSH connection failed";
}

export async function list(ctx: PluginContext, host: HostId, verify = false) {
  if (typeof host === "string") {
    if (!ctx.desktop.local.tailscaleList) throw Error("Tailscale unavailable");
    const result = await ctx.desktop.local
      .tailscaleList(host, verify)
      .catch((e) => {
        throw Error(connectionError(e));
      });
    return inventory(result, host, result.scope);
  }
  if (host === 0) {
    const result = await local(ctx, listArgs);
    return inventory(result, 0, "local");
  }
  const scope = await remoteHost(ctx, host);
  const result = await ctx.ssh
    .exec(host, remoteList, { purpose: "tmux", timeoutMs: 8000 })
    .catch((e) => {
      throw Error(connectionError(e));
    });
  if (result.truncated || result.timedOut)
    throw Error("Incomplete tmux inventory");
  return inventory(result, host, scope);
}

export type Start = { label: string; directory?: string } & (
  | { agent: null }
  | {
      agent: "codex" | "claude" | "custom";
      command: string;
      instruction: string;
    }
);

export function createArgs(input: Start) {
  const { label, directory } = input;
  if (
    directory !== undefined &&
    (typeof directory !== "string" ||
      !directory.startsWith("/") ||
      directory.includes("\0"))
  )
    throw Error("Choose an absolute directory");
  if (
    typeof label !== "string" ||
    !/^[\p{L}\p{N}_][\p{L}\p{N}_ -]{0,63}$/u.test(label) ||
    label !== label.trim()
  )
    throw Error("Use a short label with letters, numbers, spaces, - or _");
  const args = [
    "-L",
    "default",
    "new-session",
    // The embedded backend runs inside the AppImage's temporary mount.
    // Escape tmux formats and prevent a final semicolon becoming a separator.
    "-c",
    directory ? directory.replaceAll("#", "##") + "/." : "#{HOME}",
    "-d",
    "-P",
    "-F",
    row,
    "-s",
    label,
  ];
  if (input.agent === null) return args;
  if (!["codex", "claude", "custom"].includes(input.agent))
    throw Error("Choose an agent or None");
  const { command, instruction } = input;
  if (
    typeof command !== "string" ||
    !/^[a-zA-Z0-9_./][a-zA-Z0-9_./+-]*( +[a-zA-Z0-9_./+=:@,-]+)*$/.test(
      command,
    ) ||
    command.length > 512
  )
    throw Error("Enter a CLI executable and simple space-separated arguments");
  if (
    typeof instruction !== "string" ||
    instruction.includes("\0") ||
    instruction.length > 16384
  )
    throw Error("Invalid instruction");
  // tmux treats an argument ending in ; as a command separator. A trailing
  // sentinel keeps even that case literal. Never evaluate user input as shell.
  const script = [
    "provider=$1; prompt=${2%.}; shift 2",
    "authenticate() {",
    '  case "$provider:${1##*/}" in',
    '    codex:codex) "$1" login status >/dev/null 2>&1 || "$1" login ;;',
    "    claude:claude)",
    '      if "$1" --help | grep -Eq "^[[:space:]]+auth([[:space:]]|$)"; then',
    '        "$1" auth status >/dev/null 2>&1 || "$1" auth login',
    "      fi ;;",
    "  esac",
    "}",
    'if authenticate "$1"; then',
    '  if [ -n "$prompt" ]; then set -- "$@" "$prompt"; fi',
    '  "$@"',
    "else",
    '  echo "Sign-in failed. The agent was not started."',
    "fi",
    'exec "${SHELL:-/bin/sh}" -l',
  ].join("\n");
  return [
    ...args,
    "--",
    "/bin/sh",
    "-c",
    script,
    "orca",
    input.agent,
    instruction + ".",
    ...command.split(/ +/),
  ];
}
export async function create(ctx: PluginContext, input: Start) {
  const result = await local(
    ctx,
    ["-I", recoveryScript, "new", ...createArgs(input)],
    input.directory,
    "/usr/bin/python3",
  );
  if (result.code === 127)
    throw Error(
      "Cannot start a local session. Install tmux or use the bundled preview.",
    );
  if (result.stderr.startsWith("Recovery failed:"))
    throw Error("Cannot prepare private session history");
  if (result.stderr.includes("duplicate session"))
    throw Error("A session already has this label");
  return inventory(result, 0, "local", false)[0];
}
type Recovery = {
  created: number;
  warnings: string[];
  targets: string[];
  saved: number;
};

export async function recover(
  ctx: PluginContext,
  action: "check" | "save" | "delete",
  target?: string,
): Promise<Recovery> {
  if (action === "delete") checkTarget(target);
  const child = await ctx.process.run(
    "/usr/bin/python3",
    [
      "-I",
      recoveryScript,
      action,
      "--json",
      ...(target ? ["--target", target] : []),
    ],
    {
      captureOutput: true,
      timeoutMs: action === "check" ? 60000 : 15000,
    },
  );
  const { code, output } = await child.exited;
  if (code !== 0 || !output || output.truncated) {
    const message = output?.stderr.trim();
    throw Error(
      message?.startsWith("Recovery failed:")
        ? message
        : "Local recovery unavailable",
    );
  }
  return JSON.parse(output.stdout);
}

export async function remove(ctx: PluginContext, selection: Session) {
  if (selection?.host !== 0 || selection.scope !== "local")
    throw Error("Local sessions only");
  return recover(ctx, "delete", selection.target);
}
