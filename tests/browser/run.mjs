// Browser test for mmd-viz/interactive (and folding): geometry needs a real engine.
// Run: bun run test:browser (needs `bunx playwright install chromium` once)
import { build } from "esbuild";
import { chromium } from "playwright";

const bundle = await build({
  entryPoints: [new URL("./page.ts", import.meta.url).pathname],
  bundle: true,
  format: "iife",
  write: false,
});
const script = bundle.outputFiles[0].text;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1200 } });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.setContent(
  `<html><body style="margin:0"><script>${script.replaceAll("</script", "<\\/script")}</script></body></html>`,
);

const results = await page.evaluate(() => {
  const count = (id, selector) => document.querySelectorAll(`#${id} ${selector}`).length;
  const out = {};
  for (const [id, controls] of Object.entries(window.api)) {
    const name = id.split("-")[0];
    const row = { steps: controls.steps };
    if (name === "flowchart" || name === "hidden") {
      controls.focusOn("hub");
      row.hubOn = count(id, ".mmdi-on");
      row.dOn = document.querySelector(`#${id} g.pele-node[data-id="d"]`).classList.contains("mmdi-on");
    } else if (name === "sankey") {
      controls.focusOn("B");
      row.xToD = document.querySelector(`#${id} [data-id="X->D"]`).classList.contains("mmdi-on");
      row.bToC = document.querySelector(`#${id} [data-id="B->C"]`).classList.contains("mmdi-on");
    } else if (name === "gitGraph") {
      controls.focusOn("feat");
      row.on = count(id, ".mmdi-on");
      row.focusedCommitOn = document.querySelector(`#${id} .pele-commit[data-id="b"]`).classList.contains("mmdi-on");
    } else if (name === "quadrantChart") {
      const on = () => [...document.querySelectorAll(`#${id} .mmdi-on`)];
      controls.focusOn("Beta");
      row.beta = on()
        .map((el) => `${el.tagName}:${el.dataset.id ?? el.textContent}`)
        .sort();
      row.focus = controls.focus;
      controls.focusOn("Dup");
      row.dup = on().length;
      row.kept = [...document.querySelectorAll(`#${id} .mmdi-keep`)].map((el) => el.textContent);
    } else if (name === "xychart") {
      controls.focusOn("Real");
      row.on = [...document.querySelectorAll(`#${id} .mmdi-on`)].map((el) => el.getAttribute("class")).sort();
    } else if (name === "composite") {
      const ids = (cls) =>
        [...document.querySelectorAll(`#${id} g.pele-node.${cls}`)].map((el) => el.dataset.id).sort();
      controls.setStep(1);
      row.entered = ids("mmdi-now");
      row.frame = count(id, '.pele-cluster.mmdi-now[data-id="Moving"]');
      controls.reset();
      controls.focusOn("Fast");
      row.fast = ids("mmdi-on");
      controls.focusOn("Crash");
      row.crash = ids("mmdi-on");
    } else if (name === "state" || name === "sequence") {
      if (name === "sequence") {
        controls.focusOn("A");
        const aBoxes = [...document.querySelectorAll(`#${id} g.pele-node[data-id="A"]`)];
        row.aBoxesTotal = aBoxes.length;
        row.aBoxesOn = aBoxes.filter((el) => el.classList.contains("mmdi-on")).length;
        row.edgesOn = count(id, "g.pele-edge.mmdi-on");
        row.edgeLabelsOn = count(id, "g.pele-edge-label.mmdi-on");
        controls.reset();
      }
      controls.next();
      controls.next();
      row.step = controls.step;
      row.now = count(id, ".mmdi-now");
      row.past = count(id, ".mmdi-past");
      if (name === "state")
        row.busyNow = document.querySelector(`#${id} g.pele-node[data-id="Busy"]`).classList.contains("mmdi-now");
    }
    controls.reset();
    row.clean = count(id, ".mmdi-on, .mmdi-now, .mmdi-past") === 0;
    out[id] = row;
  }
  out.folded = window.foldFlow();
  out.xmlErrors = window.xmlErrors;
  return out;
});

