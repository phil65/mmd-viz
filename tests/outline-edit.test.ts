import { describe, expect, it } from "vitest";
import {
  addOutlineChild,
  addOutlineSibling,
  findOutlineNode,
  parentOutlineId,
  parseOutline,
  removeOutlineNode,
  renameOutlineNode,
} from "../src/index.js";

const MAP = `---
title: Trip
---
# Trip

## Packing <!-- markmap: fold -->
- clothes
  - socks
- **tools** and [maps](https://example.com)

## Route
Start early
and drive

\`\`\`
code
\`\`\`

## Food
`;

const label = (markdown: string, id: string) => findOutlineNode(parseOutline(markdown).root, id)?.content;

describe("outline sources", () => {
  it("records where each node is written, frontmatter lines included", () => {
    const { root } = parseOutline(MAP);
    expect(root.source).toMatchObject({ kind: "heading", line: 3, end: 18, level: 1 });
    const packing = findOutlineNode(root, "0.0")?.source;
    expect(packing).toMatchObject({
      kind: "heading",
      line: 5,
      end: 8,
      prefix: "## ",
      text: "Packing",
      marks: "<!-- markmap: fold -->",
    });
    expect(findOutlineNode(root, "0.0.0")?.source).toMatchObject({
      kind: "item",
      line: 6,
      end: 7,
      prefix: "- ",
    });
    expect(findOutlineNode(root, "0.0.0.0")?.source?.prefix).toBe("  - ");
    expect(findOutlineNode(root, "0.0.1")?.source?.text).toBe("**tools** and [maps](https://example.com)");
    // A paragraph spans its lines; a heading's section takes its code blocks
    expect(findOutlineNode(root, "0.1.0")?.source).toMatchObject({
      kind: "paragraph",
      line: 11,
      lineEnd: 12,
      text: "Start early and drive",
    });
    expect(findOutlineNode(root, "0.1")?.source?.end).toBe(16);
  });

  it("has none for a root named by the title", () => {
    expect(parseOutline("---\ntitle: T\n---\n- a\n- b\n").root.source).toBeUndefined();
  });

  it("gives parent ids", () => {
    expect(parentOutlineId("0.2.1")).toBe("0.2");
    expect(parentOutlineId("0")).toBeUndefined();
  });
});

describe("renameOutlineNode", () => {
  it("replaces only the node's text, keeping its prefix and fold comments", () => {
    const out = renameOutlineNode(MAP, "0.0", "Gear");
    expect(out).toContain("## Gear <!-- markmap: fold -->\n- clothes");
    expect(renameOutlineNode(MAP, "0.0.0.0", "warm\nsocks")).toContain("  - warm socks\n");
    expect(out.replace("## Gear", "## Packing")).toBe(MAP);
  });

  it("joins a paragraph's lines into one", () => {
    expect(renameOutlineNode(MAP, "0.1.0", "Leave at 6")).toContain("## Route\nLeave at 6\n\n```");
  });

  it("sets the frontmatter title of a root named by it", () => {
    expect(renameOutlineNode("---\ntitle: T\n---\n- a\n- b\n", "0", "New")).toBe('---\ntitle: "New"\n---\n- a\n- b\n');
    expect(renameOutlineNode("- a\n- b\n", "0", "New")).toBe('---\ntitle: "New"\n---\n- a\n- b\n');
  });

  it("keeps CRLF line endings", () => {
    expect(renameOutlineNode("# R\r\n- a\r\n", "0.0", "b")).toBe("# R\r\n- b\r\n");
  });
});

describe("addOutlineSibling", () => {
  it("writes an item like its sibling, after its branch", () => {
    const { markdown, id } = addOutlineSibling(MAP, "0.0.0", "shoes");
    expect(markdown).toContain("- clothes\n  - socks\n- shoes\n- **tools**");
    expect(id).toBe("0.0.1");
    expect(label(markdown, "0.0.2")).toBe("**tools** and maps");
  });

  it("writes a heading after its section, set apart by blank lines", () => {
    const { markdown, id } = addOutlineSibling(MAP, "0.1", "Stops");
    expect(markdown).toContain("```\n\n## Stops\n\n## Food");
    expect(id).toBe("0.2");
    expect(label(markdown, "0.3")).toBe("Food");
  });

  it("writes a paragraph after a paragraph, with a blank line", () => {
    const { markdown, id } = addOutlineSibling("# R\none\n", "0.0", "two");
    expect(markdown).toBe("# R\none\n\ntwo\n");
    expect(id).toBe("0.1");
  });

  it("does nothing to the root", () => {
    expect(addOutlineSibling(MAP, "0", "x")).toEqual({ markdown: MAP, id: undefined });
  });
});

