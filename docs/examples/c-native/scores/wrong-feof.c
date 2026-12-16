// 典型誤答: feof で終わりを判定し、scanf の戻り値を見ていない。
// feof が真になるのは、終わりまで読もうとした後。最後の数の後ろに改行があるともう 1 回まわり、前の点数を数え直す
#include <stdio.h>

enum { MAX_SCORES = 5 };

int main(void) {
    int scores[MAX_SCORES] = {0};
    int count = 0;
    int score = 0;

    while (!feof(stdin)) {
        scanf("%d", &score);
        if (score < 0 || score > 100 || count == MAX_SCORES) {
            fprintf(stderr, "入力が正しくありません\n");
            return 1;
        }
        scores[count] = score;
        count++;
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
