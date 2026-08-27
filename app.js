/* ==========================================================
   VERDICT — front-end
   Talks to server.py for the real analysis (Claude-generated
   narrative + mitigations). If the backend is unreachable,
   falls back to local rule-based logic so the demo never just
   breaks — this mirrors the retry/fallback in server.py itself.
   ========================================================== */

const BACKEND_URL = "http://localhost:5050";

const SEVERITY_SCORES = { low: 0.35, medium: 0.60, high: 0.90 };
const HOP_DECAY = 0.82;
const PROPAGATION_THRESHOLD = 0.12;
const MAX_HOPS = 4;

const CATEGORY_LABELS = {
  delivery_delay: "Delivery Delay",
  bankruptcy: "Bankruptcy / Insolvency",
  compliance_breach: "Compliance Breach",
  cyber_incident: "Cyber Incident",
};

// ---------- Graph data (mirrors server.py's GRAPH) ----------
const nodes = [
  { id: "v1", label: "Acme Components",     type: "vendor",   x: 80,  y: 90  },
  { id: "v2", label: "Northwind Logistics", type: "vendor",   x: 80,  y: 210 },
  { id: "v3", label: "Solaris Chip Supply", type: "vendor",   x: 80,  y: 330 },
  { id: "v4", label: "BluePeak Cloud Host", type: "vendor",   x: 80,  y: 450 },
  { id: "i1", label: "Manufacturing Ops",   type: "internal", x: 340, y: 150 },
  { id: "i2", label: "Fulfillment Center",  type: "internal", x: 340, y: 290 },
  { id: "i3", label: "IT & Platform",       type: "internal", x: 340, y: 410 },
  { id: "c1", label: "Retail Partner A",    type: "customer", x: 600, y: 110 },
  { id: "c2", label: "Enterprise Client B", type: "customer", x: 600, y: 250 },
  { id: "c3", label: "Marketplace Channel", type: "customer", x: 600, y: 390 },
];

const edges = [
  { source: "v1", target: "i1", weight: 0.9 },
  { source: "v2", target: "i2", weight: 0.8 },
  { source: "v3", target: "i1", weight: 0.7 },
  { source: "v4", target: "i3", weight: 0.95 },
  { source: "i1", target: "c1", weight: 0.6 },
  { source: "i1", target: "c2", weight: 0.5 },
  { source: "i2", target: "c1", weight: 0.7 },
  { source: "i2", target: "c3", weight: 0.65 },
  { source: "i3", target: "c2", weight: 0.8 },
  { source: "i3", target: "c3", weight: 0.55 },
  { source: "i1", target: "i2", weight: 0.4 },
  { source: "i3", target: "i1", weight: 0.3 },
];

const nodeById = Object.fromEntries(nodes.map(n => [n.id, n]));
const adjacency = Object.fromEntries(nodes.map(n => [n.id, []]));
edges.forEach(e => {
  adjacency[e.source].push({ neighbor: e.target, weight: e.weight });
  adjacency[e.target].push({ neighbor: e.source, weight: e.weight });
});

// ---------- Local propagation (used for animation timing + as last-resort fallback) ----------
function simulateLocally(sourceId, severity) {
  const base = SEVERITY_SCORES[severity];
  const scores = { [sourceId]: base };
  const hopReached = { [sourceId]: 0 };
  const edgesUsed = [];

  let frontier = [{ id: sourceId, score: base, hop: 0 }];
  while (frontier.length) {
    const next = [];
    for (const { id, score, hop } of frontier) {
      if (hop >= MAX_HOPS) continue;
      for (const { neighbor, weight } of adjacency[id]) {
        const propagated = score * weight * Math.pow(HOP_DECAY, hop + 1);
        if (propagated < PROPAGATION_THRESHOLD) continue;
        const existing = scores[neighbor] || 0;
        if (propagated > existing) {
          scores[neighbor] = propagated;
          hopReached[neighbor] = hop + 1;
          edgesUsed.push({ from: id, to: neighbor, hop: hop + 1 });
          next.push({ id: neighbor, score: propagated, hop: hop + 1 });
        }
      }
    }
    frontier = next;
  }
  return { scores, hopReached, edgesUsed };
}

function atRisk(scores, threshold = 0.2) {
  return Object.entries(scores)
    .filter(([, s]) => s >= threshold)
    .sort((a, b) => b[1] - a[1]);
}

