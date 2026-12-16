// 模範解答: プログラムの引数で受け取った 2 つの整数の和を出す
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>

// text 全体が int に収まる整数なら *value に入れて 1 を返す。そうでなければ 0 を返す
static int parse_int(const char *text, int *value) {
    char *end;
    errno = 0;
    // long は TypedCode では 4 バイト、64 ビットの macOS では 8 バイト。int に収まらない値は、
    // long が 4 バイトなら ERANGE で、8 バイトなら下の範囲の比較で見つかる。両方を見れば、どちらでも動く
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
    // int のまま足して、あふれると未定義動作になる。足す前に調べる
    if ((b > 0 && a > INT_MAX - b) || (b < 0 && a < INT_MIN - b)) {
        fprintf(stderr, "和が int に収まりません\n");
        return 1;
    }
    printf("%d\n", a + b);
    return 0;
}
