"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
// Private to DroneClassBalance and SoloProgressionBalance. Not a mod API.
const KEY = "evejs.ourMods.privateFittingRuntime";
const LEGACY_HANDSHAKE = "4fc3c37ec83c443c1497a3daba57d7157d05bbe55af3be2d5545b6162398ebc9";
const LOGIN_CALL = /buildTidiSignedFunc\(this\.clientId(?:, \{ accountRole: this\.accountRole \})?\)/g;
const LOGIN_TUPLE = /^[ \t]*\[.*buildTidiSignedFunc\(this\.clientId(?:, \{ accountRole: this\.accountRole \})?\).*, (?:false\], \/\/ func tuple: \[marshaled_code, verification\]|0\],)\r?$/m;
const hash = source => crypto.createHash("sha256").update(String(source).replace(/\r\n/g, "\n")).digest("hex");
// Reviewed native signed-function builders and their client builds.
const LOGIN_BUILDS = new Map([
  [LEGACY_HANDSHAKE, [3396210]],
  ["c84cffe20c00cf075a97daa31ca53c435af4f14c814e46d828760dbbb55fb566", [3396210]],
  ["5e6d7445213c89c8ad58d58ace38ac1f08d6ebfb40f7ef7c4a2491626a8dab15", [3396210]],
  ["7aaa72247049b38d3f656f3b2c602877a8bcf0d9ff0af68f1795ff1327565ba7", [3396210, 3724492]],
  ["c9c35b26438d26e455f10898bad5c67907510543908a760c1e781ae89894036a", [3724492]],
]);
function getRuntimeProfile(root) {
  try {
    const version = JSON.parse(fs.readFileSync(path.join(root, "server/package.json"), "utf8")).version;
    const source = fs.readFileSync(path.join(root, "server/src/network/tcp/handshake.js"), "utf8");
    const digest = hash(source);
    const builds = LOGIN_BUILDS.get(digest);
    if (typeof version !== "string" || !version || !builds || extendSource(source) === null) return null;
    const profile = path.resolve(root, "server/src/network/protocolProfile.js");
    // The reviewed legacy builder predates the separate protocol profile.
    const clientBuild = fs.existsSync(profile)
      ? require(profile).CLIENT_COMPATIBILITY_PROFILE?.clientBuild
      : digest === LEGACY_HANDSHAKE ? 3396210 : null;
    return builds.includes(clientBuild) ? { version, clientBuild } : null;
  } catch (_) { return null; }
}
function extendSource(source) {
  if ([...source.matchAll(LOGIN_CALL)].length !== 1 || !LOGIN_TUPLE.test(source)) return null;
  // Leave the native call intact so another wrapper can compose at the same point.
  const compose = `((packet) => globalThis[Symbol.for("${KEY}")]?.compose(packet) ?? packet)`;
  return source.replace(LOGIN_CALL, call => `${compose}(${call})`);
}
function readBundle(modRoot) {
  const adapter = fs.readFileSync(path.join(modRoot, "client/adapter.py"), "utf8");
  const bootstrap = fs.readFileSync(path.join(modRoot, "client/login.py"), "utf8");
  const fingerprints = JSON.parse(fs.readFileSync(path.join(modRoot, "client/compatibility.json"), "utf8"));
  const bundle = { abi: 1, revision: 9, families: ["droneclassbalance", "soloprogressionbalance"], wireSchema: 1, adapter, bootstrap, fingerprints };
  bundle.digest = bundleDigest(bundle);
  return bundle;
}
function bundleDigest(bundle) {
  return crypto.createHash("sha256").update(JSON.stringify([
    bundle.abi, bundle.revision, [...bundle.families].sort(), bundle.wireSchema,
    bundle.adapter, bundle.bootstrap, bundle.fingerprints,
  ])).digest("hex");
}
function createDelivery(bundle, policyProvider) {
  const source64 = zlib.deflateSync(Buffer.from(bundle.adapter, "utf8"), { level: 9 }).toString("base64");
  return function compose(original) {
    if (!Buffer.isBuffer(original) || original.length <= 5 || original.length > 256 * 1024 + 5 ||
        original[0] !== 0x74 || original.readUInt32LE(1) !== original.length - 5) return original;
    const previous = original.subarray(5).toString("latin1");
    if (!previous.trim() || /[^\x09\x0a\x0d\x20-\x7e]/.test(previous)) return original;
    // Deliver even a null policy: a reconnect must dispose any old controller.
    const policy = policyProvider();
    const policy64 = Buffer.from(JSON.stringify(policy), "utf8").toString("base64");
    const checks64 = Buffer.from(JSON.stringify(bundle.fingerprints), "utf8").toString("base64");
    const source = `_fsc_source64 = '${source64}'\n_fsc_policy64 = '${policy64}'\n_fsc_checks64 = '${checks64}'\n` + bundle.bootstrap;
    const encoded = Buffer.from(source, "utf8").toString("base64");
    const expression = `eval(compile(__import__('base64').b64decode('${encoded}'), '<fitting-simulation-login>', 'exec'), {'__builtins__': __builtins__, '_fsc_context': globals()})`;
    const wrapped = `(lambda _fsc_result: (${expression}, _fsc_result)[1])(${previous})`;
    const data = Buffer.from(wrapped, "ascii");
    if (data.length > 256 * 1024) return original;
    const header = Buffer.alloc(5); header[0] = 0x74; header.writeUInt32LE(data.length, 1);
    return Buffer.concat([header, data]);
  };
}
module.exports = { KEY, getRuntimeProfile, extendSource, readBundle, bundleDigest, createDelivery };
