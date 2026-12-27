// Bundled into the browser test page: renders diagrams and exposes the controllers
import { render } from "pele/core";
import "../../src/diagrams.js";
import { animateSvg } from "../../src/embed.js";
import { fold } from "../../src/fold.js";
import { renderAnimatedSvg } from "../../src/index.js";
import { interactive } from "../../src/interactive.js";

const SOURCES: Record<string, string> = {
  flowchart: "flowchart LR\n  a[A] --> hub[Hub]\n  b[B] --> hub\n  hub --> c[C]\n  d[D] --> e[E]",
  state: "stateDiagram-v2\n  [*] --> Idle\n  Idle --> Busy: go\n  Busy --> Done: finish",
  sequence: "sequenceDiagram\n  A->>B: one\n  B->>C: two\n  C-->>A: three",
  gitGraph:
    'gitGraph\n  commit id: "a"\n  branch feat\n  checkout feat\n  commit id: "b"\n  checkout main\n  merge feat',
  sankey: "sankey-beta\n  A,B,10\n  B,C,6\n  B,D,4\n  X,D,3",
  subgraphs: "flowchart LR\n  u --> api\n  subgraph backend [Backend]\n    api --> db\n  end",
  // Points close together (labels overlap), a name twice, one point styled to keep its label
  quadrantChart:
    "quadrantChart\n  Alpha:::frontier: [0.30, 0.60]\n  Beta: [0.31, 0.61]\n  Gamma: [0.32, 0.59]\n  Dup: [0.1, 0.1]\n  Dup: [0.9, 0.9]\n  classDef frontier color: #109f5c, radius: 9",
  xychart: 'xychart-beta\n  x-axis [a, b, c]\n  bar "Plan" [10, 50, 80]\n  line "Real" [20, 40, 90]',
  // Transitions into and out of a composite state, and a note
  composite:
    "stateDiagram-v2\n  [*] --> Still\n  Still --> Moving\n  state Moving {\n    Slow --> Fast\n  }\n  Moving --> Crash\n  note right of Still: waiting",
};
const OPTIONS: Record<string, Parameters<typeof interactive>[1]> = {
  quadrantChart: { labels: "focus", keepLabels: ".frontier" },
};

const api: Record<string, unknown> = {};
const xmlErrors: Record<string, string | null> = {};
for (const [name, source] of Object.entries(SOURCES)) {
  for (const mode of ["framed", "embed"] as const) {
    const box = document.createElement("div");
    box.id = `${name}-${mode}`;
    let svgText: string;
    if (mode === "framed") svgText = renderAnimatedSvg(source, { animate: false, idPrefix: `${name}f` });
    else {
      const drawn = render(source, { responsive: false, idPrefix: `${name}e-` });
      svgText = animateSvg(drawn.svg, drawn.type, { idPrefix: `${name}e` });
    }
    const parsed = new DOMParser().parseFromString(svgText, "image/svg+xml");
    xmlErrors[box.id] = parsed.querySelector("parsererror")?.textContent ?? null;
    box.innerHTML = svgText;
    document.body.append(box);
    const type = name === "subgraphs" ? "flowchart" : name === "composite" ? "state" : name;
    api[box.id] = interactive(box.querySelector("svg")!, { type, ...OPTIONS[name] });
  }
}
// Set up while hidden (a host showing the drawing a moment later): measured once visible
{
  const box = document.createElement("div");
  box.id = "hidden-flow";
  box.hidden = true;
  box.innerHTML = renderAnimatedSvg(SOURCES.flowchart!, { animate: false, idPrefix: "hid" });
  document.body.append(box);
  api["hidden-flow"] = interactive(box.querySelector("svg")!, { type: "flowchart" });
  box.hidden = false;
}
(window as unknown as { api: unknown; foldFlow: unknown; xmlErrors: unknown }).api = api;
(window as unknown as { xmlErrors: unknown }).xmlErrors = xmlErrors;
// Folding a subgraph: the redrawn chart has one node for it
(window as unknown as { foldFlow: () => string[] }).foldFlow = () => {
  const folded = fold(SOURCES.subgraphs!, "flowchart", new Set(["backend"]))!;
  const svg = render(folded.model!).svg;
  return [...svg.matchAll(/<g class="pele-node[^"]*" data-id="([^"]*)"/g)].map((m) => m[1]!);
};
