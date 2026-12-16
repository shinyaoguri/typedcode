// 模範解答
#include "lines.h"

long count_lines(FILE *fp) {
    long lines = 0;
    int last = '\n';
    int c;  // char ではなく int。EOF と、ファイルの中のどのバイトも区別できる
    while ((c = fgetc(fp)) != EOF) {
        if (c == '\n') lines++;
        last = c;
    }
    if (ferror(fp)) return -1;
    if (last != '\n') lines++;
    return lines;
}
