import { describe, expect, it } from "vitest";
import { renderAnimatedSvg, THEME_NAMES } from "../src/index.js";

const SAMPLE = `flowchart LR
  native["Native Agent<br/>PydanticAI · Tools"]:::cyan --> hub(["AgentPool<br/>MessageNode"]):::hub
  acp["ACP Agent<br/>Goose · Codex"]:::indigo --> hub
  hub --> s_acp["ACP Server<br/>Zed · VS Code"]:::cyan
  hub --> s_mcp["MCP Server<br/>Tools · Prompts"]:::amber
`;

describe("renderAnimatedSvg", () => {
  it("renders a self-contained animated SVG with zero JS", () => {
    const svg = renderAnimatedSvg(SAMPLE, {
      title: "AgentPool",
      footer: "define once in YAML",
    });

    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(svg).toContain('role="img"');
    expect(svg).toContain('aria-label="AgentPool"');
    expect(svg).toContain("prefers-reduced-motion: reduce");
    expect(svg).toContain("transform-box: fill-box");
    expect(svg).not.toContain("<script");
  });

  it("uses negative begin offsets on all animateMotion packets so none park at (0,0)", () => {
    const svg = renderAnimatedSvg(SAMPLE);
    const begins = [...svg.matchAll(/<animateMotion[^>]*begin="([^"]+)"/g)].map((m) => m[1]);
    expect(begins.length).toBe(4);
    for (const b of begins) {
      expect(b).toMatch(/^-[0-9.]+s$/);
    }
  });

  it("matches longest node IDs first when coloring edges (s_acp vs acp)", () => {
    const svg = renderAnimatedSvg(SAMPLE);
    const edgeMatch = svg.match(/<g class="pele-edge" data-id="L_hub_s_acp_0">([\s\S]*?)<\/g>/);
    expect(edgeMatch?.[1]).toContain('stroke="#38BDF8"');
  });

  it("supports static mode without animations or animateMotion", () => {
    const svg = renderAnimatedSvg(SAMPLE, { animate: false });
    expect(svg).not.toContain("<animateMotion");
    expect(svg).not.toContain("@keyframes");
  });

  it("supports auto theme with prefers-color-scheme media query and all curated themes", () => {
    const autoSvg = renderAnimatedSvg(SAMPLE, { theme: "auto" });
    expect(autoSvg).toContain("@media (prefers-color-scheme: light)");

    for (const theme of THEME_NAMES) {
      const svg = renderAnimatedSvg(SAMPLE, { theme, idPrefix: "custom" });
      expect(svg).toContain('id="custom-dots"');
    }
  });

  it("supports transparent mode and speed multiplier", () => {
    const svg = renderAnimatedSvg(SAMPLE, { transparent: true, speed: 2 });
    expect(svg).not.toContain('class="mmd-bg"');
    expect(svg).toContain("0.90s linear infinite");
  });

  it("differentiates thick (==>) and dotted (-.->) edges", () => {
    const mmd = `flowchart LR
      a["Fast"]:::cyan ==> b["Core"]:::indigo
      b -.-> c["Async"]:::emerald
    `;
    const svg = renderAnimatedSvg(mmd);
    expect(svg).toContain('r="4.6"');
    expect(svg).toContain('r="3.2"');
    expect(svg).toContain('stroke-dasharray="5 5"');
  });

  it("animates sequenceDiagram messages as a chronological relay", () => {
    const seq = `sequenceDiagram
      Client->>AgentPool: prompt
      AgentPool-->>Client: stream
    `;
    const svg = renderAnimatedSvg(seq, { title: "Sequence" });
    expect(svg).toContain("<svg");
    expect(svg).toContain("AgentPool");
    expect(svg).toContain('keyPoints="0;1;1"');
    expect(svg).toContain('keyPoints="0;0;1;1"');
    expect(svg).toContain('attributeName="opacity"');
  });

  it("animates stateDiagram-v2 transitions", () => {
    const state = `stateDiagram-v2
      [*] --> Idle
      Idle --> Running: start
      Running --> Idle: done
    `;
    const svg = renderAnimatedSvg(state, { title: "State Machine" });
    const motions = [...svg.matchAll(/<animateMotion/g)];
    expect(motions.length).toBe(3);
  });

  it("animates gitGraph branches and commits", () => {
    const git = `gitGraph
      commit id: "init"
      branch feat
      checkout feat
      commit id: "add-api"
      checkout main
      merge feat id: "v0.2"
    `;
    const svg = renderAnimatedSvg(git, { title: "Git Flow" });
    const motions = [...svg.matchAll(/<animateMotion/g)];
    expect(motions.length).toBeGreaterThanOrEqual(3);
    expect(svg).toContain("mmd-pulse");
  });

  it("animates architecture-beta service edges", () => {
    const arch = `architecture-beta
      group api(cloud)[API Layer]
      service gw(internet)[Gateway] in api
      service pool(server)[AgentPool] in api
      gw:R --> L:pool
    `;
    const svg = renderAnimatedSvg(arch, { title: "Arch" });
    expect(svg).toContain("<animateMotion");
    expect(svg).toContain("mmd-flow");
  });

  it("animates sankey-beta ribbons with centerline particles", () => {
    const sankey = `sankey-beta
      Prompt,Planner,60
      Prompt,Direct,40
    `;
    const svg = renderAnimatedSvg(sankey, { title: "Sankey" });
    // Particles in proportion to each ribbon's value: 60 carries more than 40
    const along = (id: string) => svg.split(`href="#mmd-sankey-${id}"`).length - 1;
    expect(along("0")).toBeGreaterThan(along("1"));
    expect(along("1")).toBeGreaterThanOrEqual(1);
    expect(svg).toContain('id="mmd-sankey-0"');
  });

  it("animates gantt with a sweeping playhead and colored task bars", () => {
    const gantt = `gantt
      dateFormat YYYY-MM-DD
      section Core
      Build :a1, 2026-01-01, 5d
      Ship  :a2, after a1, 3d
    `;
    const svg = renderAnimatedSvg(gantt, { title: "Roadmap" });
    expect(svg).toContain("mmd-playhead");
    expect(svg).toContain("<animateTransform");
  });

  it("pulses gantt tasks marked both crit and active while keeping their critical color", () => {
    const gantt = `gantt
      dateFormat YYYY-MM-DD
      section S
      Active     :active, a, 2026-01-01, 2d
      CritOnly   :crit, b, after a, 2d
      CritActive :crit, active, c, after b, 2d
    `;
    const svg = renderAnimatedSvg(gantt);
    expect(svg).toMatch(/<g class="pele-task pele-active mmd-working" data-id="a">/);
    expect(svg).toMatch(/<g class="pele-task pele-crit" data-id="b"><rect [^>]*fill="var\(--pele-critical/);
    expect(svg).toMatch(
      /<g class="pele-task pele-active pele-crit mmd-working" data-id="c"><rect [^>]*fill="var\(--pele-critical/,
    );
  });

  it("animates timeline axis and milestone dots", () => {
    const tl = `timeline
      2025 : Native Agents
      2026 : ACP & OpenCode
    `;
    const svg = renderAnimatedSvg(tl, { title: "Timeline" });
    expect(svg).toContain('id="mmd-axis"');
    expect(svg).toContain("<animateMotion");
    expect(svg).toContain("mmd-pulse");
  });

  it("animates agentflow-beta, C4Context, and swimlane-beta diagrams", () => {
    const af = renderAnimatedSvg(`agentflow-beta LR
      u["User"] --> p["Planner"] --> t["Tool"]
    `);
    expect(af).toContain("<animateMotion");

    const c4 = renderAnimatedSvg(`C4Context
      Person(u, "Dev")
      System(ap, "AgentPool")
      Rel(u, ap, "Prompts")
    `);
    expect(c4).toContain("<animateMotion");

    const swim = renderAnimatedSvg(`swimlane-beta LR
      subgraph Client
        a["Prompt"]
      end
      subgraph Server
        b["Stream"]
      end
      a --> b
    `);
    expect(swim).toContain("<animateMotion");
  });

  it("includes pele-<type> on the root SVG class for interactive() auto-detection", () => {
    expect(renderAnimatedSvg("sequenceDiagram\n  A->>B: hi")).toMatch(/^<svg[^>]*class="mmd-root pele-sequence"/);
    expect(renderAnimatedSvg("sankey-beta\nA,B,5")).toMatch(/^<svg[^>]*class="mmd-root pele-sankey"/);
  });

  it("prefixes numeric or hyphen-leading idPrefixes so CSS selectors stay valid", () => {
    for (const idPrefix of ["1a", "2024-arch", "-1a"]) {
      const svg = renderAnimatedSvg("flowchart LR\n  a --> b", { idPrefix });
      expect(svg).toContain(`class="_${idPrefix}-root pele-flowchart"`);
      expect(svg).toContain(`._${idPrefix}-root {`);
      expect(svg).not.toContain(`.${idPrefix}-root`);
    }
  });

  it("scopes all .pele-* CSS rules under .<prefix>-root to isolate inline SVGs", () => {
    const svg = renderAnimatedSvg("flowchart LR\n  a --> b", { idPrefix: "d2", animate: false });
    const style = /<style>([\s\S]*?)<\/style>/.exec(svg)?.[1] ?? "";
    expect(style).toContain(".d2-root .pele-label");
    expect(style).toContain(".d2-root .pele-branch .pele-label");
    expect(style).not.toMatch(/^\s*\.pele-/m);
  });

  it("ignores Object.prototype keys like constructor as accent classes", () => {
    const svg = renderAnimatedSvg("flowchart LR\n  a:::constructor --> b");
    expect(svg).not.toContain("function Object");
    expect(svg).not.toMatch(/(?:fill|stroke)="function/);
  });

  it("preserves classDef and style fill/stroke on framed flowchart cards", () => {
    const svg = renderAnimatedSvg(`flowchart LR
      a[Warn]:::w --> b["Deep<br/>Sub"]:::d
      classDef w fill:#ffe08a,color:#000
      classDef d fill:#1e293b,color:#fff
    `);
    const nodeA = /<g class="pele-node[^"]*" data-id="a"[\s\S]*?<\/g>/.exec(svg)?.[0] ?? "";
    expect(nodeA).toContain("fill:#ffe08a");
    const nodeB = /<g class="pele-node[^"]*" data-id="b"[\s\S]*?<\/g>/.exec(svg)?.[0] ?? "";
    expect(nodeB).toContain("fill:#1e293b");
    expect(svg).toContain(':not([style*="fill"])');
  });

  it("applies title/subtitle styling only to labels with explicit line breaks, not auto-wrapped text", () => {
    const svg = renderAnimatedSvg(`flowchart LR
      a["Validate the incoming customer order and reserve the stock in the warehouse"]
      b["Title<br/>Subtitle"]
    `);
    const nodeA = /<g class="pele-node[^"]*" data-id="a"[\s\S]*?<\/g>/.exec(svg)?.[0] ?? "";
    const nodeB = /<g class="pele-node[^"]*" data-id="b"[\s\S]*?<\/g>/.exec(svg)?.[0] ?? "";
    expect(nodeA).not.toContain("mmd-titled");
    expect(nodeB).toContain("mmd-titled");
    expect(svg).toContain(".mmd-root .mmd-titled .pele-label tspan:first-child");
  });

  it("sizes canvas and footer pill wide enough for CJK / wide-script titles and footers", () => {
    const title = "顧客注文の受付から在庫確認と発送までの全体的な処理の流れについて";
    const footer = "この図は設定ファイルから自動的に生成されています。詳しくは手順書を参照してください";
    const svg = renderAnimatedSvg("flowchart LR\n  a --> b", { title, footer });
    const width = Number(/\bwidth="(\d+)"/.exec(svg)?.[1] ?? 0);
    const pillWidth = Number(
      /class="mmd-card"/.test(svg) ? (/width="(\d+)" height="30" rx="15" class="mmd-card"/.exec(svg)?.[1] ?? 0) : 0,
    );
    // 32 CJK chars in title (~480+ px) and 41 CJK chars in footer (~490+ px)
    expect(width).toBeGreaterThanOrEqual(560);
    expect(pillWidth).toBeGreaterThanOrEqual(500);
  });

  it("keeps the text color pele picks for a colored sequence rect or box", () => {
    const svg = renderAnimatedSvg(
      "sequenceDiagram\n  rect rgb(191, 223, 255)\n  A->>B: inside\n  end\n  A->>B: outside",
    );
    expect(svg).toMatch(/<text fill="var\(--pele-fg-on-light,#1f1f1f\)"[^>]*>inside</);
    expect(svg).toMatch(/<text (?!fill)[^>]*>outside</);
    // CSS wins over the attribute, so no rule may set the fill of such a text
    const fills = [...svg.matchAll(/^ *(.*\.pele-edge-label text.*) \{.*[ ;]fill:/gm)].map((m) => m[1]);
    expect(fills).toEqual([".mmd-root .pele-edge-label text:not([fill])"]);
  });

  it("keeps the bars of forks and joins as pele draws them", () => {
    const state = renderAnimatedSvg(
      "stateDiagram-v2\n  state fork <<fork>>\n  state join <<join>>\n  [*] --> fork\n  fork --> A\n  A --> join",
    );
    const flowchart = renderAnimatedSvg("flowchart LR\n  A@{shape: fork} --> B");
    const bars = [state, flowchart].flatMap((svg) => [
      ...svg.matchAll(/<g class="pele-node pele-(?:state|shape)-(?:fork|join)"[^>]*>(.*?)<\/g>/g),
    ]);
    expect(bars).toHaveLength(3);
    for (const [, body] of bars) expect(body).toMatch(/^<rect [^>]*rx="2" fill="var\(--_l\)"[^>]*\/>$/);
    expect(state).toMatch(/<g class="pele-node pele-state"[^>]*><rect [^>]*class="mmd-card"/);
  });

  it("draws open arrowheads and crosses in the color of their line", () => {
    const svg = renderAnimatedSvg("sequenceDiagram\n  A->>B: one\n  B-)A: open\n  A-xB: cross\n  B->>A: two");
    const colors = [...svg.matchAll(/<g class="pele-edge pele-message"[^>]*>(.*?)<\/g>/g)].map(([, edge = ""]) => {
      const line = /<path id="[^"]*"[^>]* stroke="([^"]+)"/.exec(edge)?.[1];
      const [head = ""] = /<path class="pele-marker"[^>]*>/.exec(edge) ?? [];
      const stroke = / stroke="([^"]+)"/.exec(head)?.[1];
      return [line, stroke === "none" ? / fill="([^"]+)"/.exec(head)?.[1] : stroke];
    });
    expect(colors).toHaveLength(4);
    expect(new Set(colors.map(([line]) => line)).size).toBe(4);
    for (const [line, head] of colors) expect(head).toBe(line);
  });
});
