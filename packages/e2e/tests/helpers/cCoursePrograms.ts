import type { Browser, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { EditorApp } from './app.js';
import {
  countInTerminal,
  enlargeTerminal,
  FIRST_RUN_TIMEOUT_MS,
  squigglyLines,
  startRun,
  TERMINAL,
  terminalText,
  waitOutcome,
} from './cExecution.js';
import { showTerminal } from './runArgs.js';

/**
 * C の代表教材 (#1291): 授業の演習で書く形のプログラムと、期待するターミナルの表示の表。それを実物の clang で動かす手順。
 *
 * dev サーバ (`code-execution-c-course-programs.spec.ts`) と本番ビルド (`production-build.spec.ts`) が、同じ表を同じ手順で回す。
 * 本番ビルドには dev フック (`__tcTestInsertBlock`) が無いので、コードはどちらも実際の貼り付けで入れる。
 *
 * 教材を足すときの決まり:
 * - 標準ライブラリだけを使い、固定のフラグ (`C_COMPILE_FLAGS`) で警告を 1 つも出さない
 * - 乱数・時刻・アドレスの値・未定義動作・型の大きさ (`long` は 4 バイトでネイティブと違う) を出力に入れない。
 *   `qsort` の比較で等しくなる要素を作らない (等しい要素の並びは決まっていない)
 * - 1 行は画面の幅で折り返さない長さにする
 * - 使った関数と書式を `packages/code-runtime/docs/c-course-programs.md` の一覧に足す
 */
export interface CCourseProgram {
  /** テストのタイトルに入れる、教材の内容 */
  name: string;
  source: string;
  /** ターミナルに打つ行。案内の `prompt` が出てから `line` と Enter を打つ (`screen` には「案内 + 空白 + 行」で並ぶ) */
  typed?: { prompt: string; line: string }[];
  /** 打ち終えた後、この案内が出たら空の行のまま Ctrl+D を押す (EOF) */
  eofAfter?: string;
  /** プログラムが出す行の全部 (打った文字のエコーを含む。行末の空白は除く) */
  screen: string[];
}

export const C_COURSE_PROGRAMS: readonly CCourseProgram[] = [
  {
    name: '再帰 (階乗・最大公約数・2 進表示・ハノイの塔)',
    source: String.raw`#include <stdio.h>

unsigned long long factorial(int n) {
    if (n <= 1) return 1;
    return (unsigned long long)n * factorial(n - 1);
}

int gcd(int a, int b) {
    return b == 0 ? a : gcd(b, a % b);
}

void print_binary(unsigned int n) {
    if (n >= 2) print_binary(n / 2);
    putchar('0' + (int)(n % 2));
}

int hanoi(int n, char from, char to, char via) {
    if (n == 0) return 0;
    int moves = hanoi(n - 1, from, via, to);
    printf("disk %d: %c -> %c\n", n, from, to);
    return moves + 1 + hanoi(n - 1, via, to, from);
}

int main(void) {
    for (int n = 5; n <= 20; n += 5) {
        printf("%2d! = %llu\n", n, factorial(n));
    }
    printf("gcd(1071, 462) = %d\n", gcd(1071, 462));
    print_binary(202);
    putchar('\n');
    printf("moves = %d\n", hanoi(3, 'A', 'C', 'B'));
    return 0;
}
`,
    screen: [
      ' 5! = 120',
      '10! = 3628800',
      '15! = 1307674368000',
      '20! = 2432902008176640000',
      'gcd(1071, 462) = 21',
      '11001010',
      'disk 1: A -> C',
      'disk 2: A -> B',
      'disk 1: C -> B',
      'disk 3: A -> C',
      'disk 1: B -> A',
      'disk 2: B -> C',
      'disk 1: A -> C',
      'moves = 7',
    ],
  },
  {
    name: '構造体 (配列・ポインタ渡し・値で返す)',
    source: String.raw`#include <stdio.h>

#define COUNT 3

typedef enum { FAIL, PASS } Result;

typedef struct {
    int math;
    int english;
} Score;

typedef struct {
    char name[16];
    Score score;
    double average;
    Result result;
} Student;

void grade(Student *s) {
    s->average = (s->score.math + s->score.english) / 2.0;
    s->result = s->average >= 60.0 ? PASS : FAIL;
}

const Student *find_best(const Student students[], int n) {
    const Student *best = &students[0];
    for (const Student *p = students; p < students + n; p++) {
        if (p->average > best->average) best = p;
    }
    return best;
}

Score total(const Student students[], int n) {
    Score sum = {0, 0};
    for (int i = 0; i < n; i++) {
        sum.math += students[i].score.math;
        sum.english += students[i].score.english;
    }
    return sum;
}

int main(void) {
    Student students[COUNT] = {
        {"Aoki", {72, 65}, 0.0, FAIL},
        {"Baba", {48, 61}, 0.0, FAIL},
        {.name = "Chiba", .score = {.math = 90, .english = 85}},
    };

    for (int i = 0; i < COUNT; i++) grade(&students[i]);
    for (int i = 0; i < COUNT; i++) {
        printf("%-8s|%4d|%4d|%6.1f|%s\n", students[i].name, students[i].score.math,
               students[i].score.english, students[i].average,
               students[i].result == PASS ? "pass" : "fail");
    }

    Student copy = students[0];
    copy.score.math = 0;
    printf("original %d, copy %d\n", students[0].score.math, copy.score.math);
    printf("best: %s\n", find_best(students, COUNT)->name);
    Score sum = total(students, COUNT);
    printf("total: %d %d\n", sum.math, sum.english);
    return 0;
}
`,
    screen: [
      'Aoki    |  72|  65|  68.5|pass',
      'Baba    |  48|  61|  54.5|fail',
      'Chiba   |  90|  85|  87.5|pass',
      'original 72, copy 0',
      'best: Chiba',
      'total: 210 211',
    ],
  },
  {
    name: '動的配列 (malloc・realloc・free)',
    source: String.raw`#include <stdio.h>
#include <stdlib.h>

typedef struct {
    int *data;
    size_t length;
    size_t capacity;
} IntList;

int push(IntList *list, int value) {
    if (list->length == list->capacity) {
        size_t capacity = list->capacity * 2;
        int *grown = realloc(list->data, capacity * sizeof *grown);
        if (grown == NULL) return 0;
        printf("grow %zu -> %zu\n", list->capacity, capacity);
        list->data = grown;
        list->capacity = capacity;
    }
    list->data[list->length++] = value;
    return 1;
}

int main(void) {
    IntList list = {malloc(2 * sizeof(int)), 0, 2};
    if (list.data == NULL) {
        fprintf(stderr, "out of memory\n");
        return EXIT_FAILURE;
    }

    for (int i = 1; i <= 10; i++) {
        if (!push(&list, i * i)) {
            free(list.data);
            return EXIT_FAILURE;
        }
    }

    int sum = 0;
    for (size_t i = 0; i < list.length; i++) {
        printf("%d%c", list.data[i], i + 1 < list.length ? ' ' : '\n');
        sum += list.data[i];
    }
    printf("length=%zu sum=%d\n", list.length, sum);
    free(list.data);
    return EXIT_SUCCESS;
}
`,
    screen: ['grow 2 -> 4', 'grow 4 -> 8', 'grow 8 -> 16', '1 4 9 16 25 36 49 64 81 100', 'length=10 sum=385'],
  },
  {
    name: '連結リストと 2 次元の表 (malloc・calloc・free)',
    source: String.raw`#include <stdio.h>
#include <stdlib.h>

typedef struct Node {
    int value;
    struct Node *next;
} Node;

Node *prepend(Node *head, int value) {
    Node *node = malloc(sizeof *node);
    if (node == NULL) exit(EXIT_FAILURE);
    node->value = value;
    node->next = head;
    return node;
}

Node *reverse(Node *head) {
    Node *reversed = NULL;
    while (head != NULL) {
        Node *next = head->next;
        head->next = reversed;
        reversed = head;
        head = next;
    }
    return reversed;
}

void print_list(const Node *head) {
    for (; head != NULL; head = head->next) printf("%d -> ", head->value);
    puts("NULL");
}

int main(void) {
    Node *head = NULL;
    for (int i = 1; i <= 4; i++) head = prepend(head, i * 10);
    print_list(head);
    head = reverse(head);
    print_list(head);
    while (head != NULL) {
        Node *next = head->next;
        free(head);
        head = next;
    }

    int rows = 3, cols = 4;
    int *table = calloc((size_t)(rows * cols), sizeof *table);
    if (table == NULL) return EXIT_FAILURE;
    for (int r = 1; r < rows; r++) {
        for (int c = 0; c < cols; c++) table[r * cols + c] = r * (c + 1);
    }
    for (int r = 0; r < rows; r++) {
        for (int c = 0; c < cols; c++) printf("%3d", table[r * cols + c]);
        printf("\n");
    }
    free(table);
    return 0;
}
`,
    screen: [
      '40 -> 30 -> 20 -> 10 -> NULL',
      '10 -> 20 -> 30 -> 40 -> NULL',
      '  0  0  0  0',
      '  1  2  3  4',
      '  2  4  6  8',
    ],
  },
  {
    name: '文字列 (string.h と ctype.h)',
    source: String.raw`#include <ctype.h>
#include <stdio.h>
#include <string.h>

int is_palindrome(const char *s) {
    size_t left = 0, right = strlen(s);
    while (left < right) {
        if (s[left++] != s[--right]) return 0;
    }
    return 1;
}

int main(void) {
    char path[32];
    strcpy(path, "report");
    strcat(path, ".final");
    strncat(path, ".txt.bak", 4);
    printf("[%s] length %zu\n", path, strlen(path));
    printf("first [%s] last [%s]\n", strchr(path, '.'), strrchr(path, '.'));
    printf("strstr [%s] missing %d\n", strstr(path, "final"), strstr(path, "draft") == NULL);

    printf("compare %d %d %d\n", strcmp("apple", "banana") < 0, strcmp("same", "same") == 0,
           strncmp("prefix-a", "prefix-b", 7) == 0);

    char bar[11];
    memset(bar, '#', sizeof bar - 1);
    bar[sizeof bar - 1] = '\0';
    memcpy(bar + 3, "====", 4);
    printf("%s %d\n", bar, memcmp(bar, "###", 3) == 0);

    char text[] = "Hello, C World 2026!";
    int letters = 0, digits = 0, spaces = 0;
    for (char *p = text; *p != '\0'; p++) {
        unsigned char c = (unsigned char)*p;
        if (isalpha(c)) letters++;
        if (isdigit(c)) digits++;
        if (isspace(c)) spaces++;
        *p = (char)(isupper(c) ? tolower(c) : toupper(c));
    }
    printf("%s %d %d %d\n", text, letters, digits, spaces);

    char csv[] = "red,green,,blue";
    for (char *word = strtok(csv, ","); word != NULL; word = strtok(NULL, ",")) {
        printf("<%s>", word);
    }
    printf("\n");

    char label[8];
    int needed = snprintf(label, sizeof label, "%s-%03d", "sample", 7);
    printf("[%s] needed %d\n", label, needed);
    printf("%d %d\n", is_palindrome("level"), is_palindrome("levels"));
    return 0;
}
`,
    screen: [
      '[report.final.txt] length 16',
      'first [.final.txt] last [.txt]',
      'strstr [final.txt] missing 1',
      'compare 1 1 1',
      '###====### 1',
      'hELLO, c wORLD 2026! 11 4 3',
      '<red><green><blue>',
      '[sample-] needed 10',
      '1 0',
    ],
  },
  {
    name: '標準入力の対話 (fgets で行を読み、sscanf と strtol で数にする)',
    source: String.raw`#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int main(void) {
    char line[64];
    char name[64];

    printf("name: ");
    if (fgets(name, sizeof name, stdin) == NULL) return 1;
    name[strcspn(name, "\n")] = '\0';

    int width, height;
    printf("width height: ");
    if (fgets(line, sizeof line, stdin) == NULL) return 1;
    if (sscanf(line, "%d %d", &width, &height) != 2) return 1;
    printf("Hello, %s! area = %d\n", name, width * height);

    long sum = 0;
    int count = 0;
    for (;;) {
        printf("number> ");
        if (fgets(line, sizeof line, stdin) == NULL) break;
        char *end;
        long value = strtol(line, &end, 10);
        if (end == line) {
            printf("not a number: %s", line);
            continue;
        }
        sum += value;
        count++;
    }
    printf("\ncount = %d, sum = %ld\n", count, sum);
    if (count > 0) printf("average = %.2f\n", (double)sum / count);
    return 0;
}
`,
    typed: [
      { prompt: 'name:', line: 'Ada Lovelace' },
      { prompt: 'width height:', line: '12 5' },
      { prompt: 'number>', line: '10' },
      { prompt: 'number>', line: 'abc' },
      { prompt: 'number>', line: '-3' },
      { prompt: 'number>', line: '25' },
    ],
    eofAfter: 'number>',
    screen: [
      'name: Ada Lovelace',
      'width height: 12 5',
      'Hello, Ada Lovelace! area = 60',
      'number> 10',
      'number> abc',
      'not a number: abc',
      'number> -3',
      'number> 25',
      'number>',
      'count = 3, sum = 32',
      'average = 10.67',
    ],
  },
  {
    name: '数値計算 (math.h の関数・ニュートン法・台形公式)',
    source: String.raw`#include <math.h>
#include <stdio.h>

double newton_sqrt(double a) {
    double x = a;
    while (fabs(x * x - a) > 1e-12) x = (x + a / x) / 2.0;
    return x;
}

double integrate(double (*f)(double), double a, double b, int n) {
    double h = (b - a) / n;
    double sum = (f(a) + f(b)) / 2.0;
    for (int i = 1; i < n; i++) sum += f(a + i * h);
    return sum * h;
}

double square(double x) {
    return x * x;
}

int main(void) {
    const double pi = acos(-1.0);
    printf("pi = %.10f\n", pi);
    printf("sqrt %.6f %.6f\n", sqrt(2.0), newton_sqrt(2.0));
    printf("pow %.1f hypot %.1f\n", pow(2.0, 10.0), hypot(3.0, 4.0));
    printf("trig %.4f %.4f %.4f\n", sin(pi / 6.0), cos(pi / 3.0), tan(pi / 4.0));
    printf("atan2 %.6f\n", atan2(1.0, 1.0));
    printf("exp %.6f log %.6f log10 %.6f\n", exp(1.0), log(10.0), log10(1000.0));
    printf("floor %.1f ceil %.1f round %.1f\n", floor(-2.5), ceil(-2.5), round(-2.5));
    printf("fmod %.2f\n", fmod(7.5, 2.0));
    printf("integral %.4f %.4f\n", integrate(square, 0.0, 3.0, 1000), integrate(sin, 0.0, pi, 1000));

    double data[] = {2.0, 4.0, 4.0, 4.0, 5.0, 5.0, 7.0, 9.0};
    int n = (int)(sizeof data / sizeof data[0]);
    double mean = 0.0, variance = 0.0;
    for (int i = 0; i < n; i++) mean += data[i] / n;
    for (int i = 0; i < n; i++) variance += pow(data[i] - mean, 2.0) / n;
    printf("mean %.3f stddev %.3f\n", mean, sqrt(variance));
    return 0;
}
`,
    screen: [
      'pi = 3.1415926536',
      'sqrt 1.414214 1.414214',
      'pow 1024.0 hypot 5.0',
      'trig 0.5000 0.5000 1.0000',
      'atan2 0.785398',
      'exp 2.718282 log 2.302585 log10 3.000000',
      'floor -3.0 ceil -2.0 round -3.0',
      'fmod 1.50',
      'integral 9.0000 2.0000',
      'mean 5.000 stddev 2.000',
    ],
  },
  {
    name: 'printf の書式 (幅・精度・符号・基数・指数)',
    source: String.raw`#include <limits.h>
#include <stdio.h>

int main(void) {
    int n = 42;
    printf("[%d] [%5d] [%-5d] [%05d] [%+d] [% d]\n", n, n, n, n, n, n);
    printf("[%u] [%x] [%X] [%#x] [%o] [%08X]\n", 255u, 255u, 255u, 255u, 8u, 48879u);
    printf("[%ld] [%lld] [%zu]\n", 123456789L, 9007199254740993LL, sizeof(char));
    printf("[%d] [%d] [%u]\n", INT_MAX, INT_MIN, UINT_MAX);

    double x = 3.14159;
    printf("[%f] [%.2f] [%8.3f] [%-8.1f] [%08.2f] [%.0f]\n", x, x, x, x, -x, x);
    printf("[%e] [%.3E] [%g] [%g] [%G]\n", 12345.678, 0.00012, 0.0001, 1e10, 1e-10);
    printf("[%.3g] [%g]\n", 1234.5, 100.0);

    printf("[%c] [%3c] [%s] [%8s] [%-8s] [%.3s]\n", 'A', 'B', "text", "right", "left", "truncate");
    printf("[%*d] [%.*f] 100%%\n", 6, n, 1, x);
    printf("%d / %d = %d ... %d, %.3f\n", 17, 5, 17 / 5, 17 % 5, 17 / 5.0);
    return 0;
}
`,
    screen: [
      '[42] [   42] [42   ] [00042] [+42] [ 42]',
      '[255] [ff] [FF] [0xff] [10] [0000BEEF]',
      '[123456789] [9007199254740993] [1]',
      '[2147483647] [-2147483648] [4294967295]',
      '[3.141590] [3.14] [   3.142] [3.1     ] [-0003.14] [3]',
      '[1.234568e+04] [1.200E-04] [0.0001] [1e+10] [1E-10]',
      '[1.23e+03] [100]',
      '[A] [  B] [text] [   right] [left    ] [tru]',
      '[    42] [3.1] 100%',
      '17 / 5 = 3 ... 2, 3.400',
    ],
  },
  {
    name: '並べ替えと探索 (qsort・bsearch と比較関数)',
    source: String.raw`#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    const char *name;
    int population;
} City;

int compare_int(const void *a, const void *b) {
    int x = *(const int *)a;
    int y = *(const int *)b;
    return (x > y) - (x < y);
}

int by_name(const void *a, const void *b) {
    return strcmp(((const City *)a)->name, ((const City *)b)->name);
}

int by_population_desc(const void *a, const void *b) {
    return compare_int(&((const City *)b)->population, &((const City *)a)->population);
}

void print_cities(const char *title, const City *cities, size_t n) {
    printf("%s:", title);
    for (size_t i = 0; i < n; i++) printf(" %s(%d)", cities[i].name, cities[i].population);
    printf("\n");
}

int main(void) {
    int numbers[] = {42, -7, 19, 0, 73, 5, -28};
    size_t n = sizeof numbers / sizeof numbers[0];
    qsort(numbers, n, sizeof numbers[0], compare_int);
    for (size_t i = 0; i < n; i++) printf("%d ", numbers[i]);
    printf("\n");

    int key = 19, missing = 20;
    int *found = bsearch(&key, numbers, n, sizeof numbers[0], compare_int);
    if (found != NULL) printf("%d is at index %d\n", key, (int)(found - numbers));
    if (bsearch(&missing, numbers, n, sizeof numbers[0], compare_int) == NULL) {
        printf("%d is not found\n", missing);
    }

    City cities[] = {{"Osaka", 275}, {"Tokyo", 1404}, {"Nagoya", 233}, {"Fukuoka", 161}};
    size_t count = sizeof cities / sizeof cities[0];
    qsort(cities, count, sizeof cities[0], by_name);
    print_cities("name", cities, count);
    qsort(cities, count, sizeof cities[0], by_population_desc);
    print_cities("population", cities, count);
    return 0;
}
`,
    screen: [
      '-28 -7 0 5 19 42 73',
      '19 is at index 4',
      '20 is not found',
      'name: Fukuoka(161) Nagoya(233) Osaka(275) Tokyo(1404)',
      'population: Tokyo(1404) Osaka(275) Nagoya(233) Fukuoka(161)',
    ],
  },
];

/**
 * 教材を続けて動かす画面。clang の取得と初期化を 1 回で済ませるため、`beforeAll` で 1 つ開いてファイルの中で使い回す。
 * 出力の全体が見えるよう、画面を高くし、ターミナルを広げておく。閉じるのは呼び出し側
 */
export async function openCourseEditor(browser: Browser): Promise<{ page: Page; app: EditorApp }> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1400 } });
  // 本番ビルドの config はクリップボードの権限を渡していない
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('c');
  await showTerminal(page);
  await enlargeTerminal(page);
  return { page, app };
}

