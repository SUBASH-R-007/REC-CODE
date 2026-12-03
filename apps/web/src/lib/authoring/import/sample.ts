import "server-only";
import zlib from "node:zlib";
import { parseType, serializeArgs, serializeValue, type FunctionSignature } from "@recx/shared/harness";

/**
 * The sample bulk-import archive offered on Problems → Import: two complete
 * problems in package format 1 (docs/AUTHORING.md §4) that import cleanly
 * as they are, for authors to copy.
 *
 *   sample-word-count    STDIN: statement, editorial, hints, samples and
 *                        hidden tests, a C++ and a Python model, a
 *                        deliberately-wrong solution, starters.
 *   sample-largest-step  FUNCTION: a function signature, tests in the
 *                        canonical form the harness reads (generated with
 *                        the harness's own serializer, so they always are).
 *
 * Built in code rather than kept as a binary in the repository, so it can
 * never drift from the format: test/import-sample.test.ts reads it back
 * through the real importer.
 */

export const SAMPLE_ARCHIVE_NAME = "rec-code-sample-problems.zip";
const ROOT = "rec-code-sample-problems";

type Files = Record<string, string>;

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function wordCount(): Files {
  const tests: Array<[string, number]> = [
    ["hello world\n", 2],
    ["  many   spaces  here \n", 3],
    ["single\n", 1],
    ["a b c d e f g\n", 7],
    [`${Array.from({ length: 500 }, (_, i) => `w${i}`).join("   ")}\n`, 500],
  ];
  const files: Files = {
    "meta.json": json({
      format: 1,
      slug: "sample-word-count",
      displayCode: "REC-9901",
      title: "Sample: Word Count",
      difficulty: "EASY",
      topics: ["STRINGS"],
      origin: "FACULTY",
      constraints: ["The line has 1 to 10,000 characters.", "It holds at least one word."],
      ioMode: "STDIN",
      functionSignature: null,
      compareMode: "TOKEN",
      floatEpsilon: null,
      scoringMode: "ICPC",
      stopOnFirstFailure: true,
      timeLimitMs: 1000,
      memoryLimitKb: 262144,
      samples: [0, 1],
      subtasks: [],
      solutions: [
        { file: "solutions/model.cpp", language: "cpp20", expected: "AC", label: "Model (C++)" },
        { file: "solutions/model.py", language: "py312", expected: "AC", label: "Model (Python)" },
        { file: "solutions/count-spaces.py", language: "py312", expected: "WA", label: "Counts spaces" },
      ],
      starters: { cpp20: "starters/main.cpp", py312: "starters/main.py" },
      checker: null,
    }),
    "statement.md": `You are given one line of text. A **word** is a run of characters with no spaces in it.

Print the number of words in the line. Words may be separated by more than one space, and the line may start or end with spaces.

### Input

One line of text.

### Output

One integer: the number of words.
`,
    "editorial.md": `### Approach

Read the line word by word and count. In C++, \`cin >> word\` skips any number of spaces; in Python, \`line.split()\` with no argument does the same.

Counting spaces and adding one is wrong as soon as two spaces sit next to each other, which is what the second sample shows.

Time: O(length of the line).
`,
    "hints/1.md": "What separates two words? Can there be more than one of it?\n",
    "hints/2.md": "Let the language skip the spaces for you: `cin >> word` or `str.split()`.\n",
    "solutions/model.cpp": `#include <iostream>
#include <string>

int main() {
    std::string word;
    long long count = 0;
    while (std::cin >> word) ++count;
    std::cout << count << "\\n";
}
`,
    "solutions/model.py": "print(len(input().split()))\n",
    "solutions/count-spaces.py": "# Deliberately wrong: fails when spaces repeat or the line starts with one.\nprint(input().count(\" \") + 1)\n",
    "starters/main.cpp": `#include <iostream>
#include <string>

int main() {
    std::string line;
    std::getline(std::cin, line);
    // Print the number of words in line.
}
`,
    "starters/main.py": "line = input()\n# Print the number of words in line.\n",
  };
  tests.forEach(([input, answer], i) => {
    const n = String(i).padStart(3, "0");
    files[`testcases/${n}.in`] = input;
    files[`testcases/${n}.out`] = `${answer}\n`;
  });
  return files;
}

const LARGEST_STEP: FunctionSignature = {
  className: "Solution",
  methodName: "largestStep",
  params: [{ name: "heights", type: "list<int>" }],
  returns: "long",
  comparator: "EXACT",
  mutatedParam: null,
};

