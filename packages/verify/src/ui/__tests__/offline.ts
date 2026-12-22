/**
 * 外への通信を止めるテスト用の部品 (#1265)。`fetch`・`XMLHttpRequest`・`WebSocket` と、Node の `http` / `https` の要求、TCP の接続を
 * 「呼ばれたことを記録して投げる」形に差し替える。呼ぶ側が例外を握りつぶしても、記録で分かる。
 */

import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';

export interface BlockedNetwork {
  /** 止めた呼び出しの名前。読むと空に戻る */
  takeAttempts(): string[];
  restore(): void;
}

export function blockNetwork(): BlockedNetwork {
  const attempts: string[] = [];
  const undo: Array<() => void> = [];
  const block = (label: string, holder: object, key: string) => {
    const original = Object.getOwnPropertyDescriptor(holder, key);
    // `new` でも呼べるように、アロー関数にしない
    const blocked = () => {
      attempts.push(label);
      throw new Error(`network access is not allowed: ${label}`);
    };
    Object.defineProperty(holder, key, { value: blocked, configurable: true, writable: true });
    undo.push(() => {
      if (original) Object.defineProperty(holder, key, original);
      else Reflect.deleteProperty(holder, key);
    });
  };
  for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket']) block(name, globalThis, name);
  for (const [name, module] of Object.entries({ http, https })) {
    block(`${name}.request`, module, 'request');
    block(`${name}.get`, module, 'get');
  }
  block('net.connect', net.Socket.prototype, 'connect');
  // `import { request } from 'node:https'` で読んだ側にも効かせる
  syncBuiltinESMExports();
  return {
    takeAttempts: () => attempts.splice(0),
    restore: () => {
      for (const restore of undo.reverse()) restore();
      syncBuiltinESMExports();
    },
  };
}
