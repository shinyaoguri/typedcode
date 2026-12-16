// 典型誤答: fgetc の戻り値を char に入れている。char が符号付きの処理系 (macOS と TypedCode) では、
// 0xFF のバイトが EOF と同じ値になり、ファイルの途中で読むのをやめる (char の符号の有無は処理系定義)
#include "lines.h"

long count_lines(FILE *fp) {
    long lines = 0;
    char last = '\n';
    char c;
    while ((c = fgetc(fp)) != EOF) {
        if (c == '\n') lines++;
        last = c;
    }
    if (ferror(fp)) return -1;
    if (last != '\n') lines++;
    return lines;
}
