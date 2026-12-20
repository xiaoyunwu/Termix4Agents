const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

// A detached tmux server can page in code long after AppImage unmounts.
// Never overwrite a running server's executable or libraries during an upgrade.
function installTools(source, home) {
  const root = path.join(home, ".local/share/termix4agents/tools");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const hash = createHash("sha256");
  for (const dir of ["bin", "lib"]) {
    for (const file of fs.readdirSync(path.join(source, dir)).sort()) {
      const name = path.join(dir, file);
      const bytes = fs.readFileSync(path.join(source, name));
      hash.update(JSON.stringify([name, bytes.length])).update(bytes);
    }
  }
  const dest = path.join(root, hash.digest("hex"));
  if (!fs.existsSync(dest)) {
    const stage = fs.mkdtempSync(path.join(root, ".install-"));
    try {
      fs.cpSync(source, stage, { recursive: true });
      fs.chmodSync(stage, 0o700);
      try {
        fs.renameSync(stage, dest);
      } catch (err) {
        // Another instance may have published the identical version first.
        if (err.code !== "ENOTEMPTY" && err.code !== "EEXIST") throw err;
      }
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }
  return path.join(dest, "bin");
}

module.exports = { installTools };
