// 典型誤答: 和が int に収まるかを調べていない。あふれると未定義動作 (符号付き整数のオーバーフロー)
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>

static int parse_int(const char *text, int *value) {
    char *end;
    errno = 0;
    long parsed = strtol(text, &end, 10);
    if (end == text || *end != '\0' || errno == ERANGE) return 0;
    if (parsed < INT_MIN || parsed > INT_MAX) return 0;
    *value = (int)parsed;
    return 1;
}

int main(int argc, char **argv) {
    if (argc != 3) {
        fprintf(stderr, "使い方: add 整数 整数\n");
        return 1;
    }
    int a, b;
    if (!parse_int(argv[1], &a) || !parse_int(argv[2], &b)) {
        fprintf(stderr, "int に収まる整数を 2 つ渡してください\n");
        return 1;
    }
    printf("%d\n", a + b);
    return 0;
}
