# Orca Workspace

The Hosts sidebar opens after Tailscale sign-in. Under **This computer**, choose **+** to open the New session dialog. Enter a label, click **Home directory** to pick a starting folder if needed, and select an agent. The default **None (raw tmux)** starts a normal shell in the launch directory without a CLI or instruction. Codex and Claude Code prefill an editable command. Codex defaults to `codex --yolo`, which skips approvals and disables sandboxing. Remove `--yolo` before starting to use your normal Codex settings. Sign in through the selected CLI if prompted. Existing CLI logins are reused. Older Claude versions handle sign-in inside the interactive session. Custom CLI accepts another executable and handles its own login. An optional instruction is passed as one final argument. Leave it empty for an interactive start. Use simple space-separated CLI flags. Shell quoting, pipelines and redirection are unsupported. Avoid secrets in prompts or command arguments because local process listings and tmux can expose them.

In a terminal, **Ctrl+C** copies selected text and **Ctrl+V** pastes. With no selection, **Ctrl+C** interrupts the running command. **Ctrl+Shift+C** and **Ctrl+Shift+V** still work. On macOS, use **Command+C** and **Command+V**. Right-click in the terminal for **Copy** and **Paste**. If a terminal program captures mouse input, hold Shift while dragging to select text.

Each session opens in its own tab. Attaching leaves one blank row at the bottom of the session, including in other clients attached to it. This setting lasts until changed or the session ends. Select an open session in Hosts to focus its tab. Click the × beside a tab name to detach only that client. Selecting the label reconnects without restarting the CLI. After the CLI exits, a login shell remains in that session. Deleting a local session stops its running work.

Launching Termix and completing Tailscale login also enables incoming Tailscale SSH as the current Linux user while the app runs. Authorized peers can open a full shell as that user. The tailnet must permit SSH and TCP port 22. Quitting the app ends this access and leaves tmux running.

After each Tailscale login the sidebar discovers Linux computers advertising Tailscale SSH. Your online computers expand automatically. Remote access requires the same Linux username on both machines, Tailscale SSH enabled on the remote computer, and a policy permitting that connection. Choose **Verify access with Tailscale** if the remote policy requires a browser check. Termix checks the remote host key and uses no SSH password on this path. Choose a session once to attach. With the view open, restarting Termix reconnects to the same live session after sign-in. Closing the last tab clears the selection.

To include a saved SSH host using its existing credentials, enable **Show in Orca** in its host settings. Open and close are the only remote session controls. Terminal input still has the SSH account's permissions. The prototype supports Linux and the user's default tmux socket.

## Shell history

In a new or recovered local Bash session, press Up or Ctrl+R to recall commands, even after the tmux server restarts. Termix saves Bash commands and their working directory as they start. Tabs for different sessions keep separate histories. Renaming a session preserves its identity. Closing the tab keeps the history. Deleting the session through Termix removes it.

History is plain text. Avoid putting secrets in command lines. Bash startup files can override HISTFILE, HISTCONTROL or PROMPT_COMMAND. Shells already running before this update keep their current history settings. Agents and remote shells manage their own input history.

## Local recovery

Termix saves the local tmux layout and directories when you create or delete a session. At startup it checks the server and restarts saved sessions as shells if the server is down. Changes made directly in tmux between these events can be saved manually with `termix-recover save`. The desktop also checks automatically if the live session list disappears. It leaves a running server alone. Use **Delete** in Termix to permanently remove a checkpoint. Closing a shell directly may leave it eligible for recovery.

### Automatic command replay

When Termix recreates a local Bash session after tmux stops, it runs the last saved command once in the active pane. This includes completed commands, so **their side effects can happen again**. Reconnecting to a live session never triggers replay. New sessions start with empty history, even if you reuse a deleted label.

The command runs in its recorded directory. Older history uses the checkpoint directory. If that directory is unavailable, Termix skips replay. Plain `exit` and `logout` are skipped. Shell configuration can override the history hooks. With an existing Bash DEBUG trap, history is saved when the prompt returns. Agent instructions and remote shell input are outside this feature.
