#!/usr/bin/env node
import { mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { renderAnimatedSvg } from "./animate.js";
import { parseMeta } from "./markdown.js";
import { renderMindmapSvg } from "./mindmap-svg.js";
import { THEME_NAMES, type AnimateOptions, type ThemeName } from "./themes.js";

const HELP = `mmd-viz — Turn Mermaid diagrams into zero-JS styled & animated SVGs

Usage:
  mmd-viz <input.mmd> [options]
  mmd-viz <notes.mindmap.md> [options]              Markdown outline as a mind map
  mmd-viz <directory> [-o <outDir>] [options]       Batch-render all *.mmd and *.mindmap.md files
  mmd-viz extract <file.md> [-o <outDir>] [options] Extract & render \`\`\`mermaid and \`\`\`markmap blocks
  cat diagram.mmd | mmd-viz [options] > out.svg

Options:
  -o, --output <path>     Output SVG file (or output directory in batch/extract mode)
  --title <text>          Header badge above the diagram
  --footer <text>         Monospace footer pill below the diagram
  --theme <name>          Theme: ${THEME_NAMES.join(" | ")} (default: dark)
  --speed <multiplier>    Animation speed multiplier, e.g. 0.5, 1, 2 (default: 1)
  --transparent           Omit background card, dot grid, and ambient glows
  --static                Disable animations (styled static SVG)
  --prefix <id>           Prefix for internal SVG IDs (default: mmd)
  --mindmap               Read the input as a Markdown outline (headings, lists) and draw a mind map
  --expand-level <n>      Mind maps: show nodes down to this depth (root is 0)
  -h, --help              Show this help
`;

export interface Block {
  kind: "mermaid" | "mindmap";
  source: string;
  meta: string;
}

const LIST_ITEM_RE = /^([ \t]*)([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*)|[ \t]*)$/;
const FENCE_OPEN_RE = /^([ \t]*)(`{3,}|~{3,})(.*)$/;
const QUOTE_RE = /^[ \t]*> ?(.*)$/;

function indentWidth(whitespace: string): number {
  let width = 0;
  for (const ch of whitespace) width = ch === "\t" ? width + 4 - (width % 4) : width + 1;
  return width;
}

function stripIndent(line: string, cols: number): string {
  if (cols <= 0) return line;
  let removed = 0;
  let i = 0;
  while (i < line.length && removed < cols) {
    const ch = line[i];
    if (ch === " ") {
      removed += 1;
      i++;
    } else if (ch === "\t") {
      const step = 4 - (removed % 4);
      if (removed + step > cols) {
        return " ".repeat(removed + step - cols) + line.slice(i + 1);
      }
      removed += step;
      i++;
    } else {
      break;
    }
  }
  return line.slice(i);
}

/** Removes `depth` block quote markers; `null` when the line has fewer, so the quote has ended. */
function stripQuotes(line: string, depth: number): string | null {
  let rest = line;
  for (let i = 0; i < depth; i++) {
    const quote = QUOTE_RE.exec(rest);
    if (!quote) return null;
    rest = quote[1] ?? "";
  }
  return rest;
}

/**
 * Extracts fenced `mermaid` and `markmap` blocks from Markdown following CommonMark
 * fencing rules (backticks or tildes, nesting via longer fences, fences inside list items
 * and block quotes, and fence info/meta options).
 */
export function extractBlocks(markdown: string): Block[] {
  const blocks: Block[] = [];
  /** The open list items, for each block quote depth. */
  const listStacks: Array<Array<{ markerIndent: number; contentIndent: number }>> = [];
  let openFence: {
    char: "`" | "~";
    length: number;
    indent: number;
    containerIndent: number;
    quoteDepth: number;
    kind: "mermaid" | "mindmap" | null;
    meta: string;
    lines: string[];
  } | null = null;

  const flush = () => {
    if (!openFence) return;
    if (openFence.kind !== null) {
      const source = openFence.lines.join("\n").trim();
      if (source) blocks.push({ kind: openFence.kind, source, meta: openFence.meta });
    }
    openFence = null;
  };

  for (const rawLine of markdown.split(/\r?\n/)) {
    if (openFence !== null) {
      const line = stripQuotes(rawLine, openFence.quoteDepth);
      if (line !== null) {
        const leadingWs = /^[ \t]*/.exec(line)?.[0] ?? "";
        const rest = line.slice(leadingWs.length);
        const maxCloseIndent = Math.max(openFence.indent, openFence.containerIndent + 3);
        if (
          indentWidth(leadingWs) <= maxCloseIndent &&
          rest.length >= openFence.length &&
          rest[0] === openFence.char &&
          new RegExp(`^${openFence.char}{${openFence.length},}[ \\t]*$`).test(rest)
        ) {
          flush();
        } else {
          openFence.lines.push(stripIndent(line, openFence.indent));
        }
        continue;
      }
      flush();
    }

    // A line can open several containers before its content: `- > 1. ```mermaid`
    let line = rawLine;
    let quoteDepth = 0;
    while (line.trim()) {
      const lineIndent = indentWidth(/^[ \t]*/.exec(line)?.[0] ?? "");
      const listStack = (listStacks[quoteDepth] ??= []);

      // Update open list-item stack based on indentation
      const listMatch = LIST_ITEM_RE.exec(line);
      if (listMatch) {
        while (listStack.length > 0 && listStack.at(-1)!.markerIndent >= lineIndent) listStack.pop();
        const markerEnd = lineIndent + (listMatch[2] ?? "").length;
        const gap = listMatch[3] ? indentWidth(listMatch[3]) : 1;
        const content = listMatch[4] ?? "";
        const hasContent = content.trim().length > 0;
        listStack.push({ markerIndent: lineIndent, contentIndent: markerEnd + (hasContent && gap <= 4 ? gap : 1) });
        // Quotes of an earlier item are closed
        listStacks.length = quoteDepth + 1;
        line = " ".repeat(markerEnd + gap) + content;
        continue;
      }

      while (listStack.length > 0 && listStack.at(-1)!.contentIndent > lineIndent) listStack.pop();

      const containerIndent = listStack.at(-1)?.contentIndent ?? 0;
      if (lineIndent > containerIndent + 3) break;
      const quoteMatch = QUOTE_RE.exec(line);
      if (quoteMatch) {
        quoteDepth++;
        line = quoteMatch[1] ?? "";
        continue;
      }
      const fenceMatch = FENCE_OPEN_RE.exec(line);
      if (fenceMatch) {
        const marker = fenceMatch[2] ?? "```";
        const char = marker[0] as "`" | "~";
        const info = (fenceMatch[3] ?? "").trim();
        // CommonMark §4.5: backtick info strings cannot contain backticks
        if (char === "`" && info.includes("`")) break;
        const sep = info.search(/[ \t]/);
        const lang = sep < 0 ? info : info.slice(0, sep);
        const meta = sep < 0 ? "" : info.slice(sep + 1).trim();
        const kind = lang === "mermaid" ? "mermaid" : lang === "markmap" ? "mindmap" : null;
        openFence = {
          char,
          length: marker.length,
          indent: lineIndent,
          containerIndent,
          quoteDepth,
          kind,
          meta,
          lines: [],
        };
      }
      break;
    }
    // A blank line, or one with fewer markers, ends the deeper quotes
    listStacks.length = quoteDepth + 1;
  }
  flush();
  return blocks;
}