function blastRadiusIndexLocal(scores) {
  const values = Object.values(scores);
  if (!values.length) return 0;
  const total = values.reduce((a, b) => a + b, 0);
  const breadth = atRisk(scores).length;
  return Math.min(100, total * 18 + breadth * 4).toFixed(1);
}

function localFallbackMitigations(scores, sourceId) {
  return atRisk(scores, 0.2).map(([id, score]) => {
    const node = nodeById[id];
    let urgency = score >= 0.7 ? "immediate" : score >= 0.4 ? "elevated" : "monitor";
    let action;
    if (node.type === "vendor") action = `Qualify a backup supplier for ${node.label}; request expedited SLA confirmation.`;
    else if (node.type === "internal") action = `Activate contingency capacity plan for ${node.label}; reroute if throughput drops.`;
    else action = `Proactively notify ${node.label} account team of possible delivery/SLA impact.`;
    return { entity: node.label, urgency, action };
  });
}

// ---------- Rendering: graph ----------
const svg = document.getElementById("graphSvg");

function riskColor(score) {
  if (score === undefined) return "#3D4A5C";
  if (score >= 0.7) return "var(--red)";
  if (score >= 0.35) return "var(--amber)";
  if (score >= 0.12) return "#C9A24A";
  return "#3D4A5C";
}
function typeColor(type) {
  return { vendor: "var(--cyan)", internal: "#7C8CF8", customer: "#C77DFF" }[type];
}

function drawGraph(scores) {
  svg.innerHTML = "";
  const ns = "http://www.w3.org/2000/svg";

  edges.forEach(e => {
    const a = nodeById[e.source], b = nodeById[e.target];
    const line = document.createElementNS(ns, "line");
    line.setAttribute("x1", a.x); line.setAttribute("y1", a.y);
    line.setAttribute("x2", b.x); line.setAttribute("y2", b.y);
    line.setAttribute("class", "edge-line");
    line.dataset.a = e.source; line.dataset.b = e.target;
    line.style.opacity = 0.35 + e.weight * 0.4;
    svg.appendChild(line);
  });

  nodes.forEach(n => {
    const g = document.createElementNS(ns, "g");
    g.dataset.node = n.id;

    const circle = document.createElementNS(ns, "circle");
    circle.setAttribute("cx", n.x);
    circle.setAttribute("cy", n.y);
    const r = scores && scores[n.id] ? 12 + scores[n.id] * 10 : 11;
    circle.setAttribute("r", r);
    circle.setAttribute("class", "node-circle");
    const hasScore = scores && scores[n.id] !== undefined;
    circle.setAttribute("fill", hasScore ? riskColor(scores[n.id]) : "#141A22");
    circle.setAttribute("stroke", typeColor(n.type));
    circle.setAttribute("stroke-width", 2);
    g.appendChild(circle);

    const label = document.createElementNS(ns, "text");
    label.setAttribute("x", n.x);
    label.setAttribute("y", n.y + r + 16);
    label.setAttribute("text-anchor", "middle");
    label.setAttribute("class", "node-label");
    label.textContent = n.label;
    g.appendChild(label);

    if (scores && scores[n.id] !== undefined) {
      const sub = document.createElementNS(ns, "text");
      sub.setAttribute("x", n.x);
      sub.setAttribute("y", n.y + r + 29);
      sub.setAttribute("text-anchor", "middle");
      sub.setAttribute("class", "node-sublabel");
      sub.textContent = `risk ${scores[n.id].toFixed(2)}`;
      g.appendChild(sub);
    }
    svg.appendChild(g);
  });
}

function pulseNode(nodeId) {
  const n = nodeById[nodeId];
  const ns = "http://www.w3.org/2000/svg";
  const ring = document.createElementNS(ns, "circle");
  ring.setAttribute("cx", n.x);
  ring.setAttribute("cy", n.y);
  ring.setAttribute("r", 12);
  ring.setAttribute("class", "ripple-ring");
  svg.insertBefore(ring, svg.firstChild);
  ring.animate(
    [{ r: 12, opacity: 0.9, strokeWidth: 3 }, { r: 70, opacity: 0, strokeWidth: 0.5 }],
    { duration: 900, easing: "ease-out" }
  );
  setTimeout(() => ring.remove(), 950);
}

