/**
 * Edits to a mind map's Markdown, by outline id: rename a node, add a child
 * or a sibling, remove a branch. Each changes only the lines it must, so the
 * rest of the text (its headings, list markers, code, comments) stays as
 * written. A new node is written like its siblings (a heading, an item, a
 * paragraph); the first child of a heading or an item is a list item.
 *
 * Every edit reads its result again and keeps it only if the outline is the
 * old one with just that change: where Markdown would join or regroup the
 * neighbours (a paragraph meeting a paragraph, a list running on across a
 * blank line), the edit is refused and the Markdown comes back unchanged.
 */
import {
  cleanInline,
  type OutlineNode,
  type OutlineSource,
  type ParseOutlineOptions,
  parseOutline,
} from "./mindmap.js";

/** An edit's new Markdown, and the outline id of the node it made (if any). */
export interface OutlineEdit {
  markdown: string;
  id: string | undefined;
}

/** The outline node with this id, if any. */
export function findOutlineNode(root: OutlineNode, id: string): OutlineNode | undefined {
  if (root.id === id) return root;
  for (const child of root.children) {
    if (id === child.id || id.startsWith(`${child.id}.`)) return findOutlineNode(child, id);
  }
  return undefined;
}

/** The id of the parent of an outline id (`"0.2.1"` -> `"0.2"`), none for the root. */
export function parentOutlineId(id: string): string | undefined {
  const at = id.lastIndexOf(".");
  return at < 0 ? undefined : id.slice(0, at);
}

/** One line of label: newlines become spaces. */
const oneLine = (text: string) => text.replace(/\s*\r?\n\s*/g, " ").trim();

class Lines {
  readonly eol: string;
  readonly lines: string[];
  /** The byte order mark some Windows tools write, which is no part of the first line. */
  readonly bom: string;
  constructor(markdown: string) {
    this.eol = markdown.includes("\r\n") ? "\r\n" : "\n";
    this.bom = markdown.startsWith("\uFEFF") ? "\uFEFF" : "";
    this.lines = markdown.slice(this.bom.length).split(/\r?\n/);
  }
  blank(index: number) {
    const line = this.lines[index];
    return line === undefined || !line.trim();
  }
  /** Inserts after `index`, with blank lines around when `spaced` and there is text there. */
  insertAfter(index: number, line: string, spaced: boolean): number {
    const block = [line];
    if (spaced && !this.blank(index)) block.unshift("");
    if (spaced && index + 1 < this.lines.length && !this.blank(index + 1)) block.push("");
    this.lines.splice(index + 1, 0, ...block);
    return index + 1 + block.indexOf(line);
  }
  toString() {
    return this.bom + this.lines.join(this.eol);
  }
}

/** The outline's labels and nesting: what an edit must keep, apart from its change. */
interface Shape {
  content: string;
  children: Shape[];
}

const shapeOf = (node: OutlineNode): Shape => ({
  content: node.content,
  children: node.children.map(shapeOf),
});

/** The shape node at an outline id ("0" is the root). */
function shapeAt(root: Shape, id: string): Shape | undefined {
  let node: Shape | undefined = root;
  for (const index of id.split(".").slice(1)) node = node?.children[Number(index)];
  return node;
}

const sameShape = (a: Shape, b: Shape) => JSON.stringify(a) === JSON.stringify(b);

/** The node written at this line, if any. */
function nodeAtLine(root: OutlineNode, line: number): OutlineNode | undefined {
  if (root.source?.line === line) return root;
  for (const child of root.children) {
    const found = nodeAtLine(child, line);
    if (found) return found;
  }
  return undefined;
}

/**
 * The edit, if its outline is the old one changed by `change` (and the node
 * written at `added.line` has `added.id`); else nothing.
 */
function checked(
  before: OutlineNode,
  change: (shape: Shape) => void,
  markdown: string,
  options: ParseOutlineOptions,
  added?: { line: number; id: string },
): string | undefined {
  let expected = shapeOf(before);
  change(expected);
  // A root named by the title with one node left: that node is the root now
  const [only] = expected.children;
  if (!before.source && before.children.length > 1 && expected.children.length === 1 && only) {
    expected = only;
  }
  const { root } = parseOutline(markdown, options);
  if (!sameShape(shapeOf(root), expected)) return undefined;
  if (added && nodeAtLine(root, added.line)?.id !== added.id) return undefined;
  return markdown;
}