// Hovering near a quadrant chart point (not on it) finds it; its label shows, the others stay hidden
const hovered = {};
for (const mode of ["framed", "embed"]) {
  const circle = page.locator(`#quadrantChart-${mode} circle.pele-point[data-id="Gamma"]`);
  await circle.scrollIntoViewIfNeeded();
  const box = await circle.boundingBox();
  await page.mouse.move(box.x + box.width / 2 + 2, box.y + box.height + 3);
  await page.waitForTimeout(300);
  hovered[mode] = await page.evaluate((id) => {
    const opacity = (text) =>
      getComputedStyle(
        [...document.querySelectorAll(`#${id} .pele-point-labels > .pele-label`)].find((el) => el.textContent === text),
      ).opacity;
    return { focus: window.api[id].focus, gamma: opacity("Gamma"), beta: opacity("Beta"), alpha: opacity("Alpha") };
  }, `quadrantChart-${mode}`);
  await page.mouse.move(1590, 1190);
  await page.mouse.move(1595, 1195);
  await page.waitForTimeout(50);
  hovered[mode].after = await page.evaluate((id) => window.api[id].focus, `quadrantChart-${mode}`);
}

// Focusing a gitGraph branch keeps focused commit labels at full opacity after transitions settle
const gitFocus = {};
for (const mode of ["framed", "embed"]) {
  const id = `gitGraph-${mode}`;
  await page.evaluate((id) => window.api[id].focusOn("feat"), id);
  await page.waitForTimeout(250);
  gitFocus[mode] = await page.evaluate((id) => {
    const focused = document.querySelector(`#${id} .pele-commit[data-id="b"]`);
    const other = document.querySelector(`#${id} .pele-commit[data-id="a"]`);
    const res = {
      focusedCommitOpacity: getComputedStyle(focused).opacity,
      focusedLabelOpacity: getComputedStyle(focused.querySelector(".pele-commit-label")).opacity,
      otherCommitOpacity: getComputedStyle(other).opacity,
      otherLabelOpacity: getComputedStyle(other.querySelector(".pele-commit-label")).opacity,
    };
    window.api[id].reset();
    return res;
  }, id);
}

// Stepping while the pointer is hovering a node clears the hover highlight so .mmdi-now stays opaque
const hoverStep = {};
for (const mode of ["framed", "embed"]) {
  const id = `sequence-${mode}`;
  const node = page.locator(`#${id} g.pele-node[data-id="A"]`).first();
  await node.scrollIntoViewIfNeeded();
  const box = await node.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(50);
  hoverStep[mode] = await page.evaluate((id) => {
    const controls = window.api[id];
    const focusBefore = controls.focus;
    controls.next();
    return { focusBefore, focusAfter: controls.focus };
  }, id);
  await page.waitForTimeout(250);
  hoverStep[mode].nowOpacities = await page.evaluate((id) => {
    const opacities = [...document.querySelectorAll(`#${id} .mmdi-now`)].map((el) => getComputedStyle(el).opacity);
    window.api[id].reset();
    return opacities;
  }, id);
  await page.mouse.move(1590, 1190);
}

