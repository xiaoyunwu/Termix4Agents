# Termix4Agents

For iPhone and iPad, see the [mobile source and device checks](mobile/README.md).
Run from the Termix root on Linux with Node 24.16.0, npm 11.6.1, tmux 3.6 and an installed agent CLI. The test uses its own temporary CLI and loopback SSH server. It needs no account or running SSH daemon.

```sh
npm ci
./orca/run test
./orca/run build
./orca/run dev
```

The preview ships only Classic Themes, the layout and the tmux workspace. It leaves other installed plugins and settings on disk, skips loading them and skips registry restoration. The workspace backend starts on the first request from Hosts after login. The theme and layout are available immediately without starting separate backend processes. The dev runner uses `db/orca-desktop` for Termix data and the normal user's default tmux server. The preview opens maximized with the workspace plugins enabled. The internal plugin names follow the Orca implementation brief. Standard Termix builds keep their own onboarding and login flow. See the [workspace guide](workspace/docs/index.md) for agent creation and remote opt-in.

If the npm Electron binary reports a misconfigured SUID helper on this Linux machine, the following uses the existing root-owned Chrome sandbox in a temporary copy. It leaves both installed helpers and their permissions untouched.

```sh
node_modules/.bin/install-electron
runtime=$(mktemp -d)
cp -a node_modules/electron/dist "$runtime/electron"
ln -sf /opt/google/chrome/chrome-sandbox "$runtime/electron/chrome-sandbox"
ELECTRON_OVERRIDE_DIST_PATH="$runtime/electron" ./orca/run dev
```

## Linux x86-64 preview

Run `./orca/package-preview` from a source checkout with the Rust toolchain, Go 1.27.5, Python 3 and Chrome sandbox helper installed. The build uses an isolated staging directory. It disables upstream update checks and protocol registration, and replaces electron-builder's automatic sandbox fallback with the root-owned helper at `/opt/google/chrome/chrome-sandbox`. This unsigned build targets this workstation and requires /usr/bin/setpriv (util-linux). On Linux, the preview copies SSH, tmux and its libraries to a versioned directory under `~/.local/share/termix4agents/tools` so detached servers survive AppImage unmounts. Every Ubuntu preview bundles the OpenSSH client, tmux, the Tailscale CLI and the private Tailscale daemon. The build uses the configured Ubuntu APT repositories for SSH and tmux and requires `unsquashfs` to verify the packaged tools. No builds are published.

Launch `./release/Termix-Preview-x86_64.AppImage`. Each service launch waits for you to click **Connect to Tailscale** before starting the private Tailscale client and opening the browser. Choose Google on the Tailscale page. Existing Google sessions can shorten that step. The app leaves the system VPN alone and stops its own client on exit. The embedded Termix profile starts automatically. Choose **This computer → +** to open the New session dialog. Enter a label and pick an agent or **None (raw tmux)**. Click **Home directory** to select a starting folder. New sessions default to raw tmux and the directory where you launched the preview. The selection changes the working directory for this session and leaves HOME unchanged.

## Password-free remote terminals

After sign-in, Termix lists visible Linux peers advertising Tailscale SSH keys and a Tailscale IPv4 address. It expands online peers owned by the signed-in user. Expand another eligible peer to list its sessions. The remote machine must already run Tailscale SSH, allow the connection under its tailnet policy, have tmux installed, and have a Linux account matching the local username. Launching this preview enables inbound Tailscale SSH for the current Linux account after successful sign-in. It provides shell access with that account’s permissions, including access to its default tmux server. Restrict the tailnet's TCP port 22 and SSH rules to trusted devices and users. The app never edits policy. A policy requiring additional verification still applies. See [Tailscale SSH setup and check mode](https://tailscale.com/docs/features/tailscale-ssh).

To connect from another computer, sign in to the same tailnet and select this machine in Hosts. From a Tailscale CLI use `tailscale ssh <linux-user>@<termix-device>` and then `tmux attach -t <session>`. Select the device registered by this app. Quitting Termix ends incoming access through this device. The tmux processes survive. Every launch starts disconnected with SSH disabled, then enables it after browser authorization. The daemon runs as the desktop user with a parent death signal. No system service or public SSH port is installed.

The build script pins the Tailscale Go module and uses its netstack hooks to reject unmatched TCP and UDP flows after built-in services such as SSH have been checked. This prevents the stock userspace fallback from forwarding unrelated ports to localhost.

