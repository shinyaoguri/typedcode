/**
 * `tsx --import <このファイル> cli.ts …` で verify-cli に checkpoint 鍵の差し替え (node-hook.mjs) を登録する (#934 / #916 D2)。
 * helpers/verifyCli.ts の `frozenCheckpointKey` と `checkpointKeysModule` のオプションが付ける。
 */
import { register } from 'node:module';

register('./node-hook.mjs', import.meta.url);
