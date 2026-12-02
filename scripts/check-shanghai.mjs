// Based on Aevum Starter Kit tools/check-shanghai.mjs (MIT, Copyright 2026 PQA Labs)
import fs from "node:fs";
import path from "node:path";

const CANCUN_ONLY = {
  0x49: "BLOBHASH",
  0x4a: "BLOBBASEFEE",
  0x5c: "TLOAD",
  0x5d: "TSTORE",
  0x5e: "MCOPY",
};

function scanBytecode(hex) {
  const clean = hex.replace(/^0x/, "");
  const buf = Buffer.from(clean, "hex");
  if (buf.length < 2) return [];
  const metaLen = buf.readUInt16BE(buf.length - 2) + 2;
  const end = metaLen < buf.length ? buf.length - metaLen : buf.length;
  const bad = [];
  for (let i = 0; i < end; i++) {
    const op = buf[i];
    if (CANCUN_ONLY[op]) bad.push(`${CANCUN_ONLY[op]}@0x${i.toString(16)}`);
    if (op >= 0x60 && op <= 0x7f) i += op - 0x5f;
  }
  return bad;
}

const artifactsPath = path.join(process.cwd(), "scripts", "artifacts.json");
const artifacts = JSON.parse(fs.readFileSync(artifactsPath, "utf8"));

let checked = 0;
for (const name of ["AevumTreasuryVault", "MockUSD8"]) {
  const entry = artifacts[name];
  for (const kind of ["bytecode", "deployedBytecode"]) {
    checked++;
    const bad = scanBytecode(entry[kind]);
    if (bad.length > 0) {
      console.error(`FAIL ${name}.${kind}: unsupported opcodes for Aevum Shanghai EVM -> ${bad.join(", ")}`);
      process.exit(1);
    }
  }
}
console.log(`PASS: ${checked} bytecode blobs verified Shanghai-safe (0 Cancun/Prague opcodes).`);