The desktop opens SSH through the private daemon using `tailscale nc` and ssh2 with no SSH password, agent or private key. It checks the server key against the peer's advertised keys and pins the set under the profile's `tailscale/ssh-pins`. A changed key blocks access. Verify the host with the administrator before resetting any pin. If policy requires a fresh SSH check, use **Verify access with Tailscale** for that computer and review the request in your browser. Denied access cannot be repaired by local recovery.

Select a session once. Restarting Termix with that remote view open resumes the same live session after sign-in. The saved view contains a peer reference, account scope and tmux target. The × on each tab detaches that view. Closing the last tab clears the selection. After a network drop Termix rechecks the target. A remote reboot or changed identity prevents automatic attachment. Remote sessions are never recreated by this client. Separately configured Termix SSH hosts keep their existing authentication and routing.

## Local recovery

The Linux preview uses bundled tmux and requires `/usr/bin/python3`. It checks the local default server after Tailscale sign-in and updates the checkpoint whenever Termix creates or deletes a session. A transition from a live inventory to an empty one triggers a server check. Idle polling does not rewrite the checkpoint. Run `./orca/recover save` to capture later changes made directly in tmux. Existing sessions receive a random tmux user option named `@termix-recovery-id`. An app crash leaves the original processes in tmux. Reopen a session in Hosts to reattach.

After a machine crash, open Termix or run the standalone helper. When the server is down, the helper starts it by recreating saved sessions as login shells. A missing directory falls back to home. No checkpoint means no new session. This does not install a boot service.

```sh
./orca/recover save                # Take a checkpoint without starting a server
./orca/recover                     # Check and restart only if the server is down
./orca/recover restore --attach    # Also fill missing sessions and attach outside tmux
```

The desktop recovers automatically only when it confirms the server has stopped. It opens one recovered session unless a remote view is pending. The standalone helper also supports explicit offline repairs. If a live session has the same name but a different identity, it is left alone. Delete through Termix to permanently remove a saved session. Closing the last shell outside Termix can trigger recovery at the next check.

The private folder `~/.termix-orca` contains the atomic checkpoint `recover.json` and a rotating `recover.log` with timestamps and counts. A different `TMUX_TMPDIR` gets a separate checkpoint. The script supports the local default socket on Linux. The checkpoint and log exclude commands, prompts, environment variables, pane contents, history and remote sessions. Checkpoints include session labels and absolute directories. Keep secrets out of those names.

## Command history

Termix starts new and recovered local sessions with a separate Bash history file at `~/.termix-orca/history/<recovery-id>/commands` (mode 0600). A non-default TMUX_TMPDIR adds a socket suffix to the history folder. Termix saves Bash commands and their working directory as they start, independently of checkpoint writes. It honors its own history settings. History is plain text, so keep secrets out of commands. Termix never records the terminal stream or agent interaction. It does not change a running shell’s settings. Deleting a session through Termix removes its history.

### Automatic command replay

When Termix recreates a local Bash session after tmux stops, it runs the last saved command once in the active pane. This includes completed commands, so **their side effects can happen again**. Reconnecting to a live session never triggers replay. New sessions start with empty history, even if you reuse a deleted label.

The command runs in its recorded directory. Older history uses the checkpoint directory. If that directory is unavailable, Termix skips replay. Plain `exit` and `logout` are skipped. Shell configuration can override the history hooks. With an existing Bash DEBUG trap, history is saved when the prompt returns. Agent instructions and remote shell input are outside this feature.

## Phase 1 evidence

