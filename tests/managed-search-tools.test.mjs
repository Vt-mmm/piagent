import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, it } from "node:test";

import { ensureSearchTools, searchToolPath } from "../packages/piagent-core/managed/toolchain.mjs";

const cleanup = new Set();
afterEach(() => {
  for (const item of cleanup) fs.rmSync(item, { recursive: true, force: true });
  cleanup.clear();
});

// A Pi host whose tools manager has Pi 1.3's signature: ensureTool(tool, onStatus)
// calls onStatus?.(…), so a non-function second argument throws as it does in Pi.
function fakeSdk({ visible = [] } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "piagent-sdk-")));
  cleanup.add(root);
  const bin = path.join(root, "bin");
  fs.mkdirSync(path.join(root, "dist", "utils"), { recursive: true });
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(root, "dist", "utils", "tools-manager.js"), `
import fs from "node:fs";
const bin = ${JSON.stringify(bin)}, visible = new Set(${JSON.stringify(visible)});
export const calls = [];
export function getToolPath(tool) { return visible.has(tool) || fs.existsSync(bin + "/" + tool) ? bin + "/" + tool : null; }
export async function ensureTool(tool, onStatus) {
  calls.push(tool);
  onStatus?.({ type: "info", message: tool + " not found. Downloading..." });
  fs.writeFileSync(bin + "/" + tool, "#!/bin/sh\\n", { mode: 0o755 });
  return bin + "/" + tool;
}
`);
  // Pi 1.12 looks in the bin folder of the current agent home.
  fs.writeFileSync(path.join(root, "dist", "config.js"), `import { fileURLToPath } from "node:url";\nexport const getBinDir = () => fileURLToPath(new URL("../bin", import.meta.url));\n`);
  return { root, bin };
}

it("downloads fd with Pi's current tools-manager signature", async () => {
  const { root, bin } = fakeSdk({ visible: ["rg"] });
  // No bin folder to copy into: fd under /opt/homebrew/bin on the test machine must not skip the download.
  fs.rmSync(path.join(root, "dist", "config.js"));
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "piagent-home-")));
  cleanup.add(home);
  await ensureSearchTools(root, home, 5_000);
  const manager = await import(path.join(root, "dist", "utils", "tools-manager.js"));
  assert.ok(manager.calls.includes("fd"), "fd is fetched when Pi cannot find it");
  assert.equal(searchToolPath("fd", home), path.join(bin, "fd"));
});

it("copies a tool the machine already has into a new agent home instead of downloading it again", async () => {
  const { root, bin } = fakeSdk({ visible: ["rg"] });
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "piagent-home-")));
  cleanup.add(home);
  const own = path.join(home, ".pi", "agent", "bin");
  fs.mkdirSync(own, { recursive: true });
  fs.writeFileSync(path.join(own, "fd"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  await Promise.all([ensureSearchTools(root, home, 5_000), ensureSearchTools(root, home, 5_000)]);
  const manager = await import(path.join(root, "dist", "utils", "tools-manager.js"));
  assert.deepEqual(manager.calls, [], "nothing is downloaded");
  assert.ok(manager.getToolPath("fd"), "Pi finds the copy");
  assert.ok(fs.statSync(path.join(bin, "fd")).mode & 0o111, "the copy runs");
  assert.deepEqual(fs.readdirSync(bin), ["fd"], "no partial file stays behind");
});

it("downloads when the machine's copy cannot be placed in Pi's bin folder", async () => {
  const { root } = fakeSdk({ visible: ["rg"] });
  fs.rmSync(path.join(root, "dist", "config.js"));
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "piagent-home-")));
  cleanup.add(home);
  const own = path.join(home, ".pi", "agent", "bin");
  fs.mkdirSync(own, { recursive: true });
  fs.writeFileSync(path.join(own, "fd"), "#!/bin/sh\n", { mode: 0o755 });
  await ensureSearchTools(root, home, 5_000);
  const manager = await import(path.join(root, "dist", "utils", "tools-manager.js"));
  assert.ok(manager.calls.includes("fd"));
});
