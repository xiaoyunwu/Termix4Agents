const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { createClient } = require("../../electron/orca-tailscale.cjs");

for (const platform of new Set([process.platform, "darwin"]))
  test(`a cached online device must reauthenticate on each startup on ${platform}`, async (t) => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "termix-login-"));
    const opened = [];
    const data = path.join(bin, "private");
    fs.mkdirSync(data);
    fs.writeFileSync(path.join(data, "state"), "existing");
    const write = (file, text) =>
      fs.writeFileSync(path.join(bin, file), text, { mode: 0o700 });
    write(
      "tailscaled",
      `#!/bin/sh
if [ "$1" = --version ]; then echo 1.106.6-termix;exit;fi
[ "$2" = "--config=${data}/startup.json" ] || exit 1
if [ "${platform}" = darwin ]; then
  [ "$TS_PARENT_DEATH_FD" = 3 ] || exit 1
  read -r line <&3
  exit
fi
exec sleep 120
`,
    );
    write(
      "tailscale",
      `#!/bin/sh
cd "${bin}"
[ "$1" = "--socket=${data}/daemon.sock" ] || exit 1
if [ "$2" = status ]; then cat status;exit;fi
if [ "$2" = set ]; then
  [ "$3 $4" = "--ssh --shields-up=false" ] || exit 1
  echo ssh >> enabled
  exit
fi
[ "$2" = up ] || exit 1
case "$*" in *--shields-up*--ssh=false*) ;; *) exit 1;; esac
case "$*" in *--force-reauth*) ;; *) exit 1;; esac
cat link
while [ ! -e success ]; do sleep .05; done
`,
    );
    const set = (BackendState) =>
      write(
        "status",
        JSON.stringify({
          BackendState,
          Self: { Online: true, UserID: 47 },
          User: {
            47: { DisplayName: "Sam Lee", LoginName: "sam@example.com" },
          },
          AuthURL: "https://login.tailscale.com/a/stale",
        }),
      );
    const start = () =>
      createClient({ bin, data, platform, open: (url) => opened.push(url) });
    let client = start();
    t.after(() => {
      client.stop();
      fs.rmSync(bin, { recursive: true, force: true });
    });
    set("Running");
    write(
      "link",
      JSON.stringify({ AuthURL: "https://login.tailscale.com.invalid/a/test" }),
    );
    assert.equal(await client.status(), "login");
    assert.equal(await client.connect(), "error");
    assert.deepEqual(opened, []);
    const link = "https://login.tailscale.com/a/new";
    write("link", JSON.stringify({ AuthURL: link }, null, 2));
    assert.deepEqual(await Promise.all([client.connect(), client.connect()]), [
      "waiting",
      "waiting",
    ]);
    assert.equal(await client.status(), "waiting");
    assert.deepEqual(opened, [link]);
    assert.equal(client.profile(), undefined);
    set("NeedsMachineAuth");
    assert.equal(await client.status(), "approval");
    const enabled = path.join(bin, "enabled");
    assert.equal(fs.existsSync(enabled), false);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(data, "startup.json"), "utf8")),
      {
        version: "alpha0",
        locked: false,
        enabled: false,
        runSSHServer: false,
        shieldsUp: true,
      },
    );
    set("Running");
    write("success", "");
    await delay(150);
    assert.equal(await client.status(), "connected");
    assert.equal(await client.status(), "connected");
    assert.equal(fs.readFileSync(enabled, "utf8"), "ssh\n");
    assert.deepEqual(client.profile(), {
      id: "47",
      name: "Sam Lee",
      login: "sam@example.com",
    });
    client.stop();
    client = start();
    fs.unlinkSync(path.join(bin, "success"));
    assert.equal(await client.status(), "login");
    assert.equal(await client.connect(), "waiting");
    assert.deepEqual(opened, [link, link]);
    assert.equal(fs.readFileSync(enabled, "utf8"), "ssh\n");
  });