- Termix `b1b606b7927c24560fac49463da5380912a9a409`, SDK 2.13.1, plugin API 2.9.0. Stock `npm run build:desktop` passed. The four original baseline suites passed 51 tests.
- Tmux Monitor v1.3.2 `a2892f924b70ba4a3a816b798e85c7431ab03100` returns display names and activity in `src/backend/operations.ts`. SSH Terminal v1.6.1 `15e7f4955d2b0db7dd401c9b14815476ee05eecc` accepts a name in `terminal.open` and uses a shell fallback in TerminalTabContent. Source inspection ruled these out for exact attachment. Neither plugin is needed for enumeration. Orca does not turn on Auto tmux or change mouse bindings.
- The workspace uses SDK `useHosts`, a framed panel, one tab per session and a terminal adapted from SSH Terminal's xterm.js and FitAddon integration. The preview layout uses TabStage. Framed layout registration is rejected as expected. The layout stays separate from the framed workspace.
- `src/backend/plugins/ctx-ssh-auth.ts` provides SSH enumeration and PTY connections through Termix. The local SDK addition in `packages/plugin-sdk/src/backend.ts` and `src/backend/plugins/desktop-local/local-pty.ts` allows only an exact tmux attachment instead of writing a startup command into a login shell. Server UID, PID, start timestamp and session ID are checked inside tmux. Host/account scope is checked separately.
- The sandbox bridge and child runtime now end the dedicated PTY stream on detach. A socket's actor token is already revoked by the time the child receives its close event. The new transport regression test checks that stream shutdown frees the PTY.
- Both plugin builds, desktop staging and 89 focused tests passed. The UI tests mock the SDK data and terminal view. The localhost fixture uses real tmux, node-pty, SSH with a pinned ephemeral key and the Termix exec helper. It substitutes the plugin context, saved host and WebSocket. Same-name replacements and restarted servers were rejected.
- Interactive desktop test with both plugins enabled on an isolated profile and a disposable socket. Codex CLI 0.179.0 rejected the configured default model. In the final AppImage, `codex -m gpt-6-sol` with a disposable working directory, read-only sandbox and approvals set to never started process 60886. Closing left zero attached clients. After reopening, the same process answered a new recall question with “spruce”. The raw shell started in the home directory and retained PID 60042 through reconnect. Confirmed deletion stopped just the chosen test session.
- Outstanding checks include a second computer, Tailscale and the physical iPad handoff.

## Future input trials

When the terminal workflow is ready, evaluate both projects on a compatible Mac with a disposable tmux session.

- [AllInOneIME](https://github.com/MicroZ-LLC/AllInOneIME) for composing agent instructions and selecting an action with `@`.
- [Voxt](https://github.com/sgl-project/sglang-omni/blob/main/Voxt/README.md) for dictating and translating instructions.

Check that text reaches only the focused tab, can be reviewed before submission, and stays out of password prompts. Both are macOS projects. Keep these trials separate from Linux startup.

## macOS desktop

The Intel and Apple Silicon builds share the Linux preview's Classic Themes, layout and tmux workspace. Use the native architecture on each Mac, Xcode command line tools (including /usr/bin/python3), Node and npm as above, Rust, Go 1.27.5, tmux 3.6 and [dylibbundler](https://github.com/auriamg/macdylibbundler) on the build Mac. Install the last two with `brew install tmux dylibbundler`. The DMG includes tmux and its libraries alongside Tailscale and uses the macOS OpenSSH client at `/usr/bin/ssh`. Install any agent CLI you want to launch. Finder launches include the standard Homebrew paths and default to home when the working directory is the filesystem root.

Run `./orca/run dev` for development or `./orca/package-macos` for a native DMG in release. The files are named Termix4Agents-macOS-x64.dmg and Termix4Agents-macOS-arm64.dmg. Signing and notarization depend on the Mac's configured credentials. Use the desktop DMG build for the private userspace Tailscale daemon. The app requests fresh Tailscale authorization on launch and enables SSH after login, subject to tailnet policy.

New Mac sessions use /bin/bash for the private per-session history and recovery hooks. This leaves the user's system shell setting alone. As on Linux, automatic recovery can rerun the last recorded command. On a disposable account, verify that quitting leaves tmux running, relaunching reuses the same process, and a stopped server is recreated from the checkpoint. Test clipboard shortcuts, terminal tabs, the directory picker, font settings, and a connection from a second device on each architecture.

## Terminal links

Click an HTTP or HTTPS address to open the system browser on Linux or macOS. Labeled OSC 8 links show their destination on hover. Dragging to select text still works. Run `node orca/tests/links.mjs` with Chrome installed to exercise real terminal pointer events without launching external URLs.

### Agent usage

**User settings → Usage** groups the five-hour and weekly limits for each provider. Each card reads its local CLI when opened and has its own **Refresh** button. Reset times use the computer's time zone. Missing or expired windows show as unavailable. Both checks require Python 3.

**Claude** uses Claude Code's experimental `get_usage` control request in safe mode (tested with 2.1.357). It sends no chat prompt and requests no transcript analysis. Sign in to a Claude plan in the CLI. API accounts do not provide subscription meters.

**OpenAI** uses the signed-in Codex CLI with app-server support.

For API-key sign-ins, the count covers recorded OpenAI threads in this Codex home with explicit unscoped session metadata. It excludes membership and older unattributed records. This is a local all-time count, which can include more than one API key. Missing or incompatible records can leave the count unavailable. No API key is needed in Termix.

### MCP sub-sessions

The [local MCP server](mcp/README.md) lets a client create, list, read, control and close tmux sub-sessions under a specific parent. Start Codex with `./orca/mcp/codex-with-termix` from a local tmux shell after installing the server dependencies.