describe("addOutlineChild", () => {
  it("adds after the last child, written like it", () => {
    const { markdown, id } = addOutlineChild(MAP, "0", "Budget");
    expect(markdown.endsWith("## Food\n\n## Budget\n")).toBe(true);
    expect(id).toBe("0.3");
  });

  it("gives a heading without children a list item", () => {
    const { markdown, id } = addOutlineChild(MAP, "0.2", "snacks");
    expect(markdown.endsWith("## Food\n\n- snacks\n")).toBe(true);
    expect(id).toBe("0.2.0");
  });

  it("indents the first child of an item under its text", () => {
    const { markdown, id } = addOutlineChild("# R\n- a\n1. b\n", "0.1", "c");
    expect(markdown).toBe("# R\n- a\n1. b\n   - c\n");
    expect(id).toBe("0.1.0");
  });

  it("turns a paragraph into an item to give it a child", () => {
    const { markdown, id } = addOutlineChild("# R\none\n\n## S\n", "0.0", "sub");
    expect(markdown).toBe("# R\n- one\n  - sub\n\n## S\n");
    expect(id).toBe("0.0.0");
  });

  it("starts an empty map with its label as the root", () => {
    const { markdown, id } = addOutlineChild("", "0", "first", { rootLabel: "Map" });
    expect(markdown).toBe("# Map\n\n- first\n");
    expect(id).toBe("0.0");
    // Without a label the only node is the root
    expect(addOutlineChild("", "0", "first")).toEqual({ markdown: "- first\n", id: "0" });
    expect(addOutlineChild("---\ntitle: T\n---\n", "0", "a").markdown).toBe("---\ntitle: T\n---\n# T\n\n- a\n");
  });

  it("adds to a root named by the title after the last top-level node", () => {
    const { markdown, id } = addOutlineChild("- a\n- b\n", "0", "c", { rootLabel: "R" });
    expect(markdown).toBe("- a\n- b\n- c\n");
    expect(id).toBe("0.2");
  });
});

describe("removeOutlineNode", () => {
  it("removes a node with its branch", () => {
    expect(removeOutlineNode(MAP, "0.0.0")).toContain("## Packing <!-- markmap: fold -->\n- **tools**");
  });

  it("removes a heading's section and leaves no double blank line", () => {
    const out = removeOutlineNode(MAP, "0.1");
    expect(out).toContain("- **tools** and [maps](https://example.com)\n\n## Food\n");
    expect(out).not.toContain("code");
  });

  it("does nothing to the root or an unknown id", () => {
    expect(removeOutlineNode(MAP, "0")).toBe(MAP);
    expect(removeOutlineNode(MAP, "0.9")).toBe(MAP);
  });
});

describe("edits that Markdown would regroup", () => {
  it("counts code and tables indented under an item as part of it", () => {
    const md = "# R\n- a\n  ```js\n  code()\n  ```\n  | x |\n- b\n";
    expect(findOutlineNode(parseOutline(md).root, "0.0")?.source?.end).toBe(5);
    expect(removeOutlineNode(md, "0.0")).toBe("# R\n- b\n");
    expect(addOutlineSibling(md, "0.0", "c").markdown).toBe("# R\n- a\n  ```js\n  code()\n  ```\n  | x |\n- c\n- b\n");
  });

  it("keeps a blank line where removing a node would join its neighbours", () => {
    expect(removeOutlineNode("# R\nFirst\n- item\nSecond\n", "0.1")).toBe("# R\nFirst\n\nSecond\n");
  });

  it("refuses an edit that would regroup other nodes", () => {
    // The list would run on across the blank line and take "existing" as a child
    const md = "# R\nIntro\n\n  - existing\n";
    expect(addOutlineChild(md, "0.0", "sub")).toEqual({ markdown: md, id: undefined });
    // A paragraph in a blockquote can't have children
    expect(addOutlineChild("# R\n> quote\n", "0.0", "c").id).toBeUndefined();
    // "- x" would make the paragraph a list item
    expect(renameOutlineNode("# R\none\n", "0.0", "- x")).toBe("# R\none\n");
    // Removing "sep" would put "b" under "a"
    const list = "# R\n- a\n\nsep\n\n  - b\n";
    expect(removeOutlineNode(list, "0.1")).toBe(list);
  });

  it("writes titles that read back as written", () => {
    const md = renameOutlineNode("---\ntitle: Old\nauthor: A\n---\n- a\n- b\n", "0", 'Cost $& "A"');
    expect(md).toBe('---\ntitle: "Cost $& \\"A\\""\nauthor: A\n---\n- a\n- b\n');
    expect(parseOutline(md).root.content).toBe('Cost $& "A"');
    expect(parseOutline("---\ntitle: 'it''s'\n---\n- a\n- b\n").title).toBe("it's");
  });
});

describe("removing down to one top-level node", () => {
  it("makes that node the root", () => {
    const md = "---\ntitle: T\n---\n- a\n  - a1\n- b\n";
    const out = removeOutlineNode(md, "0.1");
    expect(out).toBe("---\ntitle: T\n---\n- a\n  - a1\n");
    expect(parseOutline(out).root.content).toBe("a");
  });
});

describe("a file with a byte order mark", () => {
  it("reads and edits it like one without, and keeps the mark", () => {
    const bom = "\uFEFF";
    for (const md of ["# Plan\n\n- a\n- b\n", "- a\n- b\n", "---\ntitle: T\n---\n- a\n- b\n"]) {
      expect(parseOutline(bom + md)).toEqual(parseOutline(md));
      expect(renameOutlineNode(bom + md, "0", "New")).toBe(bom + renameOutlineNode(md, "0", "New"));
      expect(renameOutlineNode(bom + md, "0.0", "New")).toBe(bom + renameOutlineNode(md, "0.0", "New"));
      expect(removeOutlineNode(bom + md, "0.0")).toBe(bom + removeOutlineNode(md, "0.0"));
      const added = addOutlineChild(md, "0", "c");
      expect(addOutlineChild(bom + md, "0", "c")).toEqual({ ...added, markdown: bom + added.markdown });
    }
  });
});