function largestStep(): Files {
  const cases: number[][] = [
    [3, 8, 6, 1],
    [10, 1],
    [7],
    [-1_000_000_000, 1_000_000_000],
    Array.from({ length: 1000 }, (_, i) => 5000 - i * 3),
    [4, 4, 4, 4],
  ];
  const types = LARGEST_STEP.params.map((p) => parseType(p.type));
  const returns = parseType(LARGEST_STEP.returns);
  const answer = (h: number[]) => h.slice(1).reduce((best, x, i) => Math.max(best, Math.abs(x - h[i]!)), 0);
  const files: Files = {
    "meta.json": json({
      format: 1,
      slug: "sample-largest-step",
      displayCode: "REC-9902",
      title: "Sample: Largest Step",
      difficulty: "EASY",
      topics: ["ARRAYS_HASHING"],
      origin: "FACULTY",
      constraints: ["1 ≤ heights.length ≤ 10⁵", "-10⁹ ≤ heights[i] ≤ 10⁹"],
      ioMode: "FUNCTION",
      functionSignature: LARGEST_STEP,
      compareMode: "EXACT",
      floatEpsilon: null,
      scoringMode: "ICPC",
      stopOnFirstFailure: true,
      timeLimitMs: 1000,
      memoryLimitKb: 262144,
      samples: [0, 1],
      subtasks: [],
      solutions: [
        { file: "solutions/model.cpp", language: "cpp20", expected: "AC", label: "Model (C++)" },
        { file: "solutions/model.py", language: "py312", expected: "AC", label: "Model (Python)" },
        { file: "solutions/no-abs.cpp", language: "cpp20", expected: "WA", label: "Forgets the absolute value" },
      ],
      starters: { cpp20: "starters/solution.cpp", py312: "starters/solution.py" },
      checker: null,
    }),
    "statement.md": `A path climbs and falls through a list of \`heights\`. A **step** is the move between two neighbouring heights, and its size is the absolute difference between them.

Return the size of the largest step. A path with a single height has no steps: return \`0\`.

### Example

\`\`\`
Input:  heights = [3, 8, 6, 1]
Output: 5
\`\`\`

The steps are 5, 2 and 5.
`,
    "editorial.md": `### Approach

Walk the list once and keep the largest \`|heights[i] - heights[i - 1]|\`.

The difference can reach 2·10⁹, which does not fit in a 32-bit int, so the method returns a \`long\`.

Time: O(n). Memory: O(1).
`,
    "hints/1.md": "A step going down is as large as one going up.\n",
    "solutions/model.cpp": `class Solution {
public:
    long long largestStep(vector<int>& heights) {
        long long best = 0;
        for (size_t i = 1; i < heights.size(); ++i) {
            best = max(best, llabs((long long)heights[i] - heights[i - 1]));
        }
        return best;
    }
};
`,
    "solutions/model.py": `class Solution:
    def largestStep(self, heights: List[int]) -> int:
        return max((abs(b - a) for a, b in zip(heights, heights[1:])), default=0)
`,
    "solutions/no-abs.cpp": `// Deliberately wrong: only counts steps that go up.
class Solution {
public:
    long long largestStep(vector<int>& heights) {
        long long best = 0;
        for (size_t i = 1; i < heights.size(); ++i) {
            best = max(best, (long long)heights[i] - heights[i - 1]);
        }
        return best;
    }
};
`,
    "starters/solution.cpp": `class Solution {
public:
    long long largestStep(vector<int>& heights) {

    }
};
`,
    "starters/solution.py": `class Solution:
    def largestStep(self, heights: List[int]) -> int:
        pass
`,
  };
  cases.forEach((heights, i) => {
    const n = String(i).padStart(3, "0");
    files[`testcases/${n}.in`] = serializeArgs(types, [heights]);
    files[`testcases/${n}.out`] = `${serializeValue(returns, answer(heights))}\n`;
  });
  return files;
}

/** The sample problems, keyed by directory, each a map of path → contents. */
export function samplePackages(): Record<string, Files> {
  return { "sample-word-count": wordCount(), "sample-largest-step": largestStep() };
}

// 2026-01-01 00:00 in MS-DOS format: a fixed stamp keeps the archive byte-for-byte reproducible.
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

/** A deflated zip of the given entries (UTF-8 names), enough for the sample archive. */
export function buildZip(entries: ReadonlyArray<{ name: string; data: Buffer }>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const body = zlib.deflateRawSync(data, { level: 9 });
    const crc = zlib.crc32(data) >>> 0;
    const nameBytes = Buffer.from(name, "utf8");

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, nameBytes, body);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(8, 10);
    header.writeUInt16LE(DOS_TIME, 12);
    header.writeUInt16LE(DOS_DATE, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(body.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(nameBytes.length, 28);
    header.writeUInt32LE(offset, 42);
    central.push(header, nameBytes);
    offset += local.length + nameBytes.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

let cached: Buffer | null = null;

/** The sample archive: every problem under one wrapping folder (which the importer unwraps). */
export function sampleArchive(): Buffer {
  if (cached) return cached;
  const entries: Array<{ name: string; data: Buffer }> = [];
  for (const [dir, files] of Object.entries(samplePackages())) {
    for (const [file, text] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
      entries.push({ name: `${ROOT}/${dir}/${file}`, data: Buffer.from(text, "utf8") });
    }
  }
  cached = buildZip(entries);
  return cached;
}
