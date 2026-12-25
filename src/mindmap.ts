import type { MindmapModel } from "pele";
import { parse, register } from "pele/core";
import mindmap from "pele/diagrams/mindmap";

// Only the mindmap type, so `mmd-viz/mindmap` stays small. pele/core is the
// instance pele/lazy uses too: models from here render there.
register(mindmap);

export {
  addOutlineChild,
  addOutlineSibling,
  findOutlineNode,
  parentOutlineId,
  removeOutlineNode,
  renameOutlineNode,
} from "./outline-edit.js";
export type { OutlineEdit } from "./outline-edit.js";

/**
 * Mind maps from plain Markdown: headings, nested lists and paragraphs become
 * branches (the format markmap reads), drawn by pele's mindmap layout.
 */

export interface OutlineNode {
  /** Stable path id: "0" is the root, "0.2.1" the second child of its third child. */
  id: string;
  /** Inline Markdown of the node (bold, italic, code, strikethrough). */
  content: string;
  children: OutlineNode[];
  /** Folded in the source (`<!-- markmap: fold -->` or `foldAll` above it). */
  folded: boolean;
  /** Where the node is written; absent on a root named by `rootLabel` or the title. */
  source?: OutlineSource;
}

/** Where an outline node is written in its Markdown (line indices from 0, frontmatter included). */
export interface OutlineSource {
  kind: "heading" | "item" | "paragraph";
  /** First line of the node's own text. */
  line: number;
  /** Last line of its own text (continuation lines of an item or paragraph). */
  lineEnd: number;
  /** Last line of its branch (its own text, its children and, for a heading, its section). */
  end: number;
  /** What comes before the text on its first line: `## `, `  - `, `> `. */
  prefix: string;
  /** Heading level (1-6). */
  level?: number;
  /** The node's Markdown as written, without fold comments: what an editor shows. */
  text: string;
  /** Its fold comments (`<!-- markmap: fold -->`), kept when the text is replaced. */
  marks: string;
}

export interface Outline {
  root: OutlineNode;
  /** The frontmatter `title`, if any. */
  title: string | undefined;
}

export interface ParseOutlineOptions {
  /**
   * Label of the root when the text has several top-level items (a single
   * top-level heading or item is the root itself). Defaults to the frontmatter
   * `title`, else an empty root.
   */
  rootLabel?: string;
}

export interface MindmapModelOptions {
  /**
   * Show nodes down to this depth (the root is 0); deeper branches are folded.
   * `-1` (default) shows all, except what the source folds.
   */
  expandLevel?: number;
  /**
   * Per-node overrides by id: `true` folds a node, `false` unfolds it,
   * whatever `expandLevel` and the source say.
   */
  folds?: ReadonlyMap<string, boolean>;
  /** Class given to folded nodes that have hidden children. Defaults to `"mmd-folded"`. */
  foldedClass?: string;
  /** Label of a folded node, e.g. `(text, n) => \`${text} +${n}\``. Defaults to its text. */
  foldedLabel?: (content: string, hiddenCount: number) => string;
}

const FENCE_OPEN = /^([ \t]*)(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const LIST_ITEM = /^([ \t]*)(?:[-*+]|\d{1,9}[.)])(?:[ \t]+(.*))?$/;
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const FOLD_COMMENT = /<!--\s*markmap:\s*(fold|foldAll)\s*-->/gi;
const SINGLE_FOLD_COMMENT = /^<!--\s*markmap:\s*(?:fold|foldAll)\s*-->$/i;

interface Draft {
  content: string;
  children: Draft[];
  folded: boolean;
  foldAll: boolean;
  parent: Draft | null;
  end: number;
  source?: Omit<OutlineSource, "end" | "text" | "marks"> & { raw: string[] };
}

const newDraft = (parent: Draft | null): Draft => ({
  content: "",
  children: [],
  folded: false,
  foldAll: false,
  parent,
  end: -1,
});

/** A YAML scalar's text: `"..."` with its escapes, `'...'` with `''` for a quote. */
function unquote(value: string): string {
  if (/^".*"$/.test(value)) {
    try {
      return String(JSON.parse(value));
    } catch {
      return value.slice(1, -1);
    }
  }
  if (/^'.*'$/.test(value)) return value.slice(1, -1).replaceAll("''", "'");
  return value;
}

