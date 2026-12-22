import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createOwnedE2eHome,
  ownedE2eHomeFromEnv,
  removeOwnedE2eHome,
  validateOwnedE2eHome,
  type OwnedE2eHome,
} from '../e2e/home-ownership.ts';

const cleanup: string[] = [];
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
});

describe('E2E temporary HOME ownership', () => {
  test('accepts only matching HOME, token and marker, and removes the owned tree', () => {
    const owned = createOwnedE2eHome();
    expect(ownedE2eHomeFromEnv({
      BOTMUX_DEMO_E2E_HOME: owned.path,
      BOTMUX_DEMO_E2E_TOKEN: owned.token,
      HOME: owned.path,
    })).toEqual(owned);
    expect(ownedE2eHomeFromEnv({
      BOTMUX_DEMO_E2E_HOME: owned.path,
      BOTMUX_DEMO_E2E_TOKEN: owned.token,
      HOME: join(owned.path, 'different'),
    })).toBeUndefined();
    expect(ownedE2eHomeFromEnv({
      BOTMUX_DEMO_E2E_HOME: owned.path,
      BOTMUX_DEMO_E2E_TOKEN: '0'.repeat(64),
      HOME: owned.path,
    })).toBeUndefined();
    expect(removeOwnedE2eHome(owned)).toBe(true);
    expect(removeOwnedE2eHome(owned)).toBe(false);
  });

  test('ignores an untrusted inherited external HOME and never deletes its sentinel', () => {
    const external = mkdtempSync(join(tmpdir(), 'botmux-demo-untrusted-'));
    cleanup.push(external);
    const sentinel = join(external, 'sentinel.txt');
    writeFileSync(sentinel, 'unchanged\n');
    const forged: OwnedE2eHome = { path: external, token: '1'.repeat(64) };
    expect(ownedE2eHomeFromEnv({
      BOTMUX_DEMO_E2E_HOME: external,
      BOTMUX_DEMO_E2E_TOKEN: forged.token,
      HOME: external,
    })).toBeUndefined();
    expect(removeOwnedE2eHome(forged)).toBe(false);
    expect(readFileSync(sentinel, 'utf8')).toBe('unchanged\n');
  });

  test('rejects marker token changes and symlink replacement without following the target', () => {
    const owned = createOwnedE2eHome();
    const marker = join(owned.path, '.botmux-demo-e2e-owner.json');
    const original = readFileSync(marker, 'utf8');
    writeFileSync(marker, original.replace(owned.token, '2'.repeat(64)));
    expect(validateOwnedE2eHome(owned.path, owned.token)).toBeUndefined();
    expect(removeOwnedE2eHome(owned)).toBe(false);
    writeFileSync(marker, original);

    const external = mkdtempSync(join(tmpdir(), 'botmux-demo-symlink-target-'));
    cleanup.push(external);
    const sentinel = join(external, 'sentinel.txt');
    writeFileSync(sentinel, 'safe\n');
    rmSync(owned.path, { recursive: true, force: true });
    symlinkSync(external, owned.path, 'dir');
    expect(removeOwnedE2eHome(owned)).toBe(false);
    expect(readFileSync(sentinel, 'utf8')).toBe('safe\n');
    rmSync(owned.path, { force: true });
  });
});
