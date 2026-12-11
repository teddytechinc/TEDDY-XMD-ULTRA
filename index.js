'use strict';
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const AdmZip = require('adm-zip');
const { spawn } = require('child_process');
const express = require('express');

const BOT_NAME = 'TEDDY-XMD-ULTRA';
const APP_DIR = process.cwd();
const ENV_FILE = path.join(APP_DIR, '.env');

function loadEnvFile() {
  if (!fs.existsSync(ENV_FILE)) {
    try { fs.writeFileSync(ENV_FILE, '# Auto-generated environment file\nSESSION_ID=\n'); }
    catch (error) { console.warn('[ENV] Could not create .env:', error.message); }
  }
  if (!fs.existsSync(ENV_FILE)) return;
  for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const separator = trimmed.indexOf('=');
    if (separator < 1) continue;
    const key = trimmed.slice(0, separator).trim();
    const value = trimmed.slice(separator + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
    if (!process.env[key]) process.env[key] = value;
  }
}
loadEnvFile();

const LAUNCHER_CONFIG = Object.freeze({ BACKEND_REPO_BRANCH: 'main', BACKEND_REPO_NAME: 'Teddyxmdbackend', BACKEND_REPO_OWNER: 'imteddytech' });
for (const [key, value] of Object.entries(LAUNCHER_CONFIG)) if (!process.env[key] && value) process.env[key] = value;
const REPO_OWNER = process.env.BACKEND_REPO_OWNER;
const REPO_NAME = process.env.BACKEND_REPO_NAME;
const REPO_BRANCH = process.env.BACKEND_REPO_BRANCH;
const TEMP_DIR = path.join(APP_DIR, '.npm', 'xcache', 'teddy-backend');
const ZIP_PATH = path.join(TEMP_DIR, 'backend.zip');
const PORT = Number(process.env.PORT || 3000);
let botProcess = null, botStatus = 'starting', botError = null;
const app = express();
app.get('/', (_req, res) => res.status(200).send(`<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>${BOT_NAME}</title></head><body style="margin:0;background:#080d18;color:#e8f0ff;font:16px Arial;display:grid;min-height:100vh;place-items:center"><main style="text-align:center"><h1>🐻 ${BOT_NAME}</h1><p>Bot status: <b>${botStatus}</b></p></main></body></html>`));
app.get('/health', (_req, res) => res.status(botStatus === 'running' ? 200 : 503).json({ name: BOT_NAME, status: botStatus, error: botError }));
const server = app.listen(PORT, '0.0.0.0', () => console.log(`[WEB] Launcher listening on ${PORT}`));
async function downloadAndExtract() {
  if (!REPO_OWNER || !REPO_NAME || !REPO_BRANCH) {
    throw new Error('Backend repository settings are missing. Check BACKEND_REPO_OWNER, BACKEND_REPO_NAME and BACKEND_REPO_BRANCH.');
  }
  fs.rmSync(TEMP_DIR, { recursive: true, force: true });
  fs.mkdirSync(TEMP_DIR, { recursive: true });
  const url = `https://codeload.github.com/${encodeURIComponent(REPO_OWNER)}/${encodeURIComponent(REPO_NAME)}/zip/refs/heads/${encodeURIComponent(REPO_BRANCH)}`;
  console.log('[DOWNLOAD] Fetching public backend archive...');
  const response = await axios.get(url, { responseType: 'arraybuffer', timeout: 120000, maxContentLength: 250 * 1024 * 1024, headers: { 'User-Agent': 'TEDDY-XMD-Frontend' } });
  fs.writeFileSync(ZIP_PATH, response.data); new AdmZip(ZIP_PATH).extractAllTo(TEMP_DIR, true); fs.rmSync(ZIP_PATH, { force: true });
  const found = [];
  function walk(dir, depth) {
    if (depth > 5) return;
    let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    if (entries.some(x => x.isFile() && x.name === 'package.json') && entries.some(x => x.isFile() && x.name === 'index.js')) found.push(dir);
    for (const x of entries) if (x.isDirectory() && !['node_modules', '.git'].includes(x.name)) walk(path.join(dir, x.name), depth + 1);
  }
  walk(TEMP_DIR, 0); if (!found.length) throw new Error('Could not find backend folder containing package.json and index.js.');
  found.sort((a,b) => a.length-b.length); return found[0];
}
async function resolveGithubDependency(spec, backendDir, dependencyName) {
  // Heroku's npm policy blocks both Git and remote-tarball dependency specs.
  // Download the public GitHub source ourselves, then install it as a local file dependency.
  let match = spec.match(/^(?:github:|https?:\/\/github\.com\/)([^/]+)\/([^/#]+?)(?:\.git)?(?:#(.+))?$/i);
  if (!match) match = spec.match(/^git\+https:\/\/github\.com\/([^/]+)\/([^/#]+?)(?:\.git)?(?:#(.+))?$/i);
  if (!match) return null;

  const owner = match[1], repo = match[2], requestedRef = match[3];
  let ref = requestedRef;
  if (!ref) {
    const meta = await axios.get(`https://api.github.com/repos/${owner}/${repo}`, {
      timeout: 30000,
      headers: { 'User-Agent': 'TEDDY-XMD-Frontend', Accept: 'application/vnd.github+json' }
    });
    ref = meta.data.default_branch || 'main';
  }

  const vendorRoot = path.join(backendDir, '.teddy-vendor');
  const safeName = dependencyName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const packageDir = path.join(vendorRoot, safeName);
  const archivePath = path.join(vendorRoot, `${safeName}.zip`);
  const extractDir = path.join(vendorRoot, `${safeName}-extract`);
  fs.rmSync(packageDir, { recursive: true, force: true });
  fs.rmSync(extractDir, { recursive: true, force: true });
  fs.mkdirSync(vendorRoot, { recursive: true });

  const archiveUrl = `https://api.github.com/repos/${owner}/${repo}/zipball/${encodeURIComponent(ref)}`;
  console.log(`[INSTALL] Downloading GitHub source for ${dependencyName} (${owner}/${repo}#${ref})...`);
  const response = await axios.get(archiveUrl, {
    responseType: 'arraybuffer',
    timeout: 120000,
    maxContentLength: 250 * 1024 * 1024,
    headers: { 'User-Agent': 'TEDDY-XMD-Frontend', Accept: 'application/vnd.github+json' }
  });
  fs.writeFileSync(archivePath, response.data);
  fs.mkdirSync(extractDir, { recursive: true });
  new AdmZip(archivePath).extractAllTo(extractDir, true);
  fs.rmSync(archivePath, { force: true });

  let roots = fs.readdirSync(extractDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => path.join(extractDir, entry.name));
  let sourceDir = roots.find(dir => fs.existsSync(path.join(dir, 'package.json')));
  if (!sourceDir && fs.existsSync(path.join(extractDir, 'package.json'))) sourceDir = extractDir;
  if (!sourceDir) throw new Error(`GitHub dependency ${dependencyName} has no package.json.`);

  fs.renameSync(sourceDir, packageDir);
  fs.rmSync(extractDir, { recursive: true, force: true });
  return `file:./.teddy-vendor/${safeName}`;
}

async function patchGitDependencies(backendDir) {
  const file = path.join(backendDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
  let changed = false;
  for (const group of ['dependencies', 'optionalDependencies']) {
    const deps = pkg[group] || {};
    for (const [name, spec] of Object.entries(deps)) {
      if (typeof spec !== 'string') continue;
      if (/^(github:|git\+https:\/\/github\.com\/|https:\/\/github\.com\/)/i.test(spec)) {
        const localPath = await resolveGithubDependency(spec, backendDir, name);
        if (localPath) {
          console.log(`[INSTALL] Using locally downloaded source for ${name}; no remote npm dependency.`);
          deps[name] = localPath;
          changed = true;
        }
      }
    }
  }
  if (changed) {
    fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
    // Regenerate the lockfile so it cannot restore the original remote dependency.
    for (const lock of ['package-lock.json', 'npm-shrinkwrap.json']) fs.rmSync(path.join(backendDir, lock), { force: true });
  }
}
function run(command, args, cwd) {
  return new Promise((resolve, reject) => {
    console.log(`[INSTALL] ${command} ${args.join(' ')} in backend...`);
    const child = spawn(command, args, { cwd, env: process.env, stdio: 'inherit' });
    child.once('error', reject); child.once('close', code => code === 0 ? resolve() : reject(new Error(`${command} exited with code ${code}`)));
  });
}
async function start() {
  try {
    console.log(`[INIT] Starting ${BOT_NAME}...`); loadEnvFile();
    const backendDir = await downloadAndExtract();
    const localSettings = path.join(APP_DIR, 'settings.js');
    if (fs.existsSync(localSettings)) { fs.copyFileSync(localSettings, path.join(backendDir, 'settings.js')); console.log('[SETTINGS] settings.js copied.'); }
    const pkg = JSON.parse(fs.readFileSync(path.join(backendDir, 'package.json'), 'utf8'));
    if (!pkg.scripts || !pkg.scripts.start) throw new Error('Backend package.json has no start script.');
    await patchGitDependencies(backendDir);
    await run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], backendDir);
    console.log(`[LAUNCH] Starting ${BOT_NAME} backend...`);
    botStatus = 'starting';
    botProcess = spawn('npm', ['start'], {
      cwd: backendDir,
      env: { ...process.env },
      stdio: 'inherit'
    });
    botProcess.once('spawn', () => {
      botStatus = 'running';
      console.log('[BOT] Backend start command launched.');
    });
    botProcess.once('error', error => {
      botStatus = 'error';
      botError = error.message;
      console.error('[BOT]', error.message);
      process.exitCode = 1;
      server.close();
    });
    botProcess.once('exit', (code, signal) => {
      botStatus = code === 0 ? 'stopped' : 'error';
      if (code !== 0) botError = `Backend exited with code ${code === null ? 'unknown' : code}`;
      console.error(`[BOT] exited code=${code}, signal=${signal || 'none'}`);
      if (code !== 0) process.exitCode = 1;
      server.close();
    });
  } catch (e) { botStatus = 'error'; botError = e.message; console.error('[FATAL]', e.stack || e.message); process.exitCode = 1; server.close(); }
}
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  if (botProcess && !botProcess.killed) botProcess.kill('SIGTERM');
  server.close(() => process.exit(0));
  const forceExit = setTimeout(() => process.exit(0), 8000);
  if (typeof forceExit.unref === 'function') forceExit.unref();
}
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown); start();