const FRONTMATTER = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** Splits off a leading `---` YAML block; returns its `title`, the rest and its line count. */
function stripFrontmatter(markdown: string): {
  title: string | undefined;
  body: string;
  lines: number;
} {
  const match = FRONTMATTER.exec(markdown);
  if (!match) return { title: undefined, body: markdown.replace(/^\uFEFF/, ""), lines: 0 };
  const titleLine = /^title:[ \t]*(.*)$/m.exec(match[1] ?? "");
  const title = unquote(titleLine?.[1]?.trim() ?? "") || undefined;
  return {
    title,
    body: markdown.slice(match[0].length),
    lines: match[0].split("\n").length - (match[0].endsWith("\n") ? 1 : 0),
  };
}

function indentWidth(whitespace: string): number {
  let width = 0;
  for (const char of whitespace) width = char === "\t" ? width + 4 - (width % 4) : width + 1;
  return width;
}

/** Finds the end index (exclusive) of a CommonMark inline code span starting at `start`, or -1. */
function findCodeSpanEnd(text: string, start: number): number {
  let openEnd = start;
  while (openEnd < text.length && text[openEnd] === "`") openEnd++;
  const ticks = openEnd - start;
  let j = openEnd;
  while (j < text.length) {
    if (text[j] !== "`") {
      j++;
      continue;
    }
    let runEnd = j;
    while (runEnd < text.length && text[runEnd] === "`") runEnd++;
    if (runEnd - j === ticks) return runEnd;
    j = runEnd;
  }
  return -1;
}

/**
 * Strips non-markmap HTML comments from a single line, tracking multi-line
 * comments across lines while leaving inline code spans and markmap fold
 * comments intact.
 */
function stripHtmlComments(
  line: string,
  inComment: boolean,
): { text: string; inComment: boolean; hadComment: boolean } {
  let out = "";
  let i = 0;
  let inside = inComment;
  let hadComment = inComment;
  while (i < line.length) {
    if (inside) {
      const close = line.indexOf("-->", i);
      if (close < 0) return { text: out, inComment: true, hadComment: true };
      inside = false;
      i = close + 3;
      continue;
    }
    if (line[i] === "`") {
      const spanEnd = findCodeSpanEnd(line, i);
      if (spanEnd !== -1) {
        out += line.slice(i, spanEnd);
        i = spanEnd;
        continue;
      }
      while (i < line.length && line[i] === "`") out += line[i++];
      continue;
    }
    if (line.startsWith("<!--", i)) {
      const close = line.indexOf("-->", i + 4);
      if (close < 0) return { text: out, inComment: true, hadComment: true };
      const comment = line.slice(i, close + 3);
      if (SINGLE_FOLD_COMMENT.test(comment)) {
        out += comment;
      } else {
        hadComment = true;
      }
      i = close + 3;
      continue;
    }
    out += line[i++];
  }
  return { text: out, inComment: inside, hadComment };
}

/** Inline Markdown pele can draw: links and images become their text, HTML goes. */
export function cleanInline(text: string): string {
  // Mask inline code spans so tags, links and comments inside backticks stay literal
  const spans: string[] = [];
  let mark = "\uE000";
  while (text.includes(mark)) mark += "\uE000";

  let masked = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "`") {
      const spanEnd = findCodeSpanEnd(text, i);
      if (spanEnd !== -1) {
        const idx = spans.push(text.slice(i, spanEnd)) - 1;
        masked += `${mark}${idx}${mark}`;
        i = spanEnd;
        continue;
      }
      while (i < text.length && text[i] === "`") masked += text[i++];
      continue;
    }
    masked += text[i++];
  }

  const cleaned = masked
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<(https?:\/\/[^>\s]+)>/g, "$1")
    .replace(/<\/?[A-Za-z][^>]*>/g, "")
    .replace(/^\[ \][ \t]+/, "☐ ")
    .replace(/^\[[xX]\][ \t]+/, "☑ ")
    .replace(/[ \t]+/g, " ")
    .trim();

  if (spans.length === 0) return cleaned;
  return cleaned.replace(new RegExp(`${mark}(\\d+)${mark}`, "g"), (_m, idx: string) => spans[Number(idx)] ?? "");
}

/**
 * Markdown to an outline tree: headings nest by level, list items by
 * indentation (under the heading above them), and paragraphs are leaves.
 * Code blocks, tables and thematic breaks are left out.
 */
