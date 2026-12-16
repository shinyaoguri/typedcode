// 典型誤答: 改行の数だけを数え、改行で終わらない最後の行を落とす
#include "lines.h"

long count_lines(FILE *fp) {
    long lines = 0;
    int c;
    while ((c = fgetc(fp)) != EOF) {
        if (c == '\n') lines++;
    }
    if (ferror(fp)) return -1;
    return lines;
}