function highlightEdge(fromId, toId) {
  const line = svg.querySelector(`line[data-a="${fromId}"][data-b="${toId}"], line[data-a="${toId}"][data-b="${fromId}"]`);
  if (line) line.classList.add("active");
}

// ---------- Log ----------
const logEl = document.getElementById("agentLog");
function logLine(text, cls = "") {
  const now = new Date();
  const ts = now.toTimeString().slice(0, 8);
  const div = document.createElement("div");
  div.className = `log-line ${cls}`;
  div.innerHTML = `<span class="ts">${ts}</span>${text}`;
  logEl.appendChild(div);
  logEl.scrollTop = logEl.scrollHeight;
}
function clearLog() { logEl.innerHTML = ""; }
function wait(ms) { return new Promise(res => setTimeout(res, ms)); }

// ---------- Metrics / narrative / mitigations ----------
function updateMetrics(scores, hopReached, blast) {
  const exposed = atRisk(scores).length - 1;
  const maxHop = Math.max(...Object.values(hopReached));

  const blastEl = document.getElementById("metricBlast");
  blastEl.textContent = blast;
  blastEl.className = "metric-value " + (blast >= 60 ? "crit" : blast >= 30 ? "warn" : "");

  document.getElementById("metricCount").textContent = Math.max(0, exposed);
  document.getElementById("metricHops").textContent = `${maxHop} hop${maxHop === 1 ? "" : "s"}`;

  const pill = document.getElementById("statusPill");
  if (blast >= 60) { pill.textContent = "● Critical exposure detected"; pill.className = "pill critical"; }
  else if (blast >= 30) { pill.textContent = "● Elevated exposure detected"; pill.className = "pill"; pill.style.color = "var(--amber)"; }
  else { pill.textContent = "● Contained — low exposure"; pill.className = "pill"; pill.style.color = "var(--cyan)"; }
}

function renderNarrative(text, mode) {
  const panel = document.getElementById("narrativePanel");
  panel.style.display = "block";
  document.getElementById("narrativeText").textContent = text;
  const src = document.getElementById("narrativeSource");
  src.textContent = mode === "llm"
    ? "Generated by Claude from the live simulation output."
    : "Generated by the rule-based fallback engine (LLM unavailable this run).";
}

function renderMitigations(recs) {
  const list = document.getElementById("mitigationList");
  if (!recs.length) {
    list.innerHTML = `<div class="empty-state">No entities crossed the exposure threshold — no action needed.</div>`;
    return;
  }
  list.innerHTML = recs.map(r => `
    <div class="mitigation-row">
      <span class="urgency-tag ${r.urgency}">${r.urgency}</span>
      <span class="mit-entity">${r.entity}</span>
      <span class="mit-action">${r.action}</span>
    </div>
  `).join("");
}

// ---------- Backend health check ----------
async function checkBackend() {
  const pill = document.getElementById("llmPill");
  try {
    const res = await fetch(`${BACKEND_URL}/health`, { signal: AbortSignal.timeout(2500) });
    const data = await res.json();
    if (data.llm_configured) {
      pill.textContent = "● Claude analysis engine ready";
      pill.style.color = "var(--cyan)";
    } else {
      pill.textContent = "● Backend up, no API key — fallback mode";
      pill.style.color = "var(--amber)";
    }
  } catch {
    pill.textContent = "● Backend offline — local fallback mode";
    pill.style.color = "var(--red)";
  }
}
checkBackend();

// ---------- Orchestration ----------
const form = document.getElementById("eventForm");
const nodeSelect = document.getElementById("nodeSelect");
const categorySelect = document.getElementById("categorySelect");
const severitySeg = document.getElementById("severitySeg");
const injectBtn = document.getElementById("injectBtn");
const resetBtn = document.getElementById("resetBtn");

nodes.forEach(n => {
  const opt = document.createElement("option");
  opt.value = n.id;
  opt.textContent = `${n.label} (${n.type})`;
  nodeSelect.appendChild(opt);
});
nodeSelect.value = "v3";

let currentSeverity = "medium";
severitySeg.querySelectorAll(".seg-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    severitySeg.querySelectorAll(".seg-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    currentSeverity = btn.dataset.val;
  });
});

