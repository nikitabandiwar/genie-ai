# Knowledge Graph

An interactive map of everything done in genie-ai: decisions, problems, the fixes for them, changes,
rules and tools. Each item records what happened, what was done, why, and what it connects to.

## View it

Open `knowledge/graph.html` in any browser. It is a single self-contained file, so it works offline
and needs no server. From WSL:

```sh
explorer.exe "$(wslpath -w knowledge/graph.html)"
```

- **Click a node** to open its detail panel: the problem or situation, what was done, why, the outcome,
  commands, references and connected nodes (click a connection to jump to it).
- **Click a group's title** (the coloured box) to see every node in that knowledge group.
- **Click a group in the sidebar** to hide or show it; **search** matches labels, text, tags and commands.
- **Deep links:** `graph.html#solution-sox` opens a node; `graph.html#cat:vcs` opens a group.

## Structure

| File | Purpose |
| --- | --- |
| `graph.json` | Source of truth: categories, node types, nodes and edges. Edit this. |
| `graph.schema.json` | JSON Schema for `graph.json` (gives editor autocompletion and checks). |
| `viewer.template.html` | Viewer markup, styles and behaviour. |
| `vendor/cytoscape.min.js` | Cytoscape.js 3.30.4 (MIT), pinned and vendored. |
| `graph.html` | **Generated** viewer. Never edit by hand. |
| `../scripts/build_knowledge_graph.py` | Validates `graph.json` and writes `graph.html`. |

### Knowledge groups (categories)

`project` (Project & Architecture), `environment` (Environment & Tooling), `vcs` (Version Control &
Workflow), `governance` (Standards & Governance), `knowledge` (Knowledge Management). Add a category
when a new technical area appears, such as backend, frontend, data, infrastructure, security or testing.

### Node types

`project`, `context`, `problem`, `solution`, `decision`, `change`, `rule`, `artifact` (file or tool),
`pending`.

### Node fields

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Lowercase kebab-case, unique. |
| `label` | yes | Short name shown on the graph (≤ 40 chars). |
| `category`, `type` | yes | Ids from `categories` and `types`. |
| `date` | yes | `YYYY-MM-DD`. |
| `summary` | yes | One or two sentences. |
| `context` | | The situation or problem: what was happening. |
| `action` | | What was done. |
| `rationale` | | Why it was done this way. |
| `outcome` | | The result. |
| `commands`, `details`, `tags` | | Lists of strings. |
| `refs` | | `[{ "label", "url" }]`, where `url` is `https://…` or a path relative to `knowledge/`. |

Edges are `{ "source", "target", "relation" }`, with the relation written as a verb phrase
(`solves`, `caused`, `led to`, `contains`).

## Updating (required with every change)

1. Add or update nodes and edges in `graph.json` (a problem and its solution are separate nodes joined by
   `solves`; link the commit or PR in `refs`). Bump `meta.updated`.
2. Run `python3 scripts/build_knowledge_graph.py`. It fails on unknown ids, dangling edges, unconnected
   nodes, bad dates or unsafe links.
3. Commit `graph.json` and `graph.html` on the same branch as the change.

`python3 scripts/build_knowledge_graph.py --check` exits non-zero if `graph.html` is stale (CI and
pre-commit ready).
