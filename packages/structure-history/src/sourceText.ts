/** C の字句。注釈と空白は、書き換えたかの比較に入れない */
const TOKEN =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|\s+|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[A-Za-z_]\w*|\d[\w.]*|<<=|>>=|\.\.\.|\+\+|--|->|&&|\|\||<<|>>|[<>=!+\-*/%&|^]=|[\s\S]/g;

const isTrivia = (token: string): boolean => /^(?:\s|\/\/|\/\*)/.test(token);

/** 空白と注釈の違いを除いて比べるための形 */
export function comparisonKeyOf(source: string): string {
  return (source.match(TOKEN) ?? []).filter((token) => !isTrivia(token)).join('\n');
}

/** 1 行で見せる形 (続く空白を 1 つに縮める) */
export function displayTextOf(source: string): string {
  return source.replace(/\s+/g, ' ');
}