export function parseOutline(markdown: string, options: ParseOutlineOptions = {}): Outline {
  const { title, body, lines: offset } = stripFrontmatter(markdown);
  const top = newDraft(null);
  // Open headings, each with the level it was written at.
  const headings: Array<{ level: number; node: Draft }> = [];
  // Open list items under the innermost heading, with their marker and content columns.
  let items: Array<{ indent: number; contentIndent: number; node: Draft }> = [];
  // What a continuation line or paragraph line appends to.
  let open: Draft | null = null;
  let openIsItem = false;
  let fence: { char: "`" | "~"; length: number; maxCloseIndent: number } | null = null;
  let inComment = false;
  // Whose branch a code block's lines are part of
  let fenceOwner: Draft = top;
  let lineNo = offset - 1;

  const parent = (): Draft => headings.at(-1)?.node ?? top;
  // A block (code, table, rule) indented under a list item is part of it, else of the heading
  const blockOwner = (line: string): Draft => {
    const indent = indentWidth(/^[ \t]*/.exec(line)?.[0] ?? "");
    for (let at = items.length - 1; at >= 0; at--) {
      const entry = items[at];
      if (entry && entry.indent < indent) return entry.node;
    }
    return parent();
  };
  const containerIndentFor = (lineIndent: number): number => {
    for (let at = items.length - 1; at >= 0; at--) {
      const entry = items[at];
      if (entry && entry.indent < lineIndent) return entry.contentIndent;
    }
    return 0;
  };
  // The line belongs to this node's branch, and to its ancestors'.
  const touch = (node: Draft | null) => {
    for (let at = node; at; at = at.parent) at.end = Math.max(at.end, lineNo);
  };
  const add = (container: Draft, raw: string, kind: OutlineSource["kind"], prefix: string, level?: number): Draft => {
    const node = newDraft(container);
    node.source = {
      kind,
      line: lineNo,
      lineEnd: lineNo,
      prefix,
      raw: [],
      ...(level === undefined ? {} : { level }),
    };
    appendText(node, raw);
    container.children.push(node);
    touch(node);
    return node;
  };

  for (const rawLine of body.split(/\r?\n/)) {
    lineNo++;
    const rawLeading = /^[ \t]*/.exec(rawLine)?.[0] ?? "";
    const rawIndent = indentWidth(rawLeading);
    if (fence !== null) {
      touch(fenceOwner);
      const rest = rawLine.slice(rawLeading.length);
      if (
        rawIndent <= fence.maxCloseIndent &&
        rest.length >= fence.length &&
        rest[0] === fence.char &&
        new RegExp(`^${fence.char}{${fence.length},}[ \\t]*$`).test(rest)
      ) {
        fence = null;
      }
      continue;
    }
    if (!inComment) {
      const fenceOpen = FENCE_OPEN.exec(rawLine);
      if (fenceOpen) {
        const marker = fenceOpen[2] ?? "```";
        const char = marker[0] as "`" | "~";
        const info = (fenceOpen[3] ?? "").trim();
        const containerIndent = containerIndentFor(rawIndent);
        if (rawIndent <= containerIndent + 3 && !(char === "`" && info.includes("`"))) {
          fence = { char, length: marker.length, maxCloseIndent: Math.max(rawIndent, containerIndent + 3) };
          open = null;
          fenceOwner = blockOwner(rawLine);
          touch(fenceOwner);
          continue;
        }
      }
    }

    const stripped = stripHtmlComments(rawLine, inComment);
    inComment = stripped.inComment;
    const line = stripped.text;
    if (!line.trim()) {
      // A blank line or comment-only line ends a paragraph; a list item may still continue (indented).
      if (!openIsItem) open = null;
      if (stripped.hadComment) touch(blockOwner(rawLine));
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      const level = heading[1]?.length ?? 1;
      while ((headings.at(-1)?.level ?? 0) >= level) headings.pop();
      const node = add(parent(), heading[2] ?? "", "heading", `${"#".repeat(level)} `, level);
      headings.push({ level, node });
      items = [];
      open = null;
      openIsItem = false;
      continue;
    }

    if (THEMATIC_BREAK.test(line) || /^\s*\|/.test(line)) {
      open = null;
      openIsItem = false;
      touch(blockOwner(line));
      continue;
    }

    const item = LIST_ITEM.exec(line);
    if (item) {
      const indent = indentWidth(item[1] ?? "");
      while ((items.at(-1)?.indent ?? -1) >= indent) items.pop();
      const content = item[2] ?? "";
      const prefix = line.slice(0, line.length - content.length).replace(/[ \t]*$/, " ");
      const node = add(items.at(-1)?.node ?? parent(), content, "item", prefix);
      items.push({ indent, contentIndent: indentWidth(prefix), node });
      open = node;
      openIsItem = true;
      continue;
    }

    const text = line.replace(/^ {0,3}>[ \t]?/, "");
    const indent = indentWidth(/^[ \t]*/.exec(line)?.[0] ?? "");
    if (open && (!openIsItem || indent > (items.at(-1)?.indent ?? 0))) {
      // A paragraph's next line, or an item's indented continuation.
      appendText(open, text);
      if (open.source) open.source.lineEnd = lineNo;
      touch(open);
      continue;
    }
    // A paragraph: a leaf under the heading (a line left of a list ends the list).
    items = [];
    const trimmed = text.trimStart();
    open = add(parent(), trimmed, "paragraph", line.slice(0, line.length - trimmed.length));
    openIsItem = false;
  }

  const roots = top.children.flatMap((child) => (child.content ? [child] : child.children));
  let rootDraft: Draft;
  const [only] = roots;
  if (roots.length === 1 && only) {
    rootDraft = only;
  } else {
    rootDraft = top;
    top.content = cleanInline(options.rootLabel ?? title ?? "");
  }
  return { root: finish(rootDraft, "0", false), title };
}