resetBtn.addEventListener("click", () => {
  drawGraph(null);
  clearLog();
  logLine("Idle. Select an entity and run a simulation to begin.", "muted");
  document.getElementById("metricBlast").textContent = "—";
  document.getElementById("metricBlast").className = "metric-value";
  document.getElementById("metricCount").textContent = "—";
  document.getElementById("metricHops").textContent = "—";
  document.getElementById("statusPill").textContent = "● Monitoring — no active event";
  document.getElementById("statusPill").className = "pill";
  document.getElementById("statusPill").style.color = "";
  document.getElementById("narrativePanel").style.display = "none";
  renderMitigations([]);
});

async function animateRipple(sourceId, hopReached, edgesUsed, scores) {
  const byHop = {};
  Object.entries(hopReached).forEach(([id, hop]) => {
    byHop[hop] = byHop[hop] || [];
    byHop[hop].push(id);
  });
  const maxHop = Math.max(...Object.values(hopReached));

  for (let h = 0; h <= maxHop; h++) {
    if (!byHop[h]) continue;
    for (const id of byHop[h]) pulseNode(id);
    drawGraph(scores);
    edgesUsed.filter(eu => eu.hop <= h).forEach(eu => highlightEdge(eu.from, eu.to));

    const names = byHop[h].map(id => nodeById[id].label).join(", ");
    logLine(h === 0
      ? `Source confirmed: ${names} (initial score ${scores[sourceId].toFixed(2)}).`
      : `Hop ${h}: propagated to ${names}.`, h === 0 ? "warn" : "step");
    await wait(550);
  }
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  injectBtn.disabled = true;
  injectBtn.textContent = "Running…";
  clearLog();
  drawGraph(null);
  document.getElementById("narrativePanel").style.display = "none";

  const sourceId = nodeSelect.value;
  const sourceNode = nodeById[sourceId];
  const category = categorySelect.value;
  const severity = currentSeverity;

  logLine(`Event ingested: <strong>${CATEGORY_LABELS[category]}</strong> at <strong>${sourceNode.label}</strong> (severity: ${severity}).`, "step");
  await wait(350);
  logLine(`Propagating through dependency graph (${nodes.length} entities, ${edges.length} relationships)...`, "muted");
  await wait(350);

  // Compute locally first so the ripple animation can play immediately
  const local = simulateLocally(sourceId, severity);
  await animateRipple(sourceId, local.hopReached, local.edgesUsed, local.scores);

  logLine(`Requesting analysis from VERDICT's reasoning engine...`, "step");

  let scores = local.scores, hopReached = local.hopReached, blast = blastRadiusIndexLocal(local.scores);
  let narrative, mitigations, mode;

  try {
    const res = await fetch(`${BACKEND_URL}/simulate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ node_id: sourceId, severity, category }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`Backend returned ${res.status}`);
    const data = await res.json();
    scores = data.scores; hopReached = data.hop_reached; blast = data.blast_radius_index;
    narrative = data.narrative; mitigations = data.mitigations; mode = data.analysis_mode;
    logLine(mode === "llm"
      ? `Claude returned a reasoned assessment and ${mitigations.length} mitigation(s).`
      : `Backend used its rule-based fallback (LLM unavailable) — ${mitigations.length} mitigation(s) generated.`,
      mode === "llm" ? "step" : "warn");
  } catch (err) {
    logLine(`Backend unreachable (${err.message}). Switching to local fallback engine.`, "warn");
    mitigations = localFallbackMitigations(scores, sourceId);
    narrative = `${sourceNode.label} experienced a ${severity}-severity ${category.replace("_", " ")} event. ` +
      `Local propagation indicates ${atRisk(scores).length - 1} downstream entities exposed, ` +
      `Blast Radius Index ${blast}/100. (Generated locally — backend/LLM unavailable.)`;
    mode = "local_fallback";
  }

  updateMetrics(scores, hopReached, blast);
  renderNarrative(narrative, mode);
  renderMitigations(mitigations);

  logLine(`Verdict complete. Blast Radius Index: <strong>${blast} / 100</strong>.`,
    blast >= 60 ? "crit" : blast >= 30 ? "warn" : "step");

  injectBtn.disabled = false;
  injectBtn.textContent = "Run Verdict";
});

drawGraph(null);
