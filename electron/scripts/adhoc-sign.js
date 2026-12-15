// electron-builder afterPack hook: ad-hoc signs the macOS bundle, inside out.
//
// `mac.identity: null` makes electron-builder skip signing, which leaves the
// linker-signed seal inherited from the Electron binary broken ("code has no
// resources but signature indicates they must be present"). macOS treats that
// bundle as damaged and removes it from /Applications. An ad-hoc signature is
// enough to run it; it is not a Developer ID, so every build is a new identity
// for the privacy permissions (Screen Recording, Accessibility).
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) return [];
    return entry.isDirectory() ? walk(full) : [full];
  });
}

function sign(target, extra = []) {
  execFileSync('codesign', ['--force', '--sign', '-', ...extra, target], { stdio: 'inherit' });
}

function frameworkRoot(framework) {
  const versioned = path.join(framework, 'Versions', 'A');
  return fs.existsSync(versioned) ? versioned : framework;
}

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const appInfo = context.packager.appInfo;
  const app = path.join(context.appOutDir, `${appInfo.productFilename}.app`);
  const frameworks = path.join(app, 'Contents', 'Frameworks');
  const entries = fs.readdirSync(frameworks).map((name) => path.join(frameworks, name));

  for (const file of walk(app).filter((f) => /\.(node|dylib)$/.test(f))) sign(file);
  for (const framework of entries.filter((e) => e.endsWith('.framework'))) {
    sign(frameworkRoot(framework));
  }
  for (const helper of entries.filter((e) => e.endsWith('.app'))) sign(helper, ['--deep']);
  sign(app, ['--identifier', appInfo.id]);
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
};
