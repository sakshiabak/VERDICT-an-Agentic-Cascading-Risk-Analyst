"""
RippleGuard Risk Engine
========================
Core cascading-risk propagation algorithm for Track 2: AI Risk Manager.

Most risk tools score a single entity (a vendor, a contract, a market) in
isolation. RippleGuard instead models an organization as a weighted
dependency graph and simulates how a risk event at ONE node propagates
outward through its neighbors, decaying with distance and edge strength.
The output is a "blast radius": which entities are actually exposed, how
badly, and in what order they'll feel it.

This module is UI-independent and can be run standalone, imported into a
notebook, or wired into a scheduled job that re-simulates whenever new
signals (news, financial filings, delivery data) come in.
"""

from dataclasses import dataclass, field
from typing import Dict, List, Tuple
from collections import deque
import json


SEVERITY_SCORES = {
    "low": 0.35,
    "medium": 0.60,
    "high": 0.90,
}

# How much risk survives each additional hop away from the source,
# on top of the edge weight itself. Tune this to make an org more
# or less "insulated" from shocks.
HOP_DECAY = 0.82

# Below this score, we stop propagating further — the risk has
# effectively dissipated.
PROPAGATION_THRESHOLD = 0.12


@dataclass
class Node:
    id: str
    label: str
    type: str  # "vendor" | "internal" | "customer"


@dataclass
class Edge:
    source: str
    target: str
    weight: float  # 0.0 - 1.0, how tightly coupled the two entities are


@dataclass
class RiskEvent:
    node_id: str
    severity: str  # "low" | "medium" | "high"
    category: str  # e.g. "delivery_delay", "bankruptcy", "compliance_breach", "cyber_incident"


@dataclass
class SimulationResult:
    scores: Dict[str, float] = field(default_factory=dict)
    hop_reached: Dict[str, int] = field(default_factory=dict)
    order: List[str] = field(default_factory=list)  # propagation order

    def at_risk(self, threshold: float = 0.2) -> List[Tuple[str, float]]:
        return sorted(
            [(n, s) for n, s in self.scores.items() if s >= threshold],
            key=lambda x: -x[1],
        )

    def blast_radius_index(self) -> float:
        """A single 0-100 index summarizing overall exposure."""
        if not self.scores:
            return 0.0
        total = sum(self.scores.values())
        breadth = len(self.at_risk())
        return round(min(100.0, total * 18 + breadth * 4), 1)


class DependencyGraph:
    def __init__(self, nodes: List[Node], edges: List[Edge]):
        self.nodes: Dict[str, Node] = {n.id: n for n in nodes}
        self.adj: Dict[str, List[Tuple[str, float]]] = {n.id: [] for n in nodes}
        for e in edges:
            self.adj[e.source].append((e.target, e.weight))
            self.adj[e.target].append((e.source, e.weight))

    def simulate(self, event: RiskEvent, max_hops: int = 4) -> SimulationResult:
        base = SEVERITY_SCORES[event.severity]
        result = SimulationResult()
        result.scores[event.node_id] = base
        result.hop_reached[event.node_id] = 0
        result.order.append(event.node_id)

        frontier = deque([(event.node_id, base, 0)])
        while frontier:
            node_id, incoming_score, hop = frontier.popleft()
            if hop >= max_hops:
                continue
            for neighbor_id, edge_weight in self.adj[node_id]:
                propagated = incoming_score * edge_weight * (HOP_DECAY ** (hop + 1))
                if propagated < PROPAGATION_THRESHOLD:
                    continue
                existing = result.scores.get(neighbor_id, 0.0)
                if propagated > existing:
                    result.scores[neighbor_id] = round(propagated, 3)
                    result.hop_reached[neighbor_id] = hop + 1
                    if neighbor_id not in result.order:
                        result.order.append(neighbor_id)
                    frontier.append((neighbor_id, propagated, hop + 1))
        return result

    def recommend_mitigations(self, event: RiskEvent, result: SimulationResult) -> List[Dict]:
        """Rule-based mitigation suggestions, ranked by node exposure."""
        recs = []
        for node_id, score in result.at_risk(threshold=0.2):
            node = self.nodes[node_id]
            if score >= 0.7:
                urgency = "immediate"
            elif score >= 0.4:
                urgency = "elevated"
            else:
                urgency = "monitor"

            if node.type == "vendor":
                action = f"Qualify a backup supplier for {node.label}; request expedited SLA confirmation."
            elif node.type == "internal":
                action = f"Activate contingency capacity plan for {node.label}; reroute if throughput drops."
            else:  # customer
                action = f"Proactively notify {node.label} account team of possible delivery/SLA impact."

            recs.append({
                "entity": node.label,
                "type": node.type,
                "score": score,
                "urgency": urgency,
                "action": action,
            })
        return recs


def demo():
    nodes = [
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
    edges = [
        Edge("v1", "i1", 0.9), Edge("v2", "i2", 0.8), Edge("v3", "i1", 0.7),
        Edge("v4", "i3", 0.95), Edge("i1", "c1", 0.6), Edge("i1", "c2", 0.5),
        Edge("i2", "c1", 0.7), Edge("i2", "c3", 0.65), Edge("i3", "c2", 0.8),
        Edge("i3", "c3", 0.55), Edge("i1", "i2", 0.4), Edge("i3", "i1", 0.3),
    ]
    graph = DependencyGraph(nodes, edges)
    event = RiskEvent(node_id="v3", severity="high", category="bankruptcy")
    result = graph.simulate(event)

    print(f"Event: {event.category} at {graph.nodes[event.node_id].label} ({event.severity})")
    print(f"Blast Radius Index: {result.blast_radius_index()} / 100")
    print("\nExposed entities:")
    for node_id, score in result.at_risk():
        n = graph.nodes[node_id]
        print(f"  [{result.hop_reached[node_id]} hops] {n.label} ({n.type}): {score}")

    print("\nRecommended mitigations:")
    for rec in graph.recommend_mitigations(event, result):
        print(f"  ({rec['urgency']}) {rec['entity']}: {rec['action']}")


if __name__ == "__main__":
    demo()
