/**
 * runner のテストの偽の `Blob` と `URL` (#1574)。`blob:` の URL の中身を覚え、runner が Worker や `importScripts` に渡した
 * URL (`blob:` か data URL) から、読まれるスクリプトを取り出す。
 */
export class ScriptUrls {
  readonly revoked: string[] = [];
  private readonly blobs = new Map<string, string>();

  /** vm の context に渡す `Blob` と `URL` */
  readonly globals: { Blob: unknown; URL: unknown };

  constructor() {
    const { blobs, revoked } = this;
    class FakeBlob {
      readonly text: string;
      constructor(parts: (string | ArrayBuffer)[]) {
        this.text = parts.map((part) => (typeof part === 'string' ? part : new TextDecoder().decode(part))).join('');
      }
    }
    class FakeURL extends URL {
      static override createObjectURL(blob: Blob | MediaSource): string {
        const url = `blob:null/${blobs.size}`;
        blobs.set(url, (blob as unknown as FakeBlob).text);
        return url;
      }
      static override revokeObjectURL(url: string): void {
        if (url.startsWith('blob:')) revoked.push(url);
      }
    }
    this.globals = { Blob: FakeBlob, URL: FakeURL };
  }

  /** `url` を読んだブラウザが受け取るスクリプト。JavaScript として読めない URL は投げる */
  read(url: string): string {
    const blob = this.blobs.get(url);
    if (blob !== undefined) return blob;
    const body = /^data:text\/javascript;charset=utf-8;base64,([A-Za-z0-9+/]*={0,2})$/.exec(url)?.[1];
    if (body === undefined) throw new Error(`not a script URL: ${url.slice(0, 80)}`);
    return Buffer.from(body, 'base64').toString('utf8');
  }
}
