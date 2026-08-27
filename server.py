"""
VERDICT — Agentic backend
==========================
Runs the cascading-risk simulation (risk_engine.py) and then hands the
result to Claude to produce the actual reasoning narrative and mitigation
plan. This is the piece that makes VERDICT genuinely agentic rather than
a rules-only calculator: the model is given the graph, the event, and the
propagation result, and it has to *judge* what matters and what to do
about it.

Failure recovery is not an afterthought here — it's implemented:
if the Anthropic API call fails (timeout, rate limit, network issue),
we retry with exponential backoff, and if it still fails, we fall back
to a deterministic rule-based analysis so the product never just breaks.
That fallback path, and the fact that the UI tells the user which mode
produced the result, is itself the "failure recovery" story for judges.

Setup:
  pip install flask anthropic
  export ANTHROPIC_API_KEY=sk-ant-...
  python3 server.py
  -> open index.html (it calls http://localhost:5050)
"""

import os
import time
import json
import logging
from flask import Flask, request, jsonify
from flask_cors import CORS

from risk_engine import (
    Node, Edge, RiskEvent, DependencyGraph, SEVERITY_SCORES
)

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
log = logging.getLogger("verdict")

app = Flask(__name__)
CORS(app)

MODEL = "claude-sonnet-5"
MAX_RETRIES = 3
BASE_BACKOFF_SECONDS = 1.5

# ---------- Graph (same demo graph as risk_engine.demo) ----------
NODES = [
    Node("v1", "Acme Components", "vendor"),
    Node("v2", "Northwind Logistics", "vendor"),
    Node("v3", "Solaris Chip Supply", "vendor"),
    Node("v4", "BluePeak Cloud Host", "vendor"),
    Node("i1", "Manufacturing Ops", "internal"),
    Node("i2", "Fulfillment Center", "internal"),
    Node("i3", "IT & Platform", "internal"),
    Node("c1", "Retail Partner A", "customer"),
    Node("c2", "Enterprise Client B", "customer"),
    Node("c3", "Marketplace Channel", "customer"),
]
EDGES = [
    Edge("v1", "i1", 0.9), Edge("v2", "i2", 0.8), Edge("v3", "i1", 0.7),
    Edge("v4", "i3", 0.95), Edge("i1", "c1", 0.6), Edge("i1", "c2", 0.5),
    Edge("i2", "c1", 0.7), Edge("i2", "c3", 0.65), Edge("i3", "c2", 0.8),
    Edge("i3", "c3", 0.55), Edge("i1", "i2", 0.4), Edge("i3", "i1", 0.3),
]
GRAPH = DependencyGraph(NODES, EDGES)


def build_prompt(event: RiskEvent, result) -> str:
    exposed = result.at_risk(threshold=0.2)
    lines = []
    for node_id, score in exposed:
        node = GRAPH.nodes[node_id]
        hop = result.hop_reached[node_id]
        lines.append(f"- {node.label} ({node.type}), {hop} hop(s) away, exposure score {score:.2f}")
    exposed_block = "\n".join(lines) if lines else "(no entity crossed the exposure threshold)"

    return f"""You are a risk analyst embedded in a supply-chain risk system.
A risk event has just been simulated through a company's dependency graph.

EVENT
  Entity: {GRAPH.nodes[event.node_id].label}
  Category: {event.category}
  Severity: {event.severity}
  Blast Radius Index: {result.blast_radius_index()}/100

EXPOSED ENTITIES (from graph propagation, ranked by exposure):
{exposed_block}

Write a JSON object with exactly two keys:
1. "narrative": 2-4 sentences, plain language, explaining WHY this cascades
   the way it does (which relationships matter most) and what the real
   business consequence is if nothing is done. Be specific to these
   entities, not generic.
2. "mitigations": a list of objects, one per exposed entity (excluding the
   source event entity itself unless directly actionable), each with:
   "entity", "urgency" (one of "immediate", "elevated", "monitor"),
   "action" (one specific, concrete recommended action, one sentence).

Return ONLY the JSON object, no markdown fences, no preamble.
"""