const MINDMAP_SUFFIX = ".mindmap.md";

function isMindmapFile(path: string): boolean {
  return path.toLowerCase().endsWith(MINDMAP_SUFFIX);
}

function collectMmdFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectMmdFiles(full));
    } else if (entry.isFile() && (entry.name.endsWith(".mmd") || isMindmapFile(entry.name))) {
      results.push(full);
    }
  }
  return results.sort();
}

export interface BatchEntry {
  file: string;
  outFile: string;
}

/**
 * Computes output SVG paths for batch mode. When a `.mmd` and `.mindmap.md` share
 * the same stem in one directory, the mind map is written as `<stem>.mindmap.svg`
 * so neither file overwrites the other.
 */
export function planBatchOutputs(rootDir: string, outRoot: string, files: readonly string[]): BatchEntry[] {
  const stemOf = (file: string) => relative(rootDir, file).replace(/(\.mindmap\.md|\.mmd)$/i, "");
  const stemCounts = new Map<string, number>();
  for (const file of files) {
    const stem = stemOf(file);
    stemCounts.set(stem, (stemCounts.get(stem) ?? 0) + 1);
  }
  return files.map((file) => {
    const stem = stemOf(file);
    const suffix = (stemCounts.get(stem) ?? 0) > 1 && isMindmapFile(file) ? ".mindmap.svg" : ".svg";
    return { file, outFile: join(outRoot, `${stem}${suffix}`) };
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface CliIo {
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
  stdinText?: () => string;
  stdinIsTTY?: boolean;
}

export function runCli(
  args: string[],
  io: CliIo = {
    stdout: (chunk) => process.stdout.write(chunk),
    stderr: (chunk) => process.stderr.write(chunk),
    stdinText: () => readFileSync(0, "utf8"),
    stdinIsTTY: Boolean(process.stdin.isTTY),
  },
): number {
  let values: {
    output?: string;
    title?: string;
    footer?: string;
    theme?: string;
    speed?: string;
    transparent: boolean;
    static: boolean;
    prefix?: string;
    mindmap: boolean;
    "expand-level"?: string;
    help: boolean;
  };
  let positionals: string[];
  try {
    const parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        output: { type: "string", short: "o" },
        title: { type: "string" },
        footer: { type: "string" },
        theme: { type: "string" },
        speed: { type: "string" },
        transparent: { type: "boolean", default: false },
        static: { type: "boolean", default: false },
        prefix: { type: "string" },
        mindmap: { type: "boolean", default: false },
        "expand-level": { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
    values = parsed.values;
    positionals = parsed.positionals;
  } catch (err) {
    io.stderr(`Error: ${errorMessage(err)}\n`);
    return 1;
  }

  if (values.help) {
    io.stdout(HELP);
    return 0;
  }

  const theme = (values.theme ?? "dark") as ThemeName;
  if (!THEME_NAMES.includes(theme)) {
    io.stderr(`Error: Invalid --theme "${theme}". Expected one of: ${THEME_NAMES.join(", ")}.\n`);
    return 1;
  }

  let speed = 1;
  if (values.speed !== undefined) {
    speed = Number.parseFloat(values.speed);
    if (!Number.isFinite(speed) || speed <= 0) {
      io.stderr(`Error: Invalid --speed "${values.speed}". Expected a positive number.\n`);
      return 1;
    }
  }

  let expandLevel: number | undefined;
  if (values["expand-level"] !== undefined) {
    expandLevel = Number.parseInt(values["expand-level"], 10);
    if (!Number.isInteger(expandLevel) || expandLevel < 0) {
      io.stderr(`Error: Invalid --expand-level "${values["expand-level"]}". Expected a whole number >= 0.\n`);
      return 1;
    }
  }

  const opts: AnimateOptions = {
    theme,
    animate: !values.static,
    transparent: values.transparent,
    speed,
  };
  if (values.title !== undefined) opts.title = values.title;
  if (values.footer !== undefined) opts.footer = values.footer;
  if (values.prefix !== undefined) opts.idPrefix = values.prefix;

  const render = (source: string, mindmap: boolean, options: AnimateOptions = opts) =>
    mindmap
      ? renderMindmapSvg(source, expandLevel === undefined ? options : { ...options, expandLevel })
      : renderAnimatedSvg(source, options);

  const inputPath = positionals[0];

  // Markdown extract mode: mmd-viz extract README.md [-o outDir]
  if (inputPath === "extract") {
    const mdPath = positionals[1];
    if (!mdPath) {
      io.stderr("Error: Provide a Markdown file path: mmd-viz extract <file.md>\n");
      return 1;
    }
    let mdContent: string;
    try {
      mdContent = readFileSync(mdPath, "utf8");
    } catch (err) {
      io.stderr(`${mdPath}: ${errorMessage(err)}\n`);
      return 1;
    }
    const blocks = extractBlocks(mdContent);
    if (blocks.length === 0) {
      io.stderr(`No \`\`\`mermaid or \`\`\`markmap blocks found in ${mdPath}\n`);
      return 0;
    }
    const outDir = values.output ? resolve(values.output) : dirname(resolve(mdPath));
    mkdirSync(outDir, { recursive: true });
    const stem = basename(mdPath).replace(/\.[^.]+$/, "");
    let exitCode = 0;
    blocks.forEach((block, idx) => {
      const outFile = join(outDir, `${stem}-${idx + 1}.svg`);
      try {
        const svg = render(block.source, block.kind === "mindmap", {
          ...opts,
          ...parseMeta(block.meta),
          idPrefix: `${opts.idPrefix ?? "mmd"}-${idx + 1}`,
        });
        writeFileSync(outFile, svg, "utf8");
        io.stdout(`${mdPath}[${idx + 1}] -> ${outFile}\n`);
      } catch (err) {
        io.stderr(`${mdPath}[${idx + 1}]: ${errorMessage(err)}\n`);
        exitCode = 1;
      }
    });
    return exitCode;
  }

  // Directory batch mode: convert all *.mmd and *.mindmap.md recursively
  if (inputPath && inputPath !== "-") {
    let isDir: boolean;
    try {
      isDir = statSync(inputPath).isDirectory();
    } catch (err) {
      io.stderr(`${inputPath}: ${errorMessage(err)}\n`);
      return 1;
    }
    if (isDir) {
      const rootDir = resolve(inputPath);
      const outRoot = values.output ? resolve(values.output) : rootDir;
      const files = collectMmdFiles(rootDir);
      if (files.length === 0) {
        io.stderr(`No .mmd or ${MINDMAP_SUFFIX} files found in ${inputPath}\n`);
        return 0;
      }
      const plan = planBatchOutputs(rootDir, outRoot, files);
      const seenOut = new Map<string, string>();
      let exitCode = 0;
      for (const { file, outFile } of plan) {
        const prev = seenOut.get(outFile);
        if (prev !== undefined) {
          io.stderr(`Error: Output path collision for ${outFile} (${prev} and ${file}).\n`);
          exitCode = 1;
          continue;
        }
        seenOut.set(outFile, file);
        try {
          const svg = render(readFileSync(file, "utf8"), isMindmapFile(file));
          mkdirSync(dirname(outFile), { recursive: true });
          writeFileSync(outFile, svg, "utf8");
          io.stdout(`${file} -> ${outFile}\n`);
        } catch (err) {
          io.stderr(`${file}: ${errorMessage(err)}\n`);
          exitCode = 1;
        }
      }
      return exitCode;
    }
  }

  let source: string;
  const label = inputPath && inputPath !== "-" ? inputPath : "stdin";
  try {
    if (inputPath && inputPath !== "-") {
      source = readFileSync(inputPath, "utf8");
    } else if (!io.stdinIsTTY) {
      source = (io.stdinText ?? (() => readFileSync(0, "utf8")))();
    } else {
      io.stderr("Error: Provide an input file, directory, or pipe Mermaid source on stdin.\n\n");
      io.stderr(HELP);
      return 1;
    }

    const svg = render(source, values.mindmap || (inputPath !== undefined && isMindmapFile(inputPath)));

    if (values.output) {
      mkdirSync(dirname(resolve(values.output)), { recursive: true });
      writeFileSync(values.output, svg, "utf8");
    } else {
      io.stdout(svg);
    }
    return 0;
  } catch (err) {
    io.stderr(`${label}: ${errorMessage(err)}\n`);
    return 1;
  }
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  const code = runCli(process.argv.slice(2));
  if (code !== 0) process.exitCode = code;
}
