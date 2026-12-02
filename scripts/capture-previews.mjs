import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const rootDir = path.resolve(import.meta.dirname, "..");
const distDir = path.join(rootDir, "dist");
const docsDir = path.join(rootDir, "docs");
fs.mkdirSync(docsDir, { recursive: true });

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
};

const chromePaths = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
];
const chromeExe = chromePaths.find((p) => fs.existsSync(p));
if (!chromeExe) throw new Error("No headless Chrome or Edge executable found.");

const server = http.createServer((req, res) => {
  const urlPath = (req.url || "/").split("?")[0];
  const filePath = path.join(distDir, urlPath === "/" ? "index.html" : urlPath);
  const resolved =
    fs.existsSync(filePath) && fs.statSync(filePath).isFile()
      ? filePath
      : path.join(distDir, "index.html");
  const ext = path.extname(resolved);
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(resolved).pipe(res);
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();

const shots = [
  { query: "?tab=copilot&preset=prompt-injection", budget: 2500, out: path.join(docsDir, "aevum-copilot.png") },
  { query: "?tab=settlement&preset=batch-csv", budget: 2500, out: path.join(docsDir, "aevum-settlement.png") },
  { query: "?tab=reconcile", budget: 2500, out: path.join(docsDir, "aevum-reconcile.png") },
  { query: "?tab=architecture", budget: 2000, out: path.join(docsDir, "aevum-architecture.png") },
];

const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), "aevum-chrome-"));

try {
  for (const shot of shots) {
    const url = `http://127.0.0.1:${port}/${shot.query}`;
    await execFileAsync(chromeExe, [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--hide-scrollbars",
      `--user-data-dir=${tmpProfile}`,
      "--window-size=1440,900",
      `--virtual-time-budget=${shot.budget}`,
      `--screenshot=${shot.out}`,
      url,
    ]);
    const kb = Math.round(fs.statSync(shot.out).size / 1024);
    console.log(`Captured ${path.basename(shot.out)} (${kb} KB)`);
  }
} finally {
  server.close();
  fs.rmSync(tmpProfile, { recursive: true, force: true });
}
