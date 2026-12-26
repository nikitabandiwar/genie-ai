#!/usr/bin/env python3
"""Validate knowledge/graph.json and build the self-contained knowledge/graph.html viewer.

Usage:
    python3 scripts/build_knowledge_graph.py          # validate and write graph.html
    python3 scripts/build_knowledge_graph.py --check  # validate; fail if graph.html is stale

Uses only the Python standard library.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
KNOWLEDGE = ROOT / "knowledge"
DATA = KNOWLEDGE / "graph.json"
TEMPLATE = KNOWLEDGE / "viewer.template.html"
CYTOSCAPE = KNOWLEDGE / "vendor" / "cytoscape.min.js"
OUTPUT = KNOWLEDGE / "graph.html"

CYTOSCAPE_MARKER = "/*@@CYTOSCAPE@@*/"
DATA_MARKER = "/*@@GRAPH_DATA@@*/null"

ID_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
SCHEME_RE = re.compile(r"^[a-z][a-z0-9+.-]*:", re.IGNORECASE)

NODE_REQUIRED = ("id", "label", "category", "type", "date", "summary")
NODE_ALLOWED = set(NODE_REQUIRED) | {
    "context", "action", "rationale", "outcome", "commands", "details", "refs", "tags",
}
MAX_LABEL = 40


def _valid_date(value: object) -> bool:
    if not isinstance(value, str):
        return False
    try:
        date.fromisoformat(value)
    except ValueError:
        return False
    return True


def validate(graph: dict) -> list[str]:
    """Return a list of human-readable problems; empty means the graph is valid."""
    errors: list[str] = []

    for key in ("meta", "categories", "types", "nodes", "edges"):
        if key not in graph:
            errors.append(f"missing top-level key '{key}'")
    if errors:
        return errors

    if not _valid_date(graph["meta"].get("updated")):
        errors.append("meta.updated must be a YYYY-MM-DD date")

    def unique_ids(items: list[dict], kind: str) -> set[str]:
        seen: set[str] = set()
        for item in items:
            item_id = item.get("id")
            if not isinstance(item_id, str) or not ID_RE.match(item_id):
                errors.append(f"{kind} id {item_id!r} must be lowercase kebab-case")
            elif item_id in seen:
                errors.append(f"duplicate {kind} id '{item_id}'")
            else:
                seen.add(item_id)
        return seen

    categories = unique_ids(graph["categories"], "category")
    types = unique_ids(graph["types"], "type")
    node_ids = unique_ids(graph["nodes"], "node")

    for cat in graph["categories"]:
        if not COLOR_RE.match(str(cat.get("color", ""))):
            errors.append(f"category '{cat.get('id')}' needs a #rrggbb color")

    for node in graph["nodes"]:
        nid = node.get("id", "?")
        for field in NODE_REQUIRED:
            if not node.get(field):
                errors.append(f"node '{nid}' is missing '{field}'")
        for field in set(node) - NODE_ALLOWED:
            errors.append(f"node '{nid}' has unknown field '{field}'")
        if node.get("category") not in categories:
            errors.append(f"node '{nid}' has unknown category '{node.get('category')}'")
        if node.get("type") not in types:
            errors.append(f"node '{nid}' has unknown type '{node.get('type')}'")
        if "date" in node and not _valid_date(node["date"]):
            errors.append(f"node '{nid}' date must be YYYY-MM-DD")
        if len(str(node.get("label", ""))) > MAX_LABEL:
            errors.append(f"node '{nid}' label is longer than {MAX_LABEL} characters")
        for ref in node.get("refs", []):
            url = str(ref.get("url", ""))
            if not ref.get("label") or not url:
                errors.append(f"node '{nid}' has a ref without label or url")
            elif SCHEME_RE.match(url) and not url.lower().startswith(("https://", "http://")):
                errors.append(f"node '{nid}' ref url {url!r} must be http(s) or a relative path")
        for list_field in ("commands", "details", "tags"):
            value = node.get(list_field, [])
            if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
                errors.append(f"node '{nid}' field '{list_field}' must be a list of strings")

    connected: set[str] = set()
    seen_edges: set[tuple[str, str, str]] = set()
    for i, edge in enumerate(graph["edges"]):
        src, tgt, rel = edge.get("source"), edge.get("target"), edge.get("relation")
        if src not in node_ids:
            errors.append(f"edge #{i} source '{src}' is not a node")
        if tgt not in node_ids:
            errors.append(f"edge #{i} target '{tgt}' is not a node")
        if not rel:
            errors.append(f"edge #{i} ({src} -> {tgt}) needs a relation")
        if src == tgt:
            errors.append(f"edge #{i} connects '{src}' to itself")
        key = (str(src), str(tgt), str(rel))
        if key in seen_edges:
            errors.append(f"duplicate edge {src} -[{rel}]-> {tgt}")
        seen_edges.add(key)
        connected.update((str(src), str(tgt)))

    for nid in sorted(node_ids - connected):
        errors.append(f"node '{nid}' has no connections; link it to related nodes")

    return errors


def render(graph: dict) -> str:
    template = TEMPLATE.read_text(encoding="utf-8")
    library = CYTOSCAPE.read_text(encoding="utf-8")
    for marker in (CYTOSCAPE_MARKER, DATA_MARKER):
        if template.count(marker) != 1:
            raise SystemExit(f"template must contain {marker} exactly once")
    # Escape "</" so data can never close the surrounding <script> element.
    data = json.dumps(graph, ensure_ascii=False, indent=1).replace("</", "<\\/")
    # Plain str.replace (not re.sub) so backslashes in the inputs are kept verbatim.
    return template.replace(CYTOSCAPE_MARKER, library).replace(DATA_MARKER, data)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="fail if graph.html is out of date")
    args = parser.parse_args()

    try:
        graph = json.loads(DATA.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        print(f"{DATA.relative_to(ROOT)}: invalid JSON: {exc}", file=sys.stderr)
        return 1

    errors = validate(graph)
    if errors:
        print(f"{DATA.relative_to(ROOT)}: {len(errors)} problem(s):", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    html = render(graph)
    summary = f"{len(graph['nodes'])} nodes, {len(graph['edges'])} edges"

    if args.check:
        current = OUTPUT.read_text(encoding="utf-8") if OUTPUT.exists() else ""
        if current != html:
            print(f"{OUTPUT.relative_to(ROOT)} is out of date; run scripts/build_knowledge_graph.py", file=sys.stderr)
            return 1
        print(f"OK: graph valid and up to date ({summary})")
        return 0

    OUTPUT.write_text(html, encoding="utf-8")
    print(f"Wrote {OUTPUT.relative_to(ROOT)} ({summary})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