def call_claude_with_retry(prompt: str):
    """Returns (parsed_json, mode) where mode is 'llm' or 'fallback'."""
    try:
        import anthropic
    except ImportError:
        log.warning("anthropic package not installed — using fallback analysis.")
        return None, "fallback"

    api_key = os.environ.get("ANTHROPIC_API_KEY")
    if not api_key:
        log.warning("ANTHROPIC_API_KEY not set — using fallback analysis.")
        return None, "fallback"

    client = anthropic.Anthropic(api_key=api_key)

    for attempt in range(1, MAX_RETRIES + 1):
        try:
            log.info(f"Calling Claude (attempt {attempt}/{MAX_RETRIES})...")
            response = client.messages.create(
                model=MODEL,
                max_tokens=1000,
                messages=[{"role": "user", "content": prompt}],
            )
            text = "".join(
                block.text for block in response.content if block.type == "text"
            ).strip()
            text = text.replace("```json", "").replace("```", "").strip()
            parsed = json.loads(text)
            return parsed, "llm"

        except json.JSONDecodeError as e:
            log.error(f"Claude returned non-JSON output: {e}. Not retrying — falling back.")
            return None, "fallback"

        except Exception as e:
            log.warning(f"Claude call failed on attempt {attempt}: {e}")
            if attempt < MAX_RETRIES:
                backoff = BASE_BACKOFF_SECONDS * (2 ** (attempt - 1))
                log.info(f"Retrying in {backoff:.1f}s...")
                time.sleep(backoff)
            else:
                log.error("Max retries exceeded — falling back to rule-based analysis.")
                return None, "fallback"

    return None, "fallback"


def fallback_analysis(event: RiskEvent, result):
    """Deterministic rule-based analysis used when the LLM is unavailable.
    This is the safety net — the product still produces a complete,
    usable result even with zero AI availability."""
    recs = GRAPH.recommend_mitigations(event, result)
    exposed_names = [r["entity"] for r in recs]
    narrative = (
        f"{GRAPH.nodes[event.node_id].label} experienced a {event.severity}-severity "
        f"{event.category.replace('_', ' ')} event. Graph propagation indicates "
        f"{len(exposed_names)} downstream entities are exposed above threshold, "
        f"reaching a Blast Radius Index of {result.blast_radius_index()}/100. "
        f"(Generated via rule-based fallback — LLM analysis unavailable this run.)"
    )
    return {
        "narrative": narrative,
        "mitigations": [
            {"entity": r["entity"], "urgency": r["urgency"], "action": r["action"]}
            for r in recs
        ],
    }


@app.route("/simulate", methods=["POST"])
def simulate_route():
    body = request.get_json(force=True)
    node_id = body.get("node_id")
    severity = body.get("severity", "medium")
    category = body.get("category", "delivery_delay")

    if node_id not in GRAPH.nodes:
        return jsonify({"error": f"unknown node_id '{node_id}'"}), 400
    if severity not in SEVERITY_SCORES:
        return jsonify({"error": f"unknown severity '{severity}'"}), 400

    event = RiskEvent(node_id=node_id, severity=severity, category=category)
    result = GRAPH.simulate(event)

    prompt = build_prompt(event, result)
    analysis, mode = call_claude_with_retry(prompt)
    if analysis is None:
        analysis = fallback_analysis(event, result)

    return jsonify({
        "event": {"node_id": node_id, "severity": severity, "category": category},
        "scores": result.scores,
        "hop_reached": result.hop_reached,
        "order": result.order,
        "blast_radius_index": result.blast_radius_index(),
        "analysis_mode": mode,  # "llm" or "fallback" — surfaced in the UI on purpose
        "narrative": analysis["narrative"],
        "mitigations": analysis["mitigations"],
    })


@app.route("/health", methods=["GET"])
def health():
    return jsonify({
        "status": "ok",
        "llm_configured": bool(os.environ.get("ANTHROPIC_API_KEY")),
    })


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5050, debug=True)
