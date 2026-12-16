// 典型誤答: atoi は、数字でない文字が混ざっていたことを知らせない。"12abc" は 12、"abc" は 0 として計算してしまう
// (int に収まらない値を atoi に渡すと未定義動作)
#include <stdio.h>
#include <stdlib.h>

int main(int argc, char **argv) {
    if (argc != 3) {
        fprintf(stderr, "使い方: add 整数 整数\n");
        return 1;
    }
    printf("%d\n", atoi(argv[1]) + atoi(argv[2]));
    return 0;
}