const failures = [];
const expect = (ok, what) => ok || failures.push(what);
for (const mode of ["framed", "embed"]) {
  const f = results[`flowchart-${mode}`];
  // hub, its 3 edges, its 3 neighbors; d stays out
  expect(f.hubOn === 7 && !f.dOn, `${mode} flowchart hover: ${JSON.stringify(f)}`);
  const s = results[`sankey-${mode}`];
  expect(s.bToC && !s.xToD, `${mode} sankey flow through B: ${JSON.stringify(s)}`);
  const g = results[`gitGraph-${mode}`];
  expect(g.on >= 2 && g.focusedCommitOn, `${mode} gitGraph branch: ${JSON.stringify(g)}`);
  const gf = gitFocus[mode];
  expect(
    gf.focusedCommitOpacity === "1" &&
      gf.focusedLabelOpacity === "1" &&
      gf.otherCommitOpacity === "0.18" &&
      gf.otherLabelOpacity === "1",
    `${mode} gitGraph label opacity: ${JSON.stringify(gf)}`,
  );
  const st = results[`state-${mode}`];
  expect(st.steps === 3 && st.step === 1 && st.busyNow, `${mode} state stepping: ${JSON.stringify(st)}`);
  const sq = results[`sequence-${mode}`];
  expect(
    sq.steps === 3 &&
      sq.now >= 1 &&
      sq.past >= 1 &&
      sq.aBoxesTotal === 2 &&
      sq.aBoxesOn === 2 &&
      sq.edgesOn === 2 &&
      sq.edgeLabelsOn === 2,
    `${mode} sequence focus & stepping: ${JSON.stringify(sq)}`,
  );
  const c = results[`composite-${mode}`];
  // The note's line is no step; edges to the composite state are not those of a state in it
  expect(
    c.steps === 4 &&
      c.frame === 1 &&
      c.entered.join() === "Fast,Slow" &&
      c.fast.join() === "Fast,Slow" &&
      c.crash.join() === "Crash,Fast,Slow",
    `${mode} composite state: ${JSON.stringify(c)}`,
  );
  const q = results[`quadrantChart-${mode}`];
  // the point and its label, by name though pele draws them in different orders
  expect(
    JSON.stringify(q.beta) === JSON.stringify(["circle:Beta", "text:Beta"]) && q.focus === "Beta",
    `${mode} quadrant focus: ${JSON.stringify(q)}`,
  );
  expect(
    q.dup === 4 && JSON.stringify(q.kept) === '["Alpha"]',
    `${mode} quadrant names twice, kept labels: ${JSON.stringify(q)}`,
  );
  const x = results[`xychart-${mode}`];
  expect(
    x.on.length === 2 && x.on.some((c) => c.includes("pele-line")) && x.on.some((c) => c.includes("pele-legend-item")),
    `${mode} xychart series: ${JSON.stringify(x)}`,
  );
  for (const name of [
    "flowchart",
    "sankey",
    "gitGraph",
    "state",
    "sequence",
    "quadrantChart",
    "xychart",
    "composite",
  ]) {
    expect(results[`${name}-${mode}`].clean, `${mode} ${name} reset leaves classes`);
  }
}
for (const [mode, h] of Object.entries(hovered)) {
  // Alpha keeps its label (faded with the rest), Beta's stays hidden
  expect(
    h.focus === "Gamma" &&
      h.gamma === "1" &&
      h.beta === "0" &&
      Number(h.alpha) > 0 &&
      Number(h.alpha) < 1 &&
      h.after === null,
    `${mode} quadrant hover: ${JSON.stringify(h)}`,
  );
}
for (const [mode, hs] of Object.entries(hoverStep)) {
  expect(
    hs.focusBefore === "A" &&
      hs.focusAfter === null &&
      hs.nowOpacities.length > 0 &&
      hs.nowOpacities.every((o) => o === "1"),
    `${mode} step while hovering node: ${JSON.stringify(hs)}`,
  );
}
const hidden = results["hidden-flow"];
expect(hidden.hubOn === 7 && !hidden.dOn, `set up while hidden, hovered once shown: ${JSON.stringify(hidden)}`);
expect(results.folded.includes("backend") && !results.folded.includes("db"), `subgraph fold: ${results.folded}`);
const badXml = Object.entries(results.xmlErrors).filter(([, err]) => err !== null);
expect(badXml.length === 0, `invalid XML SVGs: ${JSON.stringify(badXml)}`);
expect(errors.length === 0, `page errors: ${errors.join("; ")}`);
await browser.close();

if (failures.length) {
  console.error(`✗ browser test\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log(
  "✓ browser test: hover, flows, branches, quadrant points, xychart series, stepping, reset, folding (framed and embedded)",
);
