import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { extractBlocks, planBatchOutputs, runCli } from "../src/cli.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "mmd-viz-cli-test-"));
  tempDirs.push(dir);
  return dir;
}

function invoke(args: string[], stdin?: string) {
  let stdout = "";
  let stderr = "";
  const code = runCli(args, {
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
    stdinText: () => stdin ?? "",
    stdinIsTTY: stdin === undefined,
  });
  return { code, stdout, stderr };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("extractBlocks", () => {
  it("extracts indented list blocks and tilde fences, preserves fence meta, and ignores nested examples", () => {
    const md = [
      '```mermaid title="My title" theme=light',
      "flowchart LR",
      " a --> b",
      "```",
      "",
      "- item",
      "",
      "  ```mermaid",
      "  flowchart LR",
      "   c --> d",
      "  ```",
      "",
      "~~~mermaid",
      "flowchart LR",
      " e --> f",
      "~~~",
      "",
      "````markdown",
      "```mermaid",
      "flowchart LR",
      " g --> h",
      "```",
      "````",
    ].join("\n");

    const blocks = extractBlocks(md);
    expect(blocks).toEqual([
      { kind: "mermaid", source: "flowchart LR\n a --> b", meta: 'title="My title" theme=light' },
      { kind: "mermaid", source: "flowchart LR\n c --> d", meta: "" },
      { kind: "mermaid", source: "flowchart LR\n e --> f", meta: "" },
    ]);
  });

  it("extracts nested list blocks with 4+ space indentation and strips opening fence indent", () => {
    const md = ["- outer", "  - inner", "", "    ```markmap", "    # Root", "    - Child", "    ```"].join("\n");
    const blocks = extractBlocks(md);
    expect(blocks).toEqual([{ kind: "mindmap", source: "# Root\n- Child", meta: "" }]);
  });

  it("follows a fence that starts on a list item line", () => {
    const md = [
      "1. ```bash",
      "   npm install",
      "   ```",
      "- - ```mermaid",
      "    flowchart LR",
      "      a --> b",
      "    ```",
      "",
      "-     ```mermaid",
      "      four more spaces: indented code",
      "",
      "```mermaid",
      "flowchart LR",
      "  c --> d",
      "```",
    ].join("\n");
    expect(extractBlocks(md).map((block) => block.source)).toEqual([
      "flowchart LR\n  a --> b",
      "flowchart LR\n  c --> d",
    ]);
  });

  it("extracts blocks from block quotes, which end with their quote", () => {
    const md = [
      "> [!NOTE]",
      "> ```mermaid theme=light",
      "> flowchart LR",
      ">   a --> b",
      ">",
      ">   b --> c",
      "> ```",
      "",
      "- > ~~~mermaid",
      "  > flowchart LR",
      "  >   c --> d",
      "",
      "> > ```mermaid",
      "> > flowchart LR",
      "> not in the inner quote",
      "",
      "```text",
      "> ```mermaid",
      "> flowchart LR",
      "> ```",
      "```",
    ].join("\n");
    expect(extractBlocks(md)).toEqual([
      { kind: "mermaid", source: "flowchart LR\n  a --> b\n\n  b --> c", meta: "theme=light" },
      { kind: "mermaid", source: "flowchart LR\n  c --> d", meta: "" },
      { kind: "mermaid", source: "flowchart LR", meta: "" },
    ]);
  });

  it("does not treat 4-space indented text outside a list as a fenced block", () => {
    const md = ["Paragraph", "", "    ```mermaid", "    flowchart LR", "    a --> b", "    ```"].join("\n");
    expect(extractBlocks(md)).toEqual([]);
  });
});

describe("CLI extract mode", () => {
  it("applies fence meta options and extracts indented/tilde blocks while skipping examples", () => {
    const dir = makeTempDir();
    const mdPath = join(dir, "doc.md");
    const outDir = join(dir, "blocks");
    writeFileSync(
      mdPath,
      [
        '```mermaid title="My title" theme=light',
        "flowchart LR",
        " a --> b",
        "```",
        "",
        "- item",
        "",
        "  ```mermaid",
        "  flowchart LR",
        "   c --> d",
        "  ```",
        "",
        "~~~mermaid",
        "flowchart LR",
        " e --> f",
        "~~~",
        "",
        "````markdown",
        "```mermaid",
        "flowchart LR",
        " g --> h",
        "```",
        "````",
      ].join("\n"),
    );

    const res = invoke(["extract", mdPath, "-o", outDir]);
    expect(res.code).toBe(0);
    expect(readdirSync(outDir).sort()).toEqual(["doc-1.svg", "doc-2.svg", "doc-3.svg"]);

    const svg1 = readFileSync(join(outDir, "doc-1.svg"), "utf8");
    expect(svg1).toContain("My title");
    expect(svg1).toContain("--mv-bg: #F8FAFC");
    expect(readFileSync(join(outDir, "doc-2.svg"), "utf8")).toContain('data-id="c"');
    expect(readFileSync(join(outDir, "doc-3.svg"), "utf8")).toContain('data-id="e"');
  });

  it("continues rendering remaining blocks after an invalid block and reports block index", () => {
    const dir = makeTempDir();
    const mdPath = join(dir, "doc.md");
    const outDir = join(dir, "out");
    writeFileSync(
      mdPath,
      [
        "```mermaid",
        "flowchart LR",
        " a --> b",
        "```",
        "",
        "```mermaid",
        "not a diagram",
        "```",
        "",
        "```mermaid",
        "flowchart LR",
        " c --> d",
        "```",
      ].join("\n"),
    );

    const res = invoke(["extract", mdPath, "-o", outDir]);
    expect(res.code).toBe(1);
    expect(res.stderr).toContain(`${mdPath}[2]:`);
    expect(res.stderr).not.toContain("    at ");
    expect(readdirSync(outDir).sort()).toEqual(["doc-1.svg", "doc-3.svg"]);
  });
});

describe("CLI batch mode", () => {
  it("avoids overwriting when a.mmd and a.mindmap.md share a directory", () => {
    const dir = makeTempDir();
    const inDir = join(dir, "same");
    const outDir = join(dir, "same-out");
    mkdirSync(inDir);
    writeFileSync(join(inDir, "a.mmd"), "flowchart LR\n  a --> b\n");
    writeFileSync(join(inDir, "a.mindmap.md"), "# Root\n- item\n");
    writeFileSync(join(inDir, "only.mindmap.md"), "# Alone\n- x\n");

    const plan = planBatchOutputs(inDir, outDir, [
      join(inDir, "a.mindmap.md"),
      join(inDir, "a.mmd"),
      join(inDir, "only.mindmap.md"),
    ]);
    expect(plan.map((p) => p.outFile)).toEqual([
      join(outDir, "a.mindmap.svg"),
      join(outDir, "a.svg"),
      join(outDir, "only.svg"),
    ]);

    const res = invoke([inDir, "-o", outDir]);
    expect(res.code).toBe(0);
    expect(readdirSync(outDir).sort()).toEqual(["a.mindmap.svg", "a.svg", "only.svg"]);
    expect(readFileSync(join(outDir, "a.mindmap.svg"), "utf8")).toContain("Root");
    expect(readFileSync(join(outDir, "a.svg"), "utf8")).toContain('data-id="a"');
    expect(readFileSync(join(outDir, "only.svg"), "utf8")).toContain("Alone");
  });

  it("reports invalid files by name without a stack trace and renders the rest", () => {
    const dir = makeTempDir();
    const inDir = join(dir, "in");
    const outDir = join(dir, "out");
    mkdirSync(inDir);
    writeFileSync(join(inDir, "a.mmd"), "flowchart LR\n  a --> b\n");
    writeFileSync(join(inDir, "b.mmd"), "not a diagram\n");
    writeFileSync(join(inDir, "c.mmd"), "flowchart LR\n  c --> d\n");

    const res = invoke([inDir, "-o", outDir]);
    expect(res.code).toBe(1);
    expect(res.stderr).toContain("b.mmd:");
    expect(res.stderr).not.toContain("    at ");
    expect(readdirSync(outDir).sort()).toEqual(["a.svg", "c.svg"]);
  });

  it("reports a single invalid input file cleanly without a stack trace", () => {
    const dir = makeTempDir();
    const badPath = join(dir, "bad.mmd");
    writeFileSync(badPath, "not a diagram\n");

    const res = invoke([badPath]);
    expect(res.code).toBe(1);
    expect(res.stderr).toContain("bad.mmd:");
    expect(res.stderr).not.toContain("    at ");
  });
});
