/**
 * Interaction for a diagram pele drew, in a page (browser only, opt-in: the
 * SVGs mmd-viz writes stay zero-JS). It works on any pele SVG, framed by
 * renderAnimatedSvg, animated by animateSvg or plain:
 *
 * - hover a node: it, its edges and its neighbors stay, the rest fades
 * - sankey: hover a node or ribbon to see the flows through it
 * - gitGraph: hover a branch, commit or line to see that branch
 * - quadrant charts: hover near a point to see it and its label (optionally
 *   only the focused point's label shows, for charts with many points)
 * - xychart: hover a series (bars, line or legend entry) to see that series
 * - sequence, state, agentflow and event-model diagrams: step through their
 *   messages, transitions or handoffs in order
 *
 * Nothing is drawn again: it only sets classes on pele's elements, and a
 * small stylesheet in the SVG fades what's out of focus.
 */

export interface InteractiveOptions {
  /** Pele's diagram type; read from the SVG's `pele-<type>` class when left out. */
  type?: string;
  /** Highlight on hover (default `true`). */
  hover?: boolean;
  /** Called when the step or the highlight changes. */
  onChange?: (state: InteractiveState) => void;
  /**
   * Quadrant chart point labels: `"all"` (default, as drawn) or `"focus"`: hidden but
   * the focused point's, for charts where many labels overlap.
   */
  labels?: "all" | "focus";
  /**
   * With `labels: "focus"`, points matching this CSS selector keep their labels, e.g.
   * `".frontier"` for points styled `Name:::frontier: [x, y]`.
   */
  keepLabels?: string;
  /** How far from a quadrant chart point the pointer still finds it, in SVG units (default 12). */
  reach?: number;
}

export interface InteractiveState {
  /** Steps of a sequence, state, agentflow or event-model diagram (`0`: none). */
  steps: number;
  /** The current step, or `-1` when not stepping (everything shown). */
  step: number;
  /**
   * What's highlighted: a node's or ribbon's id, a quadrant chart point's label, an
   * xychart series' title, or `null`.
   */
  focus: string | null;
}

export interface Interactive extends InteractiveState {
  /** Go to a step (clamped); `-1` leaves stepping. */
  setStep(step: number): void;
  /** The next step (starts stepping at the first). */
  next(): void;
  /** The step before (leaves stepping before the first). */
  prev(): void;
  /** Leave stepping and drop the highlight. */
  reset(): void;
  /**
   * Highlight a node (or sankey node or ribbon, git branch, quadrant chart point, xychart
   * series) by id; `null` drops it.
   */
  focusOn(id: string | null): void;
  /**
   * Measure the drawing again, e.g. after the host changed its layout (it's
   * measured when first needed, and again while it had no geometry).
   */
  refresh(): void;
  /** Remove the listeners, classes and stylesheet. */
  destroy(): void;
}

/** Types whose edges are steps in order. */
const STEPPED = new Set(["sequence", "state", "agentflow", "eventmodeling"]);
/** Stepped types whose steps lead somewhere: the node reached is shown too. */
const REACHES = new Set(["state", "agentflow", "eventmodeling"]);

const ON = "mmdi-on";
const FOCUS = "mmdi-focus";
const STEPPING = "mmdi-stepping";
const PAST = "mmdi-past";
const NOW = "mmdi-now";
/** A state diagram: stepping also shows which state it's in. */
const STATES = "mmdi-states";
/** Quadrant chart point labels show only for the focused point (and kept ones). */
const LABELS = "mmdi-labels";
const KEEP = "mmdi-keep";
/** An xychart: legend entries fade with their series. */
const SERIES = "mmdi-series";
/** A quadrant chart point's label (not the quadrants' own labels). */
const POINT_LABEL = ".pele-point-labels > .pele-label";

