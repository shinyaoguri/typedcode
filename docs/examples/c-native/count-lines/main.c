// ファイルの行数を数える (分割コンパイルの例)。count_lines の本体は lines.c にある
#include <stdio.h>

#include "lines.h"

int main(int argc, char **argv) {
    if (argc != 2) {
        fprintf(stderr, "使い方: count-lines ファイル\n");
        return 1;
    }
    FILE *fp = fopen(argv[1], "rb");
    if (fp == NULL) {
        perror(argv[1]);
        return 1;
    }
    long lines = count_lines(fp);
    fclose(fp);
    if (lines < 0) {
        fprintf(stderr, "読み取りに失敗しました: %s\n", argv[1]);
        return 1;
    }
    printf("%ld\n", lines);
    return 0;
}
