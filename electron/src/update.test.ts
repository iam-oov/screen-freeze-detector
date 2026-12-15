// Self-update decisions. Run: node --test.
import { test } from "node:test";
import assert from "node:assert/strict";

import { parseVersion, isNewer, offerFrom, type LatestRelease } from "./update.ts";

const DEB_URL =
  "https://github.com/iam-oov/screen-freeze-detector/releases/download/v1.11.0/screensound-electron_1.11.0_amd64.deb";

function release(tag: string, assets: LatestRelease["assets"] = []): LatestRelease {
  return {
    tag_name: tag,
    html_url: `https://github.com/iam-oov/screen-freeze-detector/releases/tag/${tag}`,
    assets,
  };
}

const deb = (digest?: string | null) => ({
  name: "screensound-electron_1.11.0_amd64.deb",
  browser_download_url: DEB_URL,
  digest,
});

test("parseVersion: accepts a tag with or without the v prefix", () => {
  assert.deepEqual(parseVersion("v1.10.0"), [1, 10, 0]);
  assert.deepEqual(parseVersion("1.10.0\n"), [1, 10, 0]);
});

test("parseVersion: anything that is not X.Y.Z is rejected", () => {
  assert.equal(parseVersion("1.10"), null);
  assert.equal(parseVersion("v1.10.0-beta"), null);
  assert.equal(parseVersion("latest"), null);
});

// "1.10.0" < "1.9.3" as text; the comparison must be numeric per part.
test("isNewer: compares numerically, not as text", () => {
  assert.equal(isNewer("v1.10.0", "1.9.3"), true);
  assert.equal(isNewer("v1.9.3", "1.10.0"), false);
});

test("isNewer: the same version or an older one is not an update", () => {
  assert.equal(isNewer("v1.10.0", "1.10.0"), false);
  assert.equal(isNewer("v1.8.0", "1.10.0"), false);
  assert.equal(isNewer("v2.0.0", "1.10.0"), true);
  assert.equal(isNewer("v1.10.1", "1.10.0"), true);
});

test("isNewer: an unreadable version never triggers an update", () => {
  assert.equal(isNewer("nightly", "1.10.0"), false);
  assert.equal(isNewer("v1.11.0", "dev"), false);
});

test("offerFrom: no offer when the published release is not newer", () => {
  assert.equal(offerFrom(release("v1.10.0", [deb()]), "1.10.0"), null);
});

test("offerFrom: a newer release with its installer is installable", () => {
  const digest = "sha256:" + "ab".repeat(32);
  assert.deepEqual(offerFrom(release("v1.11.0", [deb(digest)]), "1.10.0"), {
    version: "1.11.0",
    pageUrl: "https://github.com/iam-oov/screen-freeze-detector/releases/tag/v1.11.0",
    assetUrl: DEB_URL,
    sha256: "ab".repeat(32),
  });
});

test("offerFrom: a newer release still waiting for its installer has no asset", () => {
  const offer = offerFrom(release("v1.11.0"), "1.10.0");
  assert.equal(offer?.version, "1.11.0");
  assert.equal(offer?.assetUrl, null);
});

test("offerFrom: other files in the release are not mistaken for the installer", () => {
  const dmg = { name: "Screen Sound-1.11.0-arm64.dmg", browser_download_url: "https://example.invalid/x.dmg" };
  assert.equal(offerFrom(release("v1.11.0", [dmg]), "1.10.0")?.assetUrl, null);
});

test("offerFrom: a missing or foreign digest means no checksum, not a bad one", () => {
  assert.equal(offerFrom(release("v1.11.0", [deb(null)]), "1.10.0")?.sha256, null);
  assert.equal(offerFrom(release("v1.11.0", [deb("md5:abc")]), "1.10.0")?.sha256, null);
});
