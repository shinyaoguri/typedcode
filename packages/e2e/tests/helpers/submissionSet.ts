import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { writeFrozenProof, writeRetiredProof, type FrozenProofJson } from './frozenProofs.js';

/**
 * 1 クラスぶんの提出物 (1 人 1 つの ZIP) を凍結 proof から作る (#1443)。提出物の一覧の spec と、画面の巡回 (`uiTour.ts`)・撮影
 * (`shots.spec.ts`) が使う。どの ZIP にも、書き出したソースと、数えてはいけない README を入れる。
 */

/** `broken` = 5 件目のイベントで連結が切れている、`retired` = 読むのをやめた版、`unreadable` = JSON として読めない */
export type SubmissionProofKind = 'exam' | 'practice' | 'broken' | 'retired' | 'unreadable';

const EXTENSION: Readonly<Record<string, string>> = {
  c: 'c',
  cpp: 'cpp',
  javascript: 'js',
  typescript: 'ts',
  python: 'py',
};

function breakChain(proof: FrozenProofJson): void {
  (proof.proof.events[5] as unknown as { timestamp: number }).timestamp += 1;
}

const WRITE: Readonly<Record<Exclude<SubmissionProofKind, 'unreadable'>, (dir: string, name: string) => string>> = {
  exam: (dir, name) => writeFrozenProof('exam', dir, name),
  practice: (dir, name) => writeFrozenProof('casual', dir, name),
  broken: (dir, name) => writeFrozenProof('exam', dir, name, breakChain),
  retired: writeRetiredProof,
};

/** 中のファイルの名前 (`ex1` → `ex1_proof.json`) ごとの proof の種類 */
export type SubmissionContents = Readonly<Record<string, SubmissionProofKind>>;

/** 提出物の中身を、ZIP の中のパスごとに返す */
export function submissionFiles(outDir: string, contents: SubmissionContents): Map<string, string> {
  const files = new Map([['README.md', '# 提出のしかた\n']]);
  for (const [stem, kind] of Object.entries(contents)) {
    const proofName = `${stem}_proof.json`;
    if (kind === 'unreadable') {
      files.set(proofName, '{"proof":');
      continue;
    }
    const proof = JSON.parse(readFileSync(WRITE[kind](outDir, proofName), 'utf-8')) as FrozenProofJson;
    files.set(proofName, JSON.stringify({ ...proof, filename: stem }));
    files.set(`${stem}.${EXTENSION[proof.language]}`, proof.content);
  }
  return files;
}

/** 提出物ごとの ZIP (`<名前>.zip`) を `outDir` に書き、パスを `submissions` の順で返す */
export async function writeSubmissionZips(
  outDir: string,
  submissions: Readonly<Record<string, SubmissionContents>>
): Promise<string[]> {
  mkdirSync(outDir, { recursive: true });
  return Promise.all(
    Object.entries(submissions).map(async ([name, contents]) => {
      const zip = new JSZip();
      for (const [path, content] of submissionFiles(outDir, contents)) zip.file(path, content);
      const zipPath = join(outDir, `${name}.zip`);
      writeFileSync(zipPath, await zip.generateAsync({ type: 'nodebuffer' }));
      return zipPath;
    })
  );
}

/** 一覧に出る印をひととおり持つ提出物。途切れ・対応していない版・読めない・複数ファイル */
export const MIXED_SUBMISSIONS: Readonly<Record<string, SubmissionContents>> = {
  K24001: { max: 'exam' },
  K24002: { max: 'practice' },
  K24003: { ex1: 'practice', ex2: 'exam' },
  K24004: { max: 'broken' },
  K24005: { max: 'practice' },
  K24006: { max: 'retired' },
  K24007: { ex1: 'practice', ex2: 'practice', ex3: 'broken', ex4: 'exam', ex5: 'practice' },
  K24008: { max: 'practice' },
  K24009: { max: 'unreadable' },
  K24010: { max: 'exam' },
};