const STYLE = `
  .${FOCUS} .pele-node:not(.${ON}), .${FOCUS} .pele-edge:not(.${ON}), .${FOCUS} .pele-edge-label:not(.${ON}),
  .${FOCUS} .pele-sankey-link:not(.${ON}), .${FOCUS} .pele-sankey-node:not(.${ON}), .${FOCUS} g.pele-label:not(.${ON}),
  .${FOCUS} .pele-commit:not(.${ON}), .${FOCUS} .pele-branch:not(.${ON}),
  .${FOCUS} [class$="-packets"], .${FOCUS} [class$="-flow"]:not(.${ON}):not(.${ON} *),
  .${FOCUS} .pele-point:not(.${ON}), .${FOCUS} ${POINT_LABEL}:not(.${ON}),
  .${FOCUS} .pele-plot .pele-series:not(.${ON}), .${FOCUS}.${SERIES} .pele-legend-item:not(.${ON}),
  .${FOCUS} .pele-data-labels { opacity: 0.18; transition: opacity 0.15s; }
  .${FOCUS} .pele-point.${ON} { stroke: var(--_fg); stroke-width: 1.5px; }
  .${LABELS} ${POINT_LABEL} { transition: opacity 0.15s; }
  .${LABELS} ${POINT_LABEL}:not(.${ON}):not(.${KEEP}) { opacity: 0; pointer-events: none; }
  .${STEPPING} .pele-edge:not(.pele-note-edge):not(.${PAST}):not(.${NOW}),
  .${STEPPING} .pele-edge-label:not(.${PAST}):not(.${NOW}) { opacity: 0.12; }
  .${STEPPING} .${PAST} { opacity: 0.55; }
  .${STEPPING}.${STATES} .pele-node:not(.${NOW}) { opacity: 0.4; }
  .${STEPPING} .${NOW} { opacity: 1; }
  .${STEPPING} .${NOW} path { stroke-width: 2.6; }
  .${STEPPING} .pele-node.${NOW} > :first-child, .${STEPPING} .pele-cluster.${NOW} > rect { stroke-width: 2.4; }
  .${STEPPING} [class$="-packets"] { display: none; }
  .pele-node, .pele-sankey-link, .pele-sankey-node, .pele-commit, .pele-branch { cursor: default; }
  @media (prefers-reduced-motion: reduce) { .${FOCUS} *, .${LABELS} * { transition: none !important; } }
`;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** Distance from a point to a box (0 inside). */
export function distanceToBox(point: Point, box: Box): number {
  const dx = Math.max(box.x - point.x, 0, point.x - (box.x + box.width));
  const dy = Math.max(box.y - point.y, 0, point.y - (box.y + box.height));
  return Math.hypot(dx, dy);
}

const ARROWHEAD = 8;

/** Distance from a point to the border of a box, from in- or outside. */
export function distanceToFrame(point: Point, box: Box): number {
  const inside = Math.min(point.x - box.x, box.x + box.width - point.x, point.y - box.y, box.y + box.height - point.y);
  return inside > 0 ? inside : distanceToBox(point, box);
}

/**
 * The id of the box nearest a point, within `reach`. An edge to a `frame` (a subgraph, a
 * composite state) ends on its border, one to a node inside it does not.
 */
export function nearestBox(
  point: Point,
  boxes: ReadonlyMap<string, Box | readonly Box[]>,
  reach = 24,
  frames: ReadonlyMap<string, Box> = new Map(),
): string | null {
  let best: string | null = null;
  let bestDistance = reach;
  for (const [id, entry] of boxes) {
    const list = Array.isArray(entry) ? entry : [entry as Box];
    for (const box of list) {
      const distance = distanceToBox(point, box);
      if (distance < bestDistance || (distance === bestDistance && best === null)) {
        best = id;
        bestDistance = distance;
      }
    }
  }
  // An arrow ends its head's length before what it points at
  if (bestDistance <= ARROWHEAD) return best;
  for (const [id, frame] of frames) {
    const distance = distanceToFrame(point, frame);
    if (distance < bestDistance) {
      best = id;
      bestDistance = distance;
    }
  }
  return best;
}

export interface Circle extends Point {
  id: string;
  r: number;
}

/**
 * The id of the circle whose center is nearest a point, among those within `reach` of
 * their rim: where points overlap, the one pointed at most closely.
 */
export function nearestCircle(point: Point, circles: readonly Circle[], reach = 12): string | null {
  let best: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const circle of circles) {
    const distance = Math.hypot(point.x - circle.x, point.y - circle.y);
    if (distance <= circle.r + reach && distance < bestDistance) {
      best = circle.id;
      bestDistance = distance;
    }
  }
  return best;
}

export interface Placed extends Point {
  /** A point's id or a label's text. */
  id: string;
}

