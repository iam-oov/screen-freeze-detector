// Self-update, main-process side: downloads the installer a release offers and
// installs it. Only ever runs on a user click (the renderer decides what to
// offer, see src/update.ts).
//
// Linux: `pkexec apt-get install` of the .deb, then relaunch.
// macOS: unzip the .app, check its signature, and hand the swap to a detached
// shell script that waits for this process to exit, because a running bundle
// cannot replace itself. The app is ad-hoc signed, so macOS asks for Screen
// Recording and Accessibility again after every update.
const { execFile, spawn } = require('child_process');
const { createHash } = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = 'iam-oov/screen-freeze-detector';
const FEED = `https://api.github.com/repos/${REPO}/releases/latest`;
const PAGE_PREFIX = `https://github.com/${REPO}/releases/`;
const ASSET_PREFIX = `${PAGE_PREFIX}download/`;
const PKEXEC_DISMISSED = 126;

const SWAP_SCRIPT = `
while kill -0 "$1" 2>/dev/null; do sleep 0.2; done
rm -rf "$2.previous"
mv "$2" "$2.previous" || exit 1
if ditto "$3" "$2"; then
  rm -rf "$2.previous"
else
  rm -rf "$2"
  mv "$2.previous" "$2"
fi
xattr -dr com.apple.quarantine "$2" 2>/dev/null
open "$2"
`;

function run(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, (err, _stdout, stderr) => {
      if (!err) return resolve();
      const failure = new Error((stderr || err.message).trim().split('\n').pop());
      failure.code = err.code;
      reject(failure);
    });
  });
}

async function download(assetUrl, sha256, suffix) {
  if (!assetUrl.startsWith(ASSET_PREFIX) || !assetUrl.endsWith(suffix)) {
    throw new Error('unexpected installer address');
  }
  const res = await fetch(assetUrl);
  if (!res.ok) throw new Error(`download answered ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (sha256 && createHash('sha256').update(data).digest('hex') !== sha256) {
    throw new Error('the downloaded installer does not match its checksum');
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screensound-update-'));
  const file = path.join(dir, path.basename(new URL(assetUrl).pathname));
  fs.writeFileSync(file, data);
  return file;
}

async function installDeb(app, file) {
  try {
    await run('pkexec', ['env', 'DEBIAN_FRONTEND=noninteractive', 'apt-get', 'install', '-y', file]);
  } catch (e) {
    throw e.code === PKEXEC_DISMISSED ? new Error('cancelled') : e;
  }
  app.relaunch();
}

function installedBundle() {
  const bundle = path.resolve(process.execPath, '..', '..', '..');
  if (!bundle.endsWith('.app')) throw new Error('cannot locate the installed app');
  if (bundle.includes('/AppTranslocation/')) {
    throw new Error('move the app to the Applications folder before updating');
  }
  try {
    fs.accessSync(path.dirname(bundle), fs.constants.W_OK);
  } catch {
    throw new Error(`no permission to replace the app in ${path.dirname(bundle)}`);
  }
  return bundle;
}

async function stageMacApp(zip) {
  const dir = path.join(path.dirname(zip), 'app');
  await run('ditto', ['-x', '-k', zip, dir]);
  const name = fs.readdirSync(dir).find((entry) => entry.endsWith('.app'));
  if (!name) throw new Error('the download holds no app');
  const staged = path.join(dir, name);
  await run('codesign', ['--verify', '--deep', '--strict', staged]);
  return staged;
}

async function installMacApp(_app, file) {
  const bundle = installedBundle();
  const staged = await stageMacApp(file);
  spawn('/bin/sh', ['-c', SWAP_SCRIPT, 'sh', String(process.pid), bundle, staged], {
    detached: true,
    stdio: 'ignore',
  }).unref();
}

const INSTALLERS = {
  linux: { suffix: '_amd64.deb', install: installDeb },
  darwin: { suffix: `-${process.arch}-mac.zip`, install: installMacApp },
};

function registerUpdater({ app, ipcMain, shell }) {
  const installer = app.isPackaged ? INSTALLERS[process.platform] : undefined;

  ipcMain.handle('get-update-config', () => ({
    feedUrl: process.env.SCREENSOUND_UPDATE_FEED || FEED,
    canInstall: Boolean(installer),
    assetSuffix: installer ? installer.suffix : null,
    platform: process.platform,
  }));

  ipcMain.handle('open-release-page', (_e, url) => {
    if (typeof url === 'string' && url.startsWith(PAGE_PREFIX)) shell.openExternal(url);
  });

  ipcMain.handle('install-update', async (_e, { assetUrl, sha256 }) => {
    if (!installer) return { ok: false, error: 'this build cannot install updates' };
    try {
      await installer.install(app, await download(assetUrl, sha256, installer.suffix));
    } catch (e) {
      return { ok: false, error: e.message };
    }
    app.exit(0);
    return { ok: true };
  });
}

module.exports = { registerUpdater };
