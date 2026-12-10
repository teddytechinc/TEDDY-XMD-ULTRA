'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawn } = require('child_process');
const AdmZip = require('adm-zip');
const express = require('express');

const APP_NAME = 'TEDDY-XMD';
const REPO_OWNER = process.env.BACKEND_REPO_OWNER || 'imteddytech';
const REPO_NAME = process.env.BACKEND_REPO_NAME || 'Teddyxmdbackend';
const REPO_BRANCH = process.env.BACKEND_REPO_BRANCH || 'main';
const ROOT = __dirname;
const CACHE_DIR = path.join(ROOT, '.teddy-backend');
const ZIP_FILE = path.join(ROOT, '.teddy-backend.zip');
const PORT = Number(process.env.PORT || 3000);

const app = express();
let botProcess = null;
let bootState = 'starting';
let bootError = null;

app.get('/', (_req, res) => res.status(200).json({
  name: APP_NAME,
  status: bootState,
  backend: 'public source, downloaded at runtime',
  error: bootError
}));
app.get('/health', (_req, res) => res.status(bootState === 'running' ? 200 : 503).json({
  status: bootState,
  error: bootError
}));
const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`[WEB] ${APP_NAME} launcher health server listening on ${PORT}`);
});

function downloadBackendRepo() {
  const archiveUrl = `https://codeload.github.com/${REPO_OWNER}/${REPO_NAME}/zip/refs/heads/${encodeURIComponent(REPO_BRANCH)}`;

  function requestArchive(url, redirects = 0) {
    return new Promise((resolve, reject) => {
      if (redirects > 5) return reject(new Error('Too many redirects while downloading the backend.'));
      const request = https.get(url, {
        headers: { 'User-Agent': 'TEDDY-XMD-Frontend-Launcher' }
      }, response => {
        if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
          const location = response.headers.location;
          response.resume();
          if (!location || !location.startsWith('https://')) {
            return reject(new Error('GitHub returned an invalid archive redirect.'));
          }
          return requestArchive(location, redirects + 1).then(resolve, reject);
        }
        if (response.statusCode !== 200) {
          let body = '';
          response.setEncoding('utf8');
          response.on('data', chunk => body += chunk);
          response.on('end', () => reject(new Error(`Public GitHub archive download failed (HTTP ${response.statusCode}): ${body.slice(0, 300)}`)));
          return;
        }
        const file = fs.createWriteStream(ZIP_FILE);
        response.pipe(file);
        file.on('finish', () => file.close(resolve));
        file.on('error', reject);
      });
      request.on('error', reject);
    });
  }
  return requestArchive(archiveUrl);
}

function locateBackendRoot() {
  const candidates = [];
  function walk(dir, depth) {
    if (depth > 3) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (entries.some(e => e.isFile() && e.name === 'package.json') &&
        entries.some(e => e.isFile() && e.name === 'index.js')) candidates.push(dir);
    for (const entry of entries) {
      if (entry.isDirectory() && !['node_modules', '.git'].includes(entry.name)) {
        walk(path.join(dir, entry.name), depth + 1);
      }
    }
  }
  walk(CACHE_DIR, 0);
  if (!candidates.length) throw new Error('Downloaded backend archive does not contain package.json and index.js.');
  candidates.sort((a, b) => a.length - b.length);
  return candidates[0];
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    console.log(`[INSTALL] Running ${command} ${args.join(' ')}`);
    const child = spawn(command, args, {
      cwd: options.cwd || ROOT,
      env: process.env,
      stdio: 'inherit',
      shell: false
    });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error(`${command} exited with code ${code}`)));
  });
}

async function start() {
  try {
    console.log(`[INIT] Starting ${APP_NAME} backend launcher`);
    if (fs.existsSync(CACHE_DIR)) fs.rmSync(CACHE_DIR, { recursive: true, force: true });
    fs.mkdirSync(CACHE_DIR, { recursive: true });

    console.log(`[DOWNLOAD] Fetching public backend ${REPO_OWNER}/${REPO_NAME} (credentials hidden)`);
    await downloadBackendRepo();
    new AdmZip(ZIP_FILE).extractAllTo(CACHE_DIR, true);
    fs.rmSync(ZIP_FILE, { force: true });

    const backendDir = locateBackendRoot();
    console.log('[REPO] Backend downloaded and extracted.');
    const packageJson = JSON.parse(fs.readFileSync(path.join(backendDir, 'package.json'), 'utf8'));
    if (!packageJson.scripts || !packageJson.scripts.start) {
      throw new Error('Backend package.json is missing a start script.');
    }

    const lockPath = path.join(backendDir, 'package-lock.json');
    const installArgs = fs.existsSync(lockPath)
      ? ['ci', '--omit=dev', '--no-audit', '--no-fund']
      : ['install', '--omit=dev', '--no-audit', '--no-fund'];
    console.log('[INSTALL] Installing backend dependencies (Git is not required for codeload URL dependencies).');
    await run('npm', installArgs, { cwd: backendDir });

    console.log('[LAUNCH] Starting TEDDY-XMD backend...');
    botProcess = spawn(process.execPath, ['index.js'], {
      cwd: backendDir,
      env: { ...process.env },
      stdio: 'inherit'
    });
    botProcess.once('error', err => {
      bootState = 'error';
      bootError = err.message;
      console.error('[BOT] Failed to start:', err.message);
    });
    botProcess.once('exit', (code, signal) => {
      bootState = 'stopped';
      console.error(`[BOT] Backend exited (code=${code}, signal=${signal || 'none'}).`);
      if (code !== 0 && code !== null) process.exitCode = 1;
      server.close();
    });
    bootState = 'running';
  } catch (error) {
    bootState = 'error';
    bootError = error.message;
    console.error('[FATAL]', error.message);
    process.exitCode = 1;
    server.close();
  }
}

process.on('SIGTERM', () => {
  console.log('[SHUTDOWN] Stopping TEDDY-XMD...');
  if (botProcess && !botProcess.killed) botProcess.kill('SIGTERM');
  server.close(() => process.exit(0));
});
process.on('SIGINT', () => {
  if (botProcess && !botProcess.killed) botProcess.kill('SIGINT');
  server.close(() => process.exit(0));
});

start();