/**
 * Which point each label belongs to (its index, `-1` for none). Pele draws a quadrant
 * chart's labels apart from its points, with no id: a label goes to the point named
 * like its text (whitespace aside, as wrapping splits it), the nearest one where names
 * repeat; a label no name matches goes to the nearest point left.
 */
export function pairLabels(points: readonly Placed[], labels: readonly Placed[]): number[] {
  const bare = (text: string) => text.replace(/\s+/g, "");
  const names = points.map((point) => bare(point.id));
  const taken = new Set<number>();
  const nearest = (label: Placed, fits: (index: number) => boolean) => {
    let best = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    points.forEach((point, index) => {
      if (taken.has(index) || !fits(index)) return;
      const distance = Math.hypot(point.x - label.x, point.y - label.y);
      if (distance < bestDistance) {
        best = index;
        bestDistance = distance;
      }
    });
    if (best >= 0) taken.add(best);
    return best;
  };
  const result = labels.map((label) => nearest(label, (index) => names[index] === bare(label.id)));
  return result.map((index, at) => (index >= 0 ? index : nearest(labels[at]!, () => true)));
}

/** Sankey link ids are `source->target`. */
export function sankeyEnds(linkId: string): [string, string] | null {
  const at = linkId.indexOf("->");
  return at > 0 ? [linkId.slice(0, at), linkId.slice(at + 2)] : null;
}

/** Everything a flow passes through: the links up- and downstream of a node. */
export function flowThrough(node: string, links: readonly string[]): Set<string> {
  const ends = links.map((id) => [id, sankeyEnds(id)] as const);
  const result = new Set<string>([node]);
  const walk = (from: string, forward: boolean) => {
    for (const [id, pair] of ends) {
      if (!pair) continue;
      const [source, target] = pair;
      if ((forward ? source : target) !== from || result.has(id)) continue;
      result.add(id);
      const next = forward ? target : source;
      result.add(next);
      walk(next, forward);
    }
  };
  walk(node, true);
  walk(node, false);
  return result;
}

/** The `--pele-series-N` a git element is painted with (`data-series` where it was recolored). */
function seriesOf(el: Element): string | null {
  for (const node of [el, ...el.querySelectorAll("*")]) {
    const series = node.getAttribute("data-series");
    if (series) return series;
    for (const name of ["fill", "stroke", "style"]) {
      const match = /--pele-series-\d+/.exec(node.getAttribute(name) ?? "");
      if (match) return match[0];
    }
  }
  return null;
}

/** A box in the SVG's own coordinates (through any group transforms). */
function boxIn(svg: SVGSVGElement, el: SVGGraphicsElement): Box | null {
  const toSvg = svg.getScreenCTM()?.inverse();
  const own = el.getScreenCTM();
  if (!toSvg || !own) return null;
  const matrix = toSvg.multiply(own);
  const b = el.getBBox();
  const corners = [new DOMPoint(b.x, b.y), new DOMPoint(b.x + b.width, b.y + b.height)].map((p) =>
    p.matrixTransform(matrix),
  );
  const [a, c] = corners as [DOMPoint, DOMPoint];
  return { x: Math.min(a.x, c.x), y: Math.min(a.y, c.y), width: Math.abs(c.x - a.x), height: Math.abs(c.y - a.y) };
}

function endsOf(svg: SVGSVGElement, path: SVGPathElement): [Point, Point] | null {
  const toSvg = svg.getScreenCTM()?.inverse();
  const own = path.getScreenCTM();
  if (!toSvg || !own) return null;
  const matrix = toSvg.multiply(own);
  const length = path.getTotalLength();
  const start = path.getPointAtLength(0);
  const end = path.getPointAtLength(length);
  return [new DOMPoint(start.x, start.y).matrixTransform(matrix), new DOMPoint(end.x, end.y).matrixTransform(matrix)];
}

function middleOf(svg: SVGSVGElement, path: SVGPathElement): Point | null {
  const toSvg = svg.getScreenCTM()?.inverse();
  const own = path.getScreenCTM();
  if (!toSvg || !own) return null;
  const point = path.getPointAtLength(path.getTotalLength() / 2);
  return new DOMPoint(point.x, point.y).matrixTransform(toSvg.multiply(own));
}

