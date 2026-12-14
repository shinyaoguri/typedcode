import { expect, test } from '@playwright/test';

// #1037 の一時的な確認用 (次のコミットで消す): 1 組だけが落ちたとき、集約 job `e2e` が成功せず、
// build-preview へ進まないことを CI で確かめる。
test('#1037 一時: 1 組だけ落ちたときの集約の確認', () => {
  expect(1).toBe(2);
});
