/**
 * p5.js の `loadImage` / `loadJSON` の差し替え (#1296)。node の vm で評価し、p5 は、素材の受け渡しに関わる動きだけを持つ偽物に
 * する (画像の展開の成否はテストが手で決める)。実際の p5 とブラウザでの読み込みは e2e の `p5-sketch.spec.ts` が見る。
 */

import { describe, expect, it, vi } from 'vitest';
import vm from 'node:vm';
import { P5_ASSETS_SOURCE } from '../p5AssetsSource.js';

type Callback = (value: unknown) => void;
interface Loaded {
  path: string;
  onSuccess: Callback;
  onFailure: Callback;
}

/** 知らせた後に投げる例外を、テストの未処理の拒否にしない Promise (ブラウザでは中身を伏せられ、何も起きない) */
class QuietPromise extends Promise<unknown> {
  // biome-ignore lint/suspicious/noThenProperty: Promise の派生
  override then(...args: Parameters<Promise<unknown>['then']>): Promise<never> {
    const next = super.then(...args) as Promise<never>;
    Promise.prototype.then.call(next, undefined, () => {});
    return next;
  }
}

const bytes = (content: string) => new TextEncoder().encode(content);

function sketchWith(files: Record<string, string>) {
  const reported: unknown[] = [];
  const stderr: string[] = [];
  const blobs: { type: string; text: string }[] = [];
  const images: Loaded[] = [];
  const json: unknown[][] = [];
  const pageFetch = () => {};
  const g: Record<string, unknown> = { fetch: pageFetch };
  /** GIF を展開する p5 の代わり。例外を投げると、展開できなかったことになる */
  const decodeGif = vi.fn((_image: Loaded) => {});
  class P5 {
    static Image = class {
      constructor(
        public width: number,
        public height: number
      ) {}
    };
    _decrementPreload = vi.fn();
    loadImage(path: string, onSuccess?: Callback, onFailure?: Callback): unknown {
      const image = { path, onSuccess, onFailure } as Loaded;
      images.push(image);
      if (g.fetch !== pageFetch) {
        const response = (g.fetch as () => { then: (fn: Callback) => void })();
        response.then((r) => {
          const gif = r as { arrayBuffer: () => { then: (fn: () => void) => void } };
          gif.arrayBuffer().then(() => decodeGif(image));
        });
      }
      return 'image from p5';
    }
    loadJSON(...args: unknown[]): unknown {
      json.push(args);
      return 'json from p5';
    }
  }
  const context = vm.createContext({
    g,
    emit: (stream: string, text: string) => stream === 'stderr' && stderr.push(text),
    stringify: JSON.stringify,
    createUrl: (blob: { type: string; text: string }) => `blob:null/${blobs.push(blob)}`,
    Blob: class {
      type: string;
      text: string;
      constructor([part]: [Uint8Array], options: { type: string }) {
        this.type = options.type;
        this.text = new TextDecoder().decode(part);
      }
    },
    TextDecoder,
    reportUncaught: (error: unknown) => reported.push(error),
    Promise: QuietPromise,
  });
  vm.runInContext(P5_ASSETS_SOURCE, context);
  context.useAssets(Object.entries(files).map(([path, content]) => ({ path, bytes: bytes(content) })));
  context.installAssetLoaders(P5);
  const messages = () => reported.map((error) => (error as Error).message);
  return { sketch: new P5(), P5, g, pageFetch, reported, messages, stderr, blobs, images, json, decodeGif };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const MISSING = 'there is no input file with this name';
const BROKEN = 'it is not an image that can be decoded';

describe('loading an input file by its name (#1296)', () => {
  it('hands p5 a URL of the bytes of the file and returns what p5 returns', () => {
    const s = sketchWith({ 'photo.png': 'PNG', 'settings.json': '{"a":1}' });
    const callback = () => {};

    expect(s.sketch.loadImage('photo.png')).toBe('image from p5');
    expect(s.sketch.loadJSON('settings.json', callback)).toBe('json from p5');

    expect(s.images[0]?.path).toBe('blob:null/1');
    expect(s.json).toEqual([['blob:null/2', callback]]);
    expect(s.blobs).toEqual([
      { type: 'application/octet-stream', text: 'PNG' },
      { type: 'application/json', text: '{"a":1}' },
    ]);
  });

  it('finds a file written with a leading ./ or with decomposed characters, as a C program would', () => {
    const s = sketchWith({ 'ガ.png': 'PNG' });

    s.sketch.loadImage('./ガ.png'.normalize('NFD'));

    expect(s.images[0]?.path).toBe('blob:null/1');
  });

  it('makes one URL per file, so that loading it in every frame does not keep adding copies', () => {
    const s = sketchWith({ 'photo.png': 'PNG' });

    s.sketch.loadImage('photo.png');
    s.sketch.loadImage('photo.png');

    expect(s.images.map(({ path }) => path)).toEqual(['blob:null/1', 'blob:null/1']);
  });

  it('labels an SVG file as SVG, the only kind of image a browser does not recognise from the bytes', () => {
    const s = sketchWith({ 'icon.SVG': '<svg/>' });

    s.sketch.loadImage('icon.SVG');

    expect(s.blobs[0]?.type).toBe('image/svg+xml');
  });

  it('leaves a blob URL that the sketch has made itself to p5', () => {
    const s = sketchWith({});

    s.sketch.loadImage('blob:null/mine');
    s.sketch.loadJSON('blob:null/mine');

    expect([s.images[0]?.path, s.json[0]?.[0]]).toEqual(['blob:null/mine', 'blob:null/mine']);
  });

  it('passes the loaded image on to the success callback', () => {
    const s = sketchWith({ 'photo.png': 'PNG' });
    const onSuccess = vi.fn();

    s.sketch.loadImage('photo.png', onSuccess);
    s.images[0]?.onSuccess('loaded');

    expect(onSuccess.mock.calls).toEqual([['loaded']]);
  });
});

describe('an input file that cannot be loaded (#1296)', () => {
  it.each([
    ['a name that was not added', 'other.png', '"other.png"'],
    ['a name that every object has', 'constructor', '"constructor"'],
    ['an external URL', 'https://example.com/a.png', '"https://example.com/a.png"'],
    ['a data URL, cut short', `data:${'x'.repeat(200)}`, `"data:${'x'.repeat(95)}..."`],
  ])('stops with the name and the reason, without asking p5: %s', async (_label, path, name) => {
    const s = sketchWith({ 'photo.png': 'PNG' });

    const image = s.sketch.loadImage(path);
    s.sketch.loadJSON(path);
    await settle();

    expect(image).toMatchObject({ width: 1, height: 1 });
    expect(s.messages()).toEqual([`Cannot load ${name}: ${MISSING}`, `Cannot load ${name}: ${MISSING}`]);
    expect([s.images, s.json]).toEqual([[], []]);
    expect(s.sketch._decrementPreload).not.toHaveBeenCalled();
  });

  it('stops with the reason of the parser when a file is not JSON', async () => {
    const s = sketchWith({ 'settings.json': '{"width":320,' });

    s.sketch.loadJSON('settings.json');
    await settle();

    expect(s.messages()).toEqual([
      expect.stringMatching(/^Cannot load "settings\.json": it is not valid JSON \(.*position 13.*\)$/),
    ]);
    expect(s.json).toEqual([]);
  });

  it('stops when the browser cannot decode the image, and throws so that p5 does not go on to setup()', () => {
    const s = sketchWith({ 'photo.png': 'PNG' });

    s.sketch.loadImage('photo.png');

    const message = `Cannot load "photo.png": ${BROKEN}`;
    expect(() => s.images[0]?.onFailure('event')).toThrow(message);
    expect(s.messages()).toEqual([message]);
  });

  it('reports with the place in the sketch that asked for the file', async () => {
    const s = sketchWith({});
    const askedHere = () => s.sketch.loadJSON('settings.json');

    askedHere();
    await settle();

    expect((s.reported[0] as Error).stack).toContain('askedHere');
  });

  it('goes on after telling the failure callback, once the current call is over, and says the reason in the terminal', async () => {
    const s = sketchWith({ 'settings.json': 'x' });
    const failed: string[] = [];
    const onFailure = (error: unknown) => failed.push((error as Error).message);

    s.sketch.loadImage('other.png', () => {}, onFailure);
    s.sketch.loadJSON('settings.json', () => {}, onFailure);
    expect(failed, 'setup() must not start in the middle of preload()').toEqual([]);
    await settle();

    expect(failed).toEqual([`Cannot load "other.png": ${MISSING}`, expect.stringContaining('not valid JSON')]);
    expect(s.stderr).toEqual(failed.map((message) => `Error: ${message}\n`));
    expect(s.sketch._decrementPreload).toHaveBeenCalledTimes(2);
    expect(s.reported).toEqual([]);
  });
});

describe('a GIF, which p5 decodes itself (#1296)', () => {
  const GIF = { 'loop.gif': 'GIF89a...' };

  it('is given to p5 without leaving the fetch of the page replaced', async () => {
    const s = sketchWith(GIF);
    const onSuccess = vi.fn();
    s.decodeGif.mockImplementation((image) => image.onSuccess('animated'));

    expect(s.sketch.loadImage('loop.gif', onSuccess)).toBe('image from p5');
    expect(s.g.fetch).toBe(s.pageFetch);
    await settle();

    expect(onSuccess.mock.calls).toEqual([['animated']]);
    expect(s.reported).toEqual([]);
  });

  it('stops with its name when p5 throws while decoding it', async () => {
    const s = sketchWith(GIF);
    s.decodeGif.mockImplementation(() => {
      throw new Error('Invalid GIF block');
    });

    s.sketch.loadImage('loop.gif');
    await settle();

    expect(s.messages()).toEqual([`Cannot load "loop.gif": ${BROKEN}`]);
  });

  it('counts as loaded for preload() when the failure callback has taken an exception of the decoder', async () => {
    const s = sketchWith(GIF);
    const onFailure = vi.fn();
    s.decodeGif.mockImplementation(() => {
      throw new Error('Invalid GIF block');
    });

    s.sketch.loadImage('loop.gif', () => {}, onFailure);
    await settle();

    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(s.sketch._decrementPreload).toHaveBeenCalledTimes(1);
  });

  it('is reported once, as a failure only, when several frames are broken', async () => {
    const s = sketchWith(GIF);
    const calls: string[] = [];
    s.decodeGif.mockImplementation((image) => {
      image.onFailure('frame 1');
      image.onFailure('frame 2');
      image.onSuccess('image');
    });

    s.sketch.loadImage(
      'loop.gif',
      () => calls.push('success'),
      () => calls.push('failure')
    );
    await settle();

    expect(calls).toEqual(['failure']);
  });

  it('does not blame the file for an exception of the success callback', async () => {
    const s = sketchWith(GIF);
    const mistake = new Error('mistake in the callback');
    s.decodeGif.mockImplementation((image) => image.onSuccess('image'));

    s.sketch.loadImage('loop.gif', () => {
      throw mistake;
    });
    await settle();

    expect(s.reported).toEqual([mistake]);
  });
});