/** Makes a drawn diagram interactive. */
export function interactive(svg: SVGSVGElement, options: InteractiveOptions = {}): Interactive {
  const type = options.type ?? [...svg.classList].find((name) => name.startsWith("pele-"))?.slice("pele-".length) ?? "";
  if (REACHES.has(type)) svg.classList.add(STATES);
  if (type === "xychart") svg.classList.add(SERIES);
  const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
  style.textContent = STYLE;
  svg.prepend(style);

  // Nodes and the edges between them, from where each edge starts and ends
  const nodes = new Map<string, SVGGraphicsElement[]>();
  for (const el of svg.querySelectorAll<SVGGraphicsElement>("g.pele-node[data-id]")) {
    const id = el.dataset.id ?? "";
    const list = nodes.get(id);
    if (list) list.push(el);
    else nodes.set(id, [el]);
  }
  // Subgraphs and composite states, which edges can lead to as well
  const clusters = new Map<string, SVGGElement>();
  for (const el of svg.querySelectorAll<SVGGElement>("g.pele-cluster[data-id]")) {
    clusters.set(el.dataset.id ?? "", el);
  }
  const edges = [...svg.querySelectorAll<SVGGElement>("g.pele-edge")];
  /** The edges that are steps: not the line from a state to its note. */
  const steps = STEPPED.has(type) ? edges.filter((edge) => !edge.classList.contains("pele-note-edge")) : [];

  // Quadrant chart points, and which label is whose (from where pele put them)
  const points =
    type === "quadrantChart" ? [...svg.querySelectorAll<SVGCircleElement>("circle.pele-point[data-id]")] : [];
  const pointLabels = points.length > 0 ? [...svg.querySelectorAll<SVGTextElement>(POINT_LABEL)] : [];
  const labelOwners = new Map<Element, SVGCircleElement>();
  const at = (el: Element) => {
    const anchor = el.hasAttribute("x") ? el : (el.querySelector("[x]") ?? el);
    return { x: Number(anchor.getAttribute("x")) || 0, y: Number(anchor.getAttribute("y")) || 0 };
  };
  const pairs = pairLabels(
    points.map((point) => ({ id: point.dataset.id ?? "", x: point.cx.baseVal.value, y: point.cy.baseVal.value })),
    pointLabels.map((label) => ({ id: label.textContent ?? "", ...at(label) })),
  );
  pairs.forEach((index, label) => {
    const point = points[index];
    if (point) labelOwners.set(pointLabels[label]!, point);
  });
  const labelsOf = (id: string) =>
    [...labelOwners].filter(([, point]) => point.dataset.id === id).map(([label]) => label);
  if (points.length > 0 && options.labels === "focus") {
    svg.classList.add(LABELS);
    if (options.keepLabels) {
      for (const [label, point] of labelOwners) if (point.matches(options.keepLabels)) label.classList.add(KEEP);
    }
  }
  const edgePaths = edges.map((edge) => edge.querySelector<SVGPathElement>("path:not(.pele-marker)"));

  /**
   * Which nodes each edge connects and which label is whose, measured when
   * first needed (a hover, a focus, a step): a drawing still hidden or not
   * yet laid out has no geometry. Measured again while it had none.
   */
  let measured: {
    edgeEnds: (readonly [string | null, string | null])[];
    labels: Map<number, SVGGElement>;
    circles: Circle[];
    /** The nodes in each cluster. */
    members: Map<string, SVGGraphicsElement[]>;
  } | null = null;
  const measure = () => {
    const boxes = new Map<string, Box[]>();
    const addBox = (id: string, el: SVGGraphicsElement) => {
      const box = boxIn(svg, el);
      if (!box || (box.width === 0 && box.height === 0)) return;
      const list = boxes.get(id);
      if (list) list.push(box);
      else boxes.set(id, [box]);
    };
    for (const [id, els] of nodes) {
      for (const el of els) addBox(id, el);
    }
    if (type === "sequence") {
      // Messages attach along a participant's lifeline or activation bar between its top and bottom boxes
      for (const el of svg.querySelectorAll<SVGGraphicsElement>(".pele-lifeline[data-id], .pele-activation[data-id]")) {
        const id = el.dataset.id ?? "";
        if (nodes.has(id)) addBox(id, el);
      }
    }
    const frames = new Map<string, Box>();
    const members = new Map<string, SVGGraphicsElement[]>();
    for (const [id, el] of clusters) {
      const frame = el.querySelector<SVGRectElement>(":scope > rect");
      const box = frame && boxIn(svg, frame);
      if (!box || box.width === 0) continue;
      frames.set(id, box);
      const inside = [...boxes].filter(([, list]) =>
        list.some(({ x, y, width, height }) => distanceToBox({ x: x + width / 2, y: y + height / 2 }, box) === 0),
      );
      members.set(
        id,
        inside.flatMap(([node]) => nodes.get(node) ?? []),
      );
    }
    const endAt = (point: Point) => nearestBox(point, boxes, undefined, frames);
    const edgeEnds = edgePaths.map((path) => {
      const ends = path ? endsOf(svg, path) : null;
      return ends ? ([endAt(ends[0]), endAt(ends[1])] as const) : ([null, null] as const);
    });
    // Each label belongs to the edge whose middle is nearest (not every edge has one)
    const labels = new Map<number, SVGGElement>();
    const middles = edgePaths.map((path) => (path ? middleOf(svg, path) : null));
    for (const label of svg.querySelectorAll<SVGGElement>("g.pele-edge-label")) {
      const box = boxIn(svg, label);
      if (!box) continue;
      let best = -1;
      let bestDistance = Number.POSITIVE_INFINITY;
      middles.forEach((middle, index) => {
        if (!middle || labels.has(index)) return;
        const distance = distanceToBox(middle, box);
        if (distance < bestDistance) {
          best = index;
          bestDistance = distance;
        }
      });
      if (best >= 0) labels.set(best, label);
    }
    const circles: Circle[] = [];
    for (const point of points) {
      const box = boxIn(svg, point);
      if (!box || box.width === 0) continue;
      const r = box.width / 2;
      circles.push({ id: point.dataset.id ?? "", x: box.x + r, y: box.y + box.height / 2, r });
    }
    // Nothing measurable yet (hidden): try again next time
    const empty = (nodes.size > 0 && boxes.size === 0) || (points.length > 0 && circles.length === 0);
    return { edgeEnds, labels, circles, members, empty };
  };
  const geometry = () => {
    if (!measured) {
      const result = measure();
      if (result.empty) return result;
      measured = result;
    }
    return measured;
  };
  const labelOf = (index: number) => geometry().labels.get(index);
  /** What an edge leads to: a node, or a cluster with the nodes in it. */
  const partsOf = (id: string | null | undefined): Element[] => {
    if (!id) return [];
    const cluster = clusters.get(id);
    const node = nodes.get(id);
    return [...(node ?? []), ...(cluster ? [cluster, ...(geometry().members.get(id) ?? [])] : [])];
  };

  const state: InteractiveState = {
    steps: steps.length,
    step: -1,
    focus: null,
  };
  const changed = () => options.onChange?.({ ...state });

  const clear = (...names: string[]) => {
    for (const name of names) for (const el of svg.querySelectorAll(`.${name}`)) el.classList.remove(name);
  };
  const mark = (els: Iterable<Element | undefined | null>, name = ON) => {
    for (const el of els) el?.classList.add(name);
  };

  const focusOn = (id: string | null) => {
    clear(ON);
    svg.classList.toggle(FOCUS, id !== null);
    state.focus = id;
    if (id === null) return changed();

    if (type === "sankey") {
      const links = [...svg.querySelectorAll<SVGElement>(".pele-sankey-link[data-id]")];
      const ids = links.map((link) => link.dataset.id ?? "");
      const ends = sankeyEnds(id);
      const on = ends ? new Set([id, ...ends]) : flowThrough(id, ids);
      for (const el of svg.querySelectorAll<SVGElement>("[data-id]")) {
        if (on.has(el.dataset.id ?? "")) el.classList.add(ON);
      }
    } else if (type === "gitGraph") {
      // A branch is everything painted in its color
      const source = svg.querySelector<SVGElement>(`[data-id="${CSS.escape(id)}"]`);
      const series = source ? seriesOf(source) : null;
      if (series) {
        for (const el of svg.querySelectorAll(".pele-branch, .pele-commit, .pele-edge")) {
          if (seriesOf(el) !== series) continue;
          el.classList.add(ON);
          // The flowing dashes drawn over a line (framed) go with it
          const next = el.nextElementSibling;
          if (next && /-flow\b/.test(next.getAttribute("class") ?? "")) next.classList.add(ON);
        }
      }
    } else if (type === "quadrantChart") {
      mark(points.filter((point) => point.dataset.id === id));
      mark(labelsOf(id));
    } else if (type === "xychart") {
      for (const el of svg.querySelectorAll<SVGElement>(".pele-series[data-id], .pele-legend-item[data-id]")) {
        if (el.dataset.id === id) el.classList.add(ON);
      }
    } else {
      mark(partsOf(id));
      geometry().edgeEnds.forEach(([from, to], index) => {
        if (from !== id && to !== id) return;
        mark([edges[index], labelOf(index), ...partsOf(from), ...partsOf(to)]);
      });
    }
    changed();
  };

  const setStep = (step: number) => {
    clear(PAST, NOW);
    state.step = state.steps === 0 ? -1 : Math.max(-1, Math.min(step, state.steps - 1));
    svg.classList.toggle(STEPPING, state.step >= 0);
    if (state.step >= 0) {
      if (state.focus !== null) {
        clear(ON);
        svg.classList.remove(FOCUS);
        state.focus = null;
      }
      steps.forEach((edge, index) => {
        if (index > state.step) return;
        const name = index === state.step ? NOW : PAST;
        mark([edge, labelOf(edges.indexOf(edge))], name);
      });
      // A state diagram is in the state the current transition leads to (agentflow: the
      // agent the work was handed to, event model: the box the step reaches)
      const reached = edges.indexOf(steps[state.step]!);
      if (REACHES.has(type)) mark(partsOf(geometry().edgeEnds[reached]?.[1]), NOW);
    }
    changed();
  };

  // Hover: the nearest thing with an id under the pointer
  const hoverable =
    type === "sankey"
      ? ".pele-sankey-link[data-id], .pele-sankey-node[data-id], .pele-label[data-id]"
      : type === "gitGraph"
        ? ".pele-branch[data-id], .pele-commit[data-id]"
        : type === "xychart"
          ? ".pele-series[data-id], .pele-legend-item[data-id]"
          : "g.pele-node[data-id]";
  const onOver = (event: Event) => {
    if (state.step >= 0) return;
    const target = (event.target as Element).closest<SVGElement>(hoverable);
    const id = target?.dataset.id ?? null;
    if (id !== state.focus) focusOn(id);
  };
  // Quadrant chart points are small and crowd: the point nearest the pointer, or the
  // point whose label it's on
  const onMove = (event: PointerEvent) => {
    if (state.step >= 0) return;
    const label = (event.target as Element).closest(POINT_LABEL);
    let id = label ? (labelOwners.get(label)?.dataset.id ?? null) : null;
    const toSvg = svg.getScreenCTM()?.inverse();
    if (!label && toSvg) {
      const pointer = new DOMPoint(event.clientX, event.clientY).matrixTransform(toSvg);
      id = nearestCircle(pointer, geometry().circles, options.reach);
    }
    if (id !== state.focus) focusOn(id);
  };
  const onLeave = () => {
    if (state.focus !== null) focusOn(null);
  };
  const hover = options.hover ?? true;
  if (hover) {
    if (points.length > 0) svg.addEventListener("pointermove", onMove);
    else svg.addEventListener("pointerover", onOver);
    svg.addEventListener("pointerleave", onLeave);
  }

  return {
    get steps() {
      return state.steps;
    },
    get step() {
      return state.step;
    },
    get focus() {
      return state.focus;
    },
    setStep,
    next: () => setStep(state.step + 1),
    prev: () => setStep(state.step - 1),
    reset: () => {
      setStep(-1);
      focusOn(null);
    },
    focusOn,
    refresh: () => {
      measured = null;
    },
    destroy: () => {
      svg.removeEventListener("pointerover", onOver);
      svg.removeEventListener("pointermove", onMove);
      svg.removeEventListener("pointerleave", onLeave);
      clear(ON, PAST, NOW, KEEP);
      svg.classList.remove(FOCUS, STEPPING, STATES, LABELS, SERIES);
      style.remove();
    },
  };
}
