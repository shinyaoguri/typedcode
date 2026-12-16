// 模範解答: 点数 (0〜100) を最大 5 個読み、個数・最大値・平均を出す
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { MAX_SCORES = 5, WORD_SIZE = 32 };

// word 全体が 0〜100 の整数なら *score に入れて 1 を返す。そうでなければ 0 を返す
static int parse_score(const char *word, int *score) {
    char *end;
    errno = 0;
    long value = strtol(word, &end, 10);
    if (end == word || *end != '\0' || errno == ERANGE) return 0;
    if (value < 0 || value > 100) return 0;
    *score = (int)value;
    return 1;
}

int main(void) {
    int scores[MAX_SCORES] = {0};
    int count = 0;
    char word[WORD_SIZE];

    while (scanf("%31s", word) == 1) {
        int score;
        // 31 文字ちょうどは、もっと長い語の途中かもしれないので受け付けない
        if (strlen(word) == WORD_SIZE - 1 || !parse_score(word, &score)) {
            fprintf(stderr, "0〜100 の整数ではありません: %s\n", word);
            return 1;
        }
        if (count == MAX_SCORES) {
            fprintf(stderr, "点数は %d 個までです\n", MAX_SCORES);
            return 1;
        }
        scores[count] = score;
        count++;
    }
    if (count == 0) {
        fprintf(stderr, "点数がありません\n");
        return 1;
    }

    int max = scores[0];
    int sum = 0;
    for (int i = 0; i < count; i++) {
        if (scores[i] > max) max = scores[i];
        sum += scores[i];
    }
    printf("count=%d max=%d average=%.1f\n", count, max, (double)sum / count);
    return 0;
}
