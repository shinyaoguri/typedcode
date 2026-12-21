/**
 * 授業・課題の教材の中身を置く IndexedDB (ADR-0715 / #1257)。fake-indexeddb の上で、SHA-256 で引けること、作業スペース
 * ごとに DB が分かれること、1 つでも書けなければ何も書かないこと、接続を残さないことを見る。
 */

import { IDBDatabase, IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { workspaceNamespace } from '../../core/workspace.js';
import { ClassMaterialStore } from '../ClassMaterialStore.js';

const WEEK_1 = workspaceNamespace('class', 'week-1', 'classroom');
const WEEK_2 = workspaceNamespace('class', 'week-2', 'classroom');
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const bytes = (text: string) => new TextEncoder().encode(text);

let factory: IDBFactory;
beforeEach(() => {
  factory = new IDBFactory();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('ClassMaterialStore (ADR-0715)', () => {
  it('reads back exactly the bytes it wrote, by their SHA-256', async () => {
    const whole = bytes('#10\n20\n#');
    await ClassMaterialStore.putAll([{ sha256: SHA_A, bytes: whole.subarray(1, 7) }], { namespace: WEEK_1, factory });

    const read = await ClassMaterialStore.get(SHA_A, { namespace: WEEK_1, factory });

    expect(read && new TextDecoder().decode(read)).toBe('10\n20\n');
  });

  it('answers null for a SHA-256 it does not hold', async () => {
    await ClassMaterialStore.putAll([{ sha256: SHA_A, bytes: bytes('x') }], { namespace: WEEK_1, factory });
    expect(await ClassMaterialStore.get(SHA_B, { namespace: WEEK_1, factory })).toBeNull();
  });

  it('keeps the materials of each workspace in a database of its own', async () => {
    await ClassMaterialStore.putAll([{ sha256: SHA_A, bytes: bytes('x') }], { namespace: WEEK_1, factory });

    expect(await ClassMaterialStore.get(SHA_A, { namespace: WEEK_2, factory })).toBeNull();
    expect((await factory.databases()).map(({ name }) => name).sort()).toEqual([
      `typedcode-class-materials${WEEK_1}`,
      `typedcode-class-materials${WEEK_2}`,
    ]);
  });

  it('writes none of the materials when one of them cannot be written', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = { sha256: undefined as unknown as string, bytes: bytes('y') };

    await expect(
      ClassMaterialStore.putAll([{ sha256: SHA_A, bytes: bytes('x') }, broken], { namespace: WEEK_1, factory })
    ).rejects.toThrow('Failed to save the class materials');

    expect(await ClassMaterialStore.get(SHA_A, { namespace: WEEK_1, factory })).toBeNull();
  });

  it('closes the connection it opens for each operation, so it holds nothing open between operations', async () => {
    const opens = vi.spyOn(factory, 'open');
    const closes = vi.spyOn(IDBDatabase.prototype, 'close');

    await ClassMaterialStore.putAll([{ sha256: SHA_A, bytes: bytes('x') }], { namespace: WEEK_1, factory });
    await ClassMaterialStore.get(SHA_A, { namespace: WEEK_1, factory });

    expect([opens.mock.calls.length, closes.mock.calls.length]).toEqual([2, 2]);
  });
});
