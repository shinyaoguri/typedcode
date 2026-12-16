#ifndef LINES_H
#define LINES_H

#include <stdio.h>

// fp の終わりまで読み、行数を返す。改行で終わらない最後の行も 1 行と数える。読み取りに失敗したら -1
long count_lines(FILE *fp);

#endif
