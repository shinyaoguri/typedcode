/**
 * 同じ場所に並ぶ行の名前を、重ならないように決める。
 *
 * 足した回数は数えず、いま並んでいる名前 (`taken`) だけを見る。外れた行の名前は次に使え、残った行の名前は変わらない (#1419)
 */
export function uniqueName(name: string, taken: ReadonlySet<string>, extension = ''): string {
  if (!taken.has(name)) return name;
  const stem = name.slice(0, name.length - extension.length);
  let number = 2;
  while (taken.has(`${stem} (${number})${extension}`)) number++;
  return `${stem} (${number})${extension}`;
}

/** ファイルの行の名前。番号は拡張子の前に付ける (`main (2).c`) */
export function uniqueFileName(filename: string, taken: ReadonlySet<string>): string {
  return uniqueName(filename, taken, /\.[^.]+$/.exec(filename)?.[0]);
}