function appendText(node: Draft, raw: string) {
  node.source?.raw.push(raw);
  const marks = [...raw.matchAll(FOLD_COMMENT)].map((match) => match[1]?.toLowerCase());
  if (marks.includes("fold")) node.folded = true;
  if (marks.includes("foldall")) node.foldAll = node.folded = true;
  const text = cleanInline(raw);
  if (text) node.content = node.content ? `${node.content} ${text}` : text;
}

function finish(draft: Draft, id: string, foldAll: boolean): OutlineNode {
  const inherited = foldAll || draft.foldAll;
  let source: OutlineSource | undefined;
  if (draft.source) {
    const { raw, ...where } = draft.source;
    const written = raw.map((part) => part.trim()).join(" ");
    source = {
      ...where,
      end: draft.end,
      text: written
        .replace(FOLD_COMMENT, "")
        .replace(/[ \t]+/g, " ")
        .trim(),
      marks: [...written.matchAll(FOLD_COMMENT)].map((match) => match[0]).join(" "),
    };
  }
  return {
    id,
    content: draft.content,
    folded: draft.folded || inherited,
    ...(source ? { source } : {}),
    children: draft.children
      // Comment-only lines leave empty nodes behind; their children move up.
      .flatMap((child) => (child.content ? [child] : child.children))
      .map((child, index) => finish(child, `${id}.${index}`, inherited)),
  };
}

/** Whether a node's children are hidden, given the model options. */
export function isFolded(node: OutlineNode, depth: number, options: MindmapModelOptions = {}) {
  const override = options.folds?.get(node.id);
  if (override !== undefined) return override;
  const expandLevel = options.expandLevel ?? -1;
  return node.folded || (expandLevel >= 0 && depth >= expandLevel);
}

/** Number of nodes below a node. */
export function countDescendants(node: OutlineNode): number {
  return node.children.reduce((sum, child) => sum + 1 + countDescendants(child), 0);
}

/**
 * The outline as pele's mindmap model, without the branches folded away.
 * Each node's `nodeId` is its outline id, so it shows as `data-id` in the SVG.
 *
 * Pele only renders models its own `parse()` made, so this parses a skeleton
 * (one placeholder node per line) and then sets each node's label, id, shape
 * and class: labels never pass through Mermaid syntax, so nothing in them
 * needs escaping.
 */
export function toMindmapModel(outline: Outline, options: MindmapModelOptions = {}): MindmapModel {
  const foldedClass = options.foldedClass ?? "mmd-folded";
  const shown: Array<{ node: OutlineNode; folded: boolean }> = [];
  let skeleton = "mindmap\n";
  const visit = (node: OutlineNode, depth: number) => {
    const folded = node.children.length > 0 && isFolded(node, depth, options);
    shown.push({ node, folded });
    skeleton += `${"  ".repeat(depth + 1)}n${shown.length}["x"]\n`;
    if (!folded) for (const child of node.children) visit(child, depth + 1);
  };
  visit(outline.root, 0);

  const model = parse(skeleton) as MindmapModel;
  model.nodes.forEach((pelesNode, index) => {
    const entry = shown[index];
    if (!entry) return;
    pelesNode.nodeId = entry.node.id;
    pelesNode.descr =
      options.foldedLabel && entry.folded
        ? options.foldedLabel(entry.node.content, countDescendants(entry.node))
        : entry.node.content;
    // Plain text, a pill when it has children; a folded node keeps the pill look.
    pelesNode.type = entry.folded ? 1 : 0;
    if (entry.folded) pelesNode.class = foldedClass;
  });
  return model;
}

/** Markdown straight to pele's mindmap model. */
export function markdownToMindmap(
  markdown: string,
  options: ParseOutlineOptions & MindmapModelOptions = {},
): MindmapModel {
  return toMindmapModel(parseOutline(markdown, options), options);
}