/** 実行の開始の行 (`Running...`) の次から後の行 (行末の空白は除く)。まだ走り始めていなければ空 */
async function linesSinceStart(page: Page): Promise<string[]> {
  const lines = (await terminalText(page)).trimEnd().split('\n');
  const start = lines.indexOf('Running...');
  return start < 0 ? [] : lines.slice(start + 1).map((line) => line.trimEnd());
}

/**
 * 表の順に入力を打つ。打つ前に、そこまでの表示が表と同じになるのを待つ (古い案内を見て早く打つと、エコーが
 * プログラムの出力より先に出て、表示の順が変わる)
 */
async function typeInputs(page: Page, { screen, typed = [], eofAfter }: CCourseProgram): Promise<void> {
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-stdin-state', 'open', { timeout: FIRST_RUN_TIMEOUT_MS });
  await page.locator(TERMINAL).click();
  let next = 0;
  const waitPrompt = async (prompt: string, row: string) => {
    const index = screen.indexOf(row, next);
    if (index < 0) throw new Error(`教材の表の screen に、入力の行「${row}」が無い`);
    await expect.poll(() => linesSinceStart(page)).toEqual([...screen.slice(0, index), prompt]);
    next = index + 1;
  };
  for (const { prompt, line } of typed) {
    await waitPrompt(prompt, `${prompt} ${line}`);
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
  }
  if (eofAfter === undefined) return;
  await waitPrompt(eofAfter, eofAfter);
  await page.keyboard.press('Control+D');
}

/** 教材を貼り付けて実行し、警告なしの success と、表のとおりのターミナルの表示を確かめる */
export async function expectCourseProgram(app: EditorApp, program: CCourseProgram): Promise<void> {
  const { page } = app;
  await app.focusEditor();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await app.pasteExternalText(program.source);

  const run = await startRun(page);
  if (program.typed) await typeInputs(page, program);
  const outcome = await waitOutcome(page, run, FIRST_RUN_TIMEOUT_MS);
  expect(outcome, `terminal:\n${await terminalText(page)}`).toBe('success');
  // 出力は改行で終わり、終了コードの行の前に 1 行空く。最後の `$` は、次のコマンドを待つ入力の行 (#1619)
  await expect.poll(() => linesSinceStart(page)).toEqual([...program.screen, '', '$ C exited with code 0', '$']);
  expect(await countInTerminal(page, /warning:|error:/), await terminalText(page)).toBe(0);
  expect(await squigglyLines(page, 'warning')).toEqual([]);
  expect(await squigglyLines(page, 'error')).toEqual([]);
}
