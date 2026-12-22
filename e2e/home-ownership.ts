import { randomBytes } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

export const DEMO_E2E_HOME_ENV = 'BOTMUX_DEMO_E2E_HOME';
export const DEMO_E2E_TOKEN_ENV = 'BOTMUX_DEMO_E2E_TOKEN';
const OWNER_MARKER = '.botmux-demo-e2e-owner.json';
const HOME_PREFIX = 'botmux-plugin-demo-';
const TOKEN_RE = /^[a-f0-9]{64}$/;

export interface OwnedE2eHome {
  path: string;
  token: string;
}

function markerPath(home: string): string {
  return join(home, OWNER_MARKER);
}

/** Structural ownership proof. HOME-env matching is intentionally checked
 * separately by ownedE2eHomeFromEnv so a parent can clean its own child home. */
export function validateOwnedE2eHome(rawHome: string | undefined, token: string | undefined): OwnedE2eHome | undefined {
  if (!rawHome || !token || !isAbsolute(rawHome) || !TOKEN_RE.test(token)) return undefined;
  const home = resolve(rawHome);
  const temporaryRoot = resolve(tmpdir());
  if (dirname(home) !== temporaryRoot || !basename(home).startsWith(HOME_PREFIX)) return undefined;
  try {
    const homeStat = lstatSync(home);
    if (!homeStat.isDirectory() || homeStat.isSymbolicLink()) return undefined;
    const markerStat = lstatSync(markerPath(home));
    if (!markerStat.isFile() || markerStat.isSymbolicLink()) return undefined;
    const marker = JSON.parse(readFileSync(markerPath(home), 'utf8')) as { schemaVersion?: number; home?: string; token?: string };
    if (marker.schemaVersion !== 1 || marker.home !== home || marker.token !== token) return undefined;
    return { path: home, token };
  } catch {
    return undefined;
  }
}

/** Only the re-exec child with matching HOME, unguessable token and on-disk
 * marker may inherit ownership. Any other inherited value is ignored. */
export function ownedE2eHomeFromEnv(env: NodeJS.ProcessEnv): OwnedE2eHome | undefined {
  const rawHome = env[DEMO_E2E_TOKEN_ENV] && env[DEMO_E2E_HOME_ENV];
  if (!rawHome || !env.HOME || resolve(env.HOME) !== resolve(rawHome)) return undefined;
  return validateOwnedE2eHome(rawHome, env[DEMO_E2E_TOKEN_ENV]);
}

export function createOwnedE2eHome(): OwnedE2eHome {
  const home = mkdtempSync(join(tmpdir(), HOME_PREFIX));
  const token = randomBytes(32).toString('hex');
  try {
    writeFileSync(markerPath(home), `${JSON.stringify({ schemaVersion: 1, home, token })}\n`, {
      mode: 0o600,
      flag: 'wx',
    });
    return { path: home, token };
  } catch (error) {
    // This path came from our own successful mkdtemp, never inherited input.
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
}

/** Revalidate immediately before recursive deletion. Missing/already-removed
 * ownership is a no-op; a mismatched or replaced path is never touched. */
export function removeOwnedE2eHome(owned: OwnedE2eHome): boolean {
  if (!validateOwnedE2eHome(owned.path, owned.token)) return false;
  rmSync(owned.path, { recursive: true, force: true });
  return true;
}
