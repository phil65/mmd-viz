import { describe, expect, it } from "vitest";
import { renderAnimatedSvg } from "../src/index.js";

const fx = (svg: string, kind: string) => (svg.match(new RegExp(`class="[^"]*\\bmmd-fx-${kind}\\b`, "g")) ?? []).length;
const motions = (svg: string) => (svg.match(/<animateMotion/g) ?? []).length;

describe("animations that fit the diagram type", () => {
  it("builds charts up once: pie slices bloom, bars grow, the line draws", () => {
    const pie = renderAnimatedSvg('pie title T\n  "a" : 2\n  "b" : 1');
    expect(fx(pie, "bloom")).toBe(2);
    expect(motions(pie)).toBe(0);

    const xy = renderAnimatedSvg(
      "xychart-beta\n  x-axis [a, b, c]\n  y-axis 0 --> 10\n  bar [2, 5, 8]\n  line [1, 4, 9]",
    );
    expect(fx(xy, "grow-y")).toBe(3);
    expect(fx(xy, "draw")).toBe(1);
    expect(xy).toContain('pathLength="1"');
  });

  it("draws relations of structure diagrams instead of streaming packets", () => {
    const cls = renderAnimatedSvg("classDiagram\n  Animal <|-- Dog\n  Animal <|-- Cat");
    expect(motions(cls)).toBe(0);
    expect(fx(cls, "rise")).toBe(3);
    expect(fx(cls, "draw")).toBe(2);
    // Compartments keep pele's look: no flowchart card or accent bar
    expect(cls).not.toContain('class="mmd-card"');

    const er = renderAnimatedSvg("erDiagram\n  A ||--o{ B : has");
    expect(motions(er)).toBe(0);
    expect(fx(er, "draw")).toBe(1);
  });

  it("uses fade instead of draw for dashed relations so dashes are preserved", () => {
    const cls = renderAnimatedSvg("classDiagram\n  Shape <|.. Circle\n  Shape <|-- Square");
    // Dashed relation fades instead of draw (which overrides stroke-dasharray: 1)
    expect(cls).toMatch(
      /stroke-dasharray="6 4"[^>]*class="mmd-fx-fade"|class="mmd-fx-fade"[^>]*stroke-dasharray="6 4"/,
    );
    expect(cls).not.toMatch(/stroke-dasharray="6 4"[^>]*pathLength="1"/);
    expect(fx(cls, "draw")).toBe(1);

    const er = renderAnimatedSvg("erDiagram\n  A ||..o{ B : uses\n  A ||--o{ C : owns");
    expect(er).toMatch(/stroke-dasharray="4 3"[^>]*class="mmd-fx-fade"|class="mmd-fx-fade"[^>]*stroke-dasharray="4 3"/);
    expect(fx(er, "draw")).toBe(1);

    const req = renderAnimatedSvg(
      "requirementDiagram\n  requirement r1 {\n    id: 1\n    text: a\n  }\n  element e1 {\n    type: sim\n  }\n  e1 - satisfies -> r1",
    );
    expect(req).toMatch(
      /stroke-dasharray="5 4"[^>]*class="mmd-fx-fade"|class="mmd-fx-fade"[^>]*stroke-dasharray="5 4"/,
    );
    expect(fx(req, "draw")).toBe(0);
  });

  it("relays state transitions one at a time", () => {
    const svg = renderAnimatedSvg("stateDiagram-v2\n  [*] --> A\n  A --> B\n  B --> [*]");
    expect(motions(svg)).toBe(3);
    // A relay packet waits for its turn: motion keyed to its slot in the cycle
    expect(svg).toContain('keyPoints="0;0;1;1"');
    expect(svg).not.toContain('class="mmd-flow"');
  });

  it("replays git history in order, commits flashing as it reaches them", () => {
    const svg = renderAnimatedSvg(`gitGraph
  commit id: "init"
  branch feat
  commit id: "themes"
  commit id: "sankey"
  checkout main
  commit id: "fix"
  merge feat id: "v0.6.0"
  commit id: "docs"`);
    expect(svg).toContain('keyPoints="0;1;1"');
    expect(svg).toContain("mmd-flash");

    // Extract commit coordinates and flash peak times (delay + 6% of duration)
    const commits = [
      ...svg.matchAll(
        /<g class="pele-commit[^"]*" data-id="([^"]+)">\s*<circle cx="([^"]+)" cy="([^"]+)"[^>]*\/>\s*<circle[^>]*class="mmd-flash" style="animation-duration:([\d.]+)s;animation-delay:([-\d.]+)s"/g,
      ),
    ].map((m) => ({
      id: m[1]!,
      x: Number(m[2]),
      y: Number(m[3]),
      flash: Number(m[5]) + 0.06 * Number(m[4]),
    }));
    const nearestCommit = (x: number, y: number) =>
      commits.reduce((a, b) => (Math.hypot(b.x - x, b.y - y) < Math.hypot(a.x - x, a.y - y) ? b : a));

    // Extract edge path endpoints by id
    const edgeTargets = new Map<string, string>();
    for (const m of svg.matchAll(/<path id="(mmd-edge-\d+)" class="pele-edge[^"]*" d="([^"]+)"/g)) {
      const coords = [...m[2]!.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].at(-1);
      if (coords) edgeTargets.set(m[1]!, nearestCommit(Number(coords[1]), Number(coords[2])).id);
    }

    // Extract packet time slots from keyTimes
    const packets = [
      ...svg.matchAll(
        /<animateMotion[^>]*dur="([\d.]+)s" begin="([-\d.]+)s"[^>]*keyTimes="([^"]+)"[^>]*><mpath href="#(mmd-edge-\d+)"/g,
      ),
    ].map((m) => {
      const dur = Number(m[1]);
      const begin = Number(m[2]);
      const times = m[3]!.split(";").map(Number);
      // t1 is the second-to-last keyTime (arrival fraction)
      const t1 = times.at(-2)!;
      return { target: edgeTargets.get(m[4]!)!, arrival: begin + t1 * dur };
    });

    // Packets must arrive in chronological commit order (themes -> sankey -> fix -> v0.6.0 -> v0.6.0 -> docs)
    const arrivalOrder = [...packets].sort((a, b) => a.arrival - b.arrival).map((p) => p.target);
    expect(arrivalOrder).toEqual(["themes", "sankey", "fix", "v0.6.0", "v0.6.0", "docs"]);

    // Each non-initial commit flashes when its last incoming edge arrives
    for (const commit of commits.slice(1)) {
      const lastArrival = Math.max(...packets.filter((p) => p.target === commit.id).map((p) => p.arrival));
      expect(Math.abs(commit.flash - lastArrival)).toBeLessThan(0.05);
    }
  });

  it("animates edges with linkStyle in framed and embedded modes while keeping their style", async () => {
    const src = "flowchart LR\n  a --> b --> c\n  linkStyle 0 stroke:#f00,stroke-width:4px";
    const framed = renderAnimatedSvg(src);
    expect(motions(framed)).toBe(2);
    expect((framed.match(/class="mmd-flow"/g) ?? []).length).toBe(2);
    expect(framed).toContain('data-id="L_a_b_0" style="stroke:#f00;stroke-width:4px;"');
    // Packet for styled edge uses the linkStyle stroke color
    expect(framed).toContain('fill="#f00"><animateMotion');

    const { animateSvg } = await import("../src/embed.js");
    const { render } = await import("pele/core");
    await import("../src/diagrams.js");
    const raw = render(src);
    const embedded = animateSvg(raw.svg, raw.type);
    expect(motions(embedded)).toBe(2);
    expect((embedded.match(/class="mmd-flow"/g) ?? []).length).toBe(2);
    expect(embedded).toContain('data-id="L_a_b_0" style="stroke:#f00;stroke-width:4px;"');
  });

  it("gives journeys, railroads and Ishikawa diagrams their own motion", () => {
    const journey = renderAnimatedSvg("journey\n  section S\n    a: 5: Me\n    b: 2: Me");
    expect(motions(journey)).toBe(1);
    expect(fx(journey, "pop")).toBe(2);

    const railroad = renderAnimatedSvg('railroad-ebnf-beta\n  a = "x" , { "y" } ;');
    expect(motions(railroad)).toBe(1);
    expect(railroad).toContain('class="mmd-flow"');

    const ishikawa = renderAnimatedSvg("ishikawa-beta\n  Effect\n    A\n      a1\n    B\n      b1");
    expect(motions(ishikawa)).toBe(2);
    expect(ishikawa).toContain("mmd-beat");
  });

  it("colors every gantt task and keeps labels readable", () => {
    const svg = renderAnimatedSvg(
      "gantt\n  dateFormat YYYY-MM-DD\n  section S\n  A :done, a, 2026-01-01, 2d\n  B :active, b, after a, 2d\n  C :crit, c, after b, 1d",
    );
    expect(svg).toContain('fill-opacity="0.18"');
    expect(svg).toContain("mmd-working");
    expect(svg).toContain("var(--pele-critical");
    expect(svg).toContain(".pele-task .pele-label[fill]");
  });

  it("animates nothing with animate: false, and every build-up honors reduced motion", () => {
    const sources = [
      'pie\n  "a" : 1',
      "kanban\n  t[Todo]\n    a[A]",
      'packet-beta\n  0-7: "x"',
      "treeView-beta\n  a\n    b",
      "venn-beta\n  set A\n  set B",
    ];
    for (const source of sources) {
      expect(renderAnimatedSvg(source, { animate: false })).not.toMatch(/mmd-fx-|<animate/);
      const svg = renderAnimatedSvg(source);
      expect(svg).toMatch(/mmd-fx-/);
      expect(svg).toContain("prefers-reduced-motion: reduce");
    }
  });
});

describe("framed nodes", () => {
  it("gives compact state nodes a card without the accent bar", () => {
    const state = renderAnimatedSvg("stateDiagram-v2\n  [*] --> Idle\n  Idle --> Busy", { animate: false });
    expect(state).toContain('class="mmd-card"');
    expect(state).not.toMatch(/width="5" height="[^"]+" rx="2.5"/);
    const flow = renderAnimatedSvg("flowchart LR\n  a[Alpha] --> b[Beta]", { animate: false });
    expect(flow).toMatch(/width="5" height="[^"]+" rx="2.5"/);
  });
});

describe("reduced motion", () => {
  it("hides what SMIL moves, since SMIL ignores the media query", () => {
    const flow = renderAnimatedSvg("flowchart LR\n  a --> b");
    expect(flow).toMatch(/prefers-reduced-motion: reduce\)[^@]*\.mmd-packets, \.mmd-smil \{ display: none; \}/);
    expect(flow).toContain('<g class="mmd-packets">');
    const journey = renderAnimatedSvg("journey\n  section S\n    a: 5: Me\n    b: 2: Me");
    expect(journey).toMatch(/<circle class="mmd-smil"[^>]*><animateMotion/);
  });
});
