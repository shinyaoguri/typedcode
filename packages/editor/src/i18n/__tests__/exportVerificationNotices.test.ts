/**
 * 書き出した後の自己検証の通知の文面 (#1184)。
 *
 * 自己検証が見るのは証明だけで、ZIP のソースや画像とは照合しない。成功の通知がその範囲を言うこと、不合格と
 * 「検証を行えなかった」が、どちらもダウンロードは済んでいると伝え、互いに取り違えない文であることを見る。
 */

import { describe, expect, it } from 'vitest';
import { en } from '../translations/en';
import { ja } from '../translations/ja';

describe('export verification notices', () => {
  it('say on success, in both languages, how many proofs were verified and that sources and images were not compared', () => {
    expect(ja.export.zipSuccessVerified).toMatch(/証明\$\{count\}件の検証はOK.*ソースや画像との照合は行っていません/);
    expect(en.export.zipSuccessVerified).toMatch(
      /Proofs verified: \$\{count\}.*not compared with the source files or images/
    );
  });

  it('say on an invalid proof, in both languages, that the proof did not pass and that the ZIP was downloaded', () => {
    expect(ja.export.verifyFailed).toMatch(/証明の検証に通りませんでした.*ZIPのダウンロードは済んでいます/);
    expect(en.export.verifyFailed).toMatch(/proof did not pass verification.*ZIP was downloaded/);
  });

  it('say on a verifier error, in both languages, that the ZIP was downloaded and that the proofs could not be verified', () => {
    expect(ja.export.verifyUnavailable).toMatch(/ZIPをダウンロードしました.*エラー.*証明の検証は行えませんでした/);
    expect(en.export.verifyUnavailable).toMatch(/ZIP downloaded.*could not be verified because of an error/);
  });
});
