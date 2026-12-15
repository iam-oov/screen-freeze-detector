// Self-update: decides whether a published GitHub release is newer than the
// running app and which installer it offers.
//
// The app only ever OFFERS an update; installing is a user click, handled by
// main.js (download, checksum, pkexec apt-get, relaunch). A release without a
// Linux installer attached yet (CI still building it) yields an offer with no
// assetUrl, which the packaged Linux app ignores until the .deb shows up.
export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  digest?: string | null;
}

export interface LatestRelease {
  tag_name: string;
  html_url: string;
  assets: ReleaseAsset[];
}

export interface UpdateOffer {
  version: string;
  pageUrl: string;
  assetUrl: string | null;
  sha256: string | null;
}

export interface UpdateFeed {
  latest(): Promise<LatestRelease>;
}

const DEB_SUFFIX = "_amd64.deb";
const SHA256_PREFIX = "sha256:";

export function parseVersion(text: string): number[] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export function isNewer(candidate: string, current: string): boolean {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

export function offerFrom(release: LatestRelease, current: string): UpdateOffer | null {
  if (!isNewer(release.tag_name, current)) return null;
  const deb = release.assets.find((asset) => asset.name.endsWith(DEB_SUFFIX));
  const digest = deb?.digest ?? "";
  return {
    version: parseVersion(release.tag_name)!.join("."),
    pageUrl: release.html_url,
    assetUrl: deb?.browser_download_url ?? null,
    sha256: digest.startsWith(SHA256_PREFIX) ? digest.slice(SHA256_PREFIX.length) : null,
  };
}

export class GithubUpdateFeed implements UpdateFeed {
  private feedUrl: string;

  constructor(feedUrl: string) {
    this.feedUrl = feedUrl;
  }

  async latest(): Promise<LatestRelease> {
    const res = await fetch(this.feedUrl, {
      headers: { Accept: "application/vnd.github+json" },
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`update feed answered ${res.status}`);
    return (await res.json()) as LatestRelease;
  }
}
