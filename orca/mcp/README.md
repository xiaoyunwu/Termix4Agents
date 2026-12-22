# Termix sub-sessions over MCP

Use an MCP client inside a local Termix session to open separate tmux shells, inspect their output and send input. Each shell appears as a regular session under **This computer** on the next host refresh. The parent relationship is visible through MCP. This server uses stdio and opens no network port.

## Start with Codex

From the repository root, install the standalone server dependencies once. Use Node.js 20 or newer, Python 3 and tmux on PATH. The launcher also needs Codex on PATH.

```sh
npm ci --prefix orca/mcp --ignore-scripts
./orca/mcp/codex-with-termix
```

Run the second command in a local tmux shell. Alternatively, in Termix choose **New session → Custom CLI** and enter the absolute path to `orca/mcp/codex-with-termix`. The launcher forwards Codex arguments, leaves global settings alone and does not add `--yolo`. Run `./orca/mcp/codex-with-termix mcp get termix` to check registration.

Try asking Codex to “Create a sub-session called Build, run pwd inside it, and show me the result. Leave the session open.”

## Other MCP clients

Run `node /absolute/path/to/orca/mcp/server.mjs` as a stdio server. Forward the parent shell's `TMUX`, `TMUX_PANE` and, if set, `TMUX_TMPDIR`. For a client running outside tmux, append `--parent NAME` to select an existing local session by exact name. Use the default tmux server for the same OS account as Termix.

| Tool | Arguments | Behavior |
| --- | --- | --- |
| `create_subsession` | `name`, optional absolute `directory` | Creates a detached shell and returns its ID. Defaults to the parent’s active pane directory. |
| `list_subsessions` | None | Returns this parent’s live sub-sessions. |
| `send_subsession` | `id`, `text`, optional `enter` | Types up to 4,096 characters on one line. Pass `enter: true` to submit it. |
| `read_subsession` | `id`, optional `lines` | Reads up to 500 trailing lines, default 50, capped at 65,536 characters. |
| `interrupt_subsession` | `id` | Sends Ctrl+C. |
| `close_subsession` | `id`, `confirm: true` | Stops the entire child session and removes its Termix checkpoint. |

Sub-sessions survive MCP disconnects. Their parent link lasts for the lifetime of the tmux server. A recovered shell after a server restart must be managed from Termix. Read, send and interrupt require a single window and pane. A renamed child keeps its ID. A replacement with the same name gets a different ID.

Only give trusted clients access. Sending input can run arbitrary commands as your local user, including commands outside the parent directory. The parent check prevents accidental targeting through the tools and provides no OS sandbox. Termix history and recovery rules apply, including possible command replay. Avoid secrets in input and treat terminal output as untrusted.

## Test

`npm --prefix orca/mcp test` runs real MCP clients against a disposable tmux socket and temporary home directory.
