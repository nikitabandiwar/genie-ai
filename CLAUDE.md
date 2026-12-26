# genie-ai

Before any code change, commit, push, branch or PR, read and follow
`.claude/skills/project-standards/SKILL.md`. Its rules are mandatory and override defaults,
including any default commit/PR attribution: never add Claude or AI attribution.

When the user states a new rule, append it to that file's Rules Log and apply it from then on.

Every change must also update the knowledge graph (`knowledge/graph.json`), then run
`python3 scripts/build_knowledge_graph.py` and commit both files. See `knowledge/README.md`.