/** Sets or adds the frontmatter `title`. */
function setTitle(markdown: string, title: string): string {
  const line = `title: ${JSON.stringify(title)}`;
  const match = /^(﻿?---[ \t]*\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/.exec(markdown);
  if (!match) {
    const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
    const bom = markdown.startsWith("\uFEFF") ? "\uFEFF" : "";
    return `${bom}---${eol}${line}${eol}---${eol}${markdown.slice(bom.length)}`;
  }
  const [whole, open = "", yaml = "", close = ""] = match;
  const eol = open.endsWith("\r\n") ? "\r\n" : "\n";
  const next = /^title:.*$/m.test(yaml)
    ? yaml.replace(/^title:.*$/m, () => line)
    : `${line}${yaml ? `${eol}${yaml}` : ""}`;
  return `${open}${next}${close}${markdown.slice(whole.length)}`;
}

/**
 * Gives a node new text (its Markdown, one line; fold comments are kept).
 * A root named by the title gets a new frontmatter `title`.
 */
export function renameOutlineNode(
  markdown: string,
  id: string,
  text: string,
  options: ParseOutlineOptions = {},
): string {
  const { root } = parseOutline(markdown, options);
  const node = findOutlineNode(root, id);
  const label = oneLine(text);
  if (!node || !label) return markdown;
  const source = node.source;
  let next: string;
  if (source) {
    const lines = new Lines(markdown);
    const written = `${source.prefix}${label}${source.marks ? ` ${source.marks}` : ""}`;
    lines.lines.splice(source.line, source.lineEnd - source.line + 1, written);
    next = lines.toString();
  } else if (id === "0") {
    next = setTitle(markdown, label);
  } else {
    return markdown;
  }
  const renamed = (shape: Shape) => {
    const at = shapeAt(shape, id);
    if (at) at.content = cleanInline(label);
  };
  return checked(root, renamed, next, options) ?? markdown;
}

/** Inserts a node into a shape at `id` (its parent's child at that index). */
const inserted = (id: string, content: string) => (shape: Shape) => {
  const parentId = parentOutlineId(id);
  if (parentId === undefined) return;
  const index = Number(id.slice(parentId.length + 1));
  shapeAt(shape, parentId)?.children.splice(index, 0, { content, children: [] });
};

/** The edit that added a node at `id`, written at `line`, if it checks out. */
function addition(
  before: OutlineNode,
  lines: Lines,
  options: ParseOutlineOptions,
  label: string,
  line: number,
  id: string,
): OutlineEdit | undefined {
  const next = checked(before, inserted(id, cleanInline(label)), lines.toString(), options, { line, id });
  return next === undefined ? undefined : { markdown: next, id };
}

/** Adds a node after this one, written like it (not to the root: it has no siblings). */
export function addOutlineSibling(
  markdown: string,
  id: string,
  text: string,
  options: ParseOutlineOptions = {},
): OutlineEdit {
  const unchanged = { markdown, id: undefined };
  const { root } = parseOutline(markdown, options);
  const node = findOutlineNode(root, id);
  const parentId = parentOutlineId(id);
  const label = oneLine(text);
  if (!node?.source || parentId === undefined || !label) return unchanged;
  const lines = new Lines(markdown);
  const { end, prefix, kind } = node.source;
  const line = lines.insertAfter(end, `${prefix}${label}`, kind !== "item");
  const newId = `${parentId}.${Number(id.slice(parentId.length + 1)) + 1}`;
  return addition(root, lines, options, label, line, newId) ?? unchanged;
}

/**
 * Adds a node as the last child of this one. A paragraph becomes a list item
 * first (a paragraph has no children in Markdown); one in a blockquote can't.
 */
export function addOutlineChild(
  markdown: string,
  id: string,
  text: string,
  options: ParseOutlineOptions = {},
): OutlineEdit {
  const unchanged = { markdown, id: undefined };
  const { root, title } = parseOutline(markdown, options);
  const node = findOutlineNode(root, id);
  const label = oneLine(text);
  if (!node || !label) return unchanged;
  const lines = new Lines(markdown);
  const newId = `${id}.${node.children.length}`;
  const done = (line: number) => addition(root, lines, options, label, line, newId) ?? unchanged;

  const last = node.children.at(-1);
  if (last?.source) {
    const { end, prefix, kind } = last.source;
    return done(lines.insertAfter(end, `${prefix}${label}`, kind !== "item"));
  }
  const source: OutlineSource | undefined = node.source;
  if (!source) {
    if (node.children.length) return unchanged;
    // An empty map: its label as the root heading, the child under it. Without
    // a label the child is the only node, so it is the root.
    const rootLabel = oneLine(options.rootLabel ?? title ?? "");
    // Before the final newline
    let at = lines.lines.length - (lines.lines.at(-1) === "" ? 2 : 1);
    if (!rootLabel) {
      lines.insertAfter(at, `- ${label}`, false);
      return { markdown: lines.toString(), id: "0" };
    }
    // Right under the frontmatter, else set apart
    at = lines.insertAfter(at, `# ${rootLabel}`, !/^---[ \t]*$/.test(lines.lines[at] ?? ""));
    at = lines.insertAfter(at, "", false);
    return done(lines.insertAfter(at, `- ${label}`, false));
  }
  if (source.kind === "heading") {
    return done(lines.insertAfter(source.end, `- ${label}`, true));
  }
  let prefix = source.prefix;
  if (source.kind === "paragraph") {
    if (prefix.includes(">")) return unchanged;
    prefix = `${prefix}- `;
    lines.lines.splice(
      source.line,
      source.lineEnd - source.line + 1,
      `${prefix}${source.text}${source.marks ? ` ${source.marks}` : ""}`,
    );
  }
  // Under the item's text: indented to where it starts
  const indent = prefix.replace(/[^\t]/g, " ");
  const end = source.kind === "paragraph" ? source.line : source.end;
  return done(lines.insertAfter(end, `${indent}- ${label}`, false));
}

/**
 * Removes a node with its branch (not the root). Where that would join its
 * neighbours, a blank line stays between them.
 */
export function removeOutlineNode(markdown: string, id: string, options: ParseOutlineOptions = {}): string {
  const { root } = parseOutline(markdown, options);
  const node = findOutlineNode(root, id);
  const parentId = parentOutlineId(id);
  if (!node?.source || parentId === undefined) return markdown;
  const index = Number(id.slice(parentId.length + 1));
  const removed = (shape: Shape) => {
    shapeAt(shape, parentId)?.children.splice(index, 1);
  };
  const { line, end } = node.source;
  const attempt = (keepApart: boolean) => {
    const lines = new Lines(markdown);
    lines.lines.splice(line, end - line + 1);
    if (keepApart) {
      if (!lines.blank(line - 1) && !lines.blank(line)) lines.lines.splice(line, 0, "");
    } else if (line > 0 && line < lines.lines.length && lines.blank(line - 1) && lines.blank(line)) {
      // No double blank line where it was
      lines.lines.splice(line, 1);
    }
    return checked(root, removed, lines.toString(), options);
  };
  return attempt(false) ?? attempt(true) ?? markdown;
}
