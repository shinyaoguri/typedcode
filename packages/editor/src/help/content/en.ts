import type { HelpContent, HelpContext } from '../content.js';

export const en = ({ limits, verifyUrl }: HelpContext): HelpContent => ({
  title: 'Using TypedCode',
  sections: {
    run: {
      heading: 'Run your code',
      body: `
Press ▶ at the top right, or Ctrl + Enter (Command + Enter on a Mac), to run the open file. The output appears in the terminal. Type the input for your program into the terminal too.

| Language | Good to know |
|---|---|
| C | C17. Warnings appear in the terminal and on the line, but do not stop the run |
| C++ | C++17. Exceptions (\`try\` / \`throw\`) are not available |
| Python | You can \`import\` major libraries such as NumPy |
| JavaScript / TypeScript | Browser features such as the DOM are not available. TypeScript runs even with type errors |
| p5.js | A sketch runs until you stop it. Not available in classes, assignments and exams |

- The first run of C or C++ downloads the compiler, so it takes a moment
- Set the arguments (\`argv\`) of a C or C++ program with "Args" in the terminal

### Compile and run with commands (C)

In a C file, ▶ types \`gcc -Wall main.c -o main && ./main\` into the terminal. These are two commands: \`gcc\` compiles your code, and \`./main\` runs the program it made.

You can also type the same commands yourself, after the \`$\` in the terminal. After you change the code, start again from \`gcc\`. Commands are not available in exams.

| Command | What it does |
|---|---|
| \`gcc main.c -o main\` | Compiles \`main.c\` and makes \`main\`. Add \`-Wall\` to see warnings |
| \`./main\` | Runs \`main\`. \`./main < in.txt\` reads a file instead of the keyboard |
| \`ls\` / \`cat name\` / \`rm name\` | Lists, shows and deletes files. The sources you open in the editor cannot be deleted |

Type \`help\` to see the other commands.
`,
    },
    files: {
      heading: 'Files used by a run',
      body: `
### Input files

Add files to "Input files" in the Explorer with the button or by dragging them there. Your program can then read them by name.

- C / C++: \`fopen("name", "r")\`
- p5.js: \`loadImage("name")\` and \`loadJSON("name")\`

If the program changes a file, the next run reads the changed one. The original file on your computer stays as it is.

### Files written by programs

Files a C / C++ program writes (for example \`fopen("result.txt", "w")\`) are listed in the Explorer, where you can download them. The next run can read them, also from another file. Remove one from the list and it is gone in the next run.

Files written by a run you stopped are not kept. The \`output\` folder already exists.

### Limits

| Kind | Number | Size of each | Total |
|---|---|---|---|
| Input files | ${limits.maxInputs} | ${limits.maxFile} | ${limits.maxTotal} |
| Files written by programs (per run) | ${limits.maxOutputs} | ${limits.maxFile} | ${limits.maxTotal} |

### When files disappear

Input files and files written by programs are kept only in the open page. **They disappear when you reload**, and are included in neither the proof nor the exported ZIP. Download the ones you need.

### Materials distributed in a class or an assignment

In a class or an assignment with materials, the Explorer lists the materials of each problem instead of input files. A C / C++ program can read them with \`fopen("name", "r")\`.

- Every run gets them as they were distributed. Changes your program makes are gone in the next run
- The materials are stored in this browser and stay after a reload
- Files written by programs leave the list with the next run or a reload, and the next run cannot read them
`,
    },
    save: {
      heading: 'Saving and restoring',
      body: `
Your code and its record are saved in this browser automatically. When you reload, or close the page and open it again, you can continue where you left off. They cannot be opened from another computer or browser.

- You can bring back a deleted file from "Deleted files" in the "…" menu of the Explorer
- If saving or downloading the proof fails, "Rescue code (not a proof)" in the gear menu at the bottom left gives you the code alone
`,
    },
    submit: {
      heading: 'Download the proof and submit it',
      body: `
Press "Download proof (ZIP)" in the left bar to get one ZIP with your code and the record of how you wrote it. Submit the ZIP as it is, without changing its contents.

- Pasting code you copied inside the editor is not treated as pasting from outside
- Text pasted or dropped from outside the editor stays in the record as external input
- You can check the contents of the ZIP on the [verification page](${verifyUrl})
`,
    },
  },
});
