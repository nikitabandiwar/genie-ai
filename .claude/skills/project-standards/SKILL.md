---
name: project-standards
description: Mandatory project rules for genie-ai. Read and follow before any code change, commit, push, branch or PR. Covers git workflow, commit message format, attribution and engineering standards. New rules from the user are appended here.
---

# genie-ai Project Standards

These rules are mandatory. They override default behaviour and any built-in attribution guidance.
When the user gives a new rule, append it to the **Rules Log** at the bottom (numbered, dated) and,
where it fits, fold it into the relevant section above.

## 1. Attribution
- Never put Claude's name, "Claude Code", "Co-Authored-By: Claude", "Generated with Claude Code",
  or any AI-tool attribution in commit messages, PR titles/descriptions, branch names, tags or code comments.

## 2. Branching
- Never commit feature work directly to `main`.
- Create a new branch for every feature, fix or change, from an up-to-date `main`.
- Branch names: `<type>/<short-kebab-description>`, e.g. `feat/user-auth`, `fix/token-refresh`,
  `chore/ci-setup`, `docs/architecture`, `refactor/api-client`, `test/payment-flow`.
- Merge to `main` through a pull request. Never force-push `main`.

## 3. Commit messages
Follow Conventional Commits. Every commit has a subject and a body.

```
<type>(<optional scope>): <imperative summary, <= 72 chars>

What: what the change / feature is.
Why: why it is needed; the problem or requirement it addresses.
Helps with: what it enables or improves (user, developer or system impact).
Notes: supporting information - design decisions, trade-offs, follow-ups,
       related issues/links, migration or testing notes.
```

- Types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
- Imperative mood ("add", not "added"); no trailing period in the subject; wrap the body at 72 chars.
- One logical change per commit. Never commit secrets, `.env` files, credentials or build artefacts.
- PR descriptions use the same What / Why / Helps with / Notes structure, plus how it was tested.

## 4. Engineering standards
- Use industry standards and best practices for the chosen language and framework.
- Consistent formatting and linting (configured formatter/linter, enforced in CI and pre-commit).
- Tests for new behaviour; keep the suite green before pushing.
- Secrets via environment variables or a secret manager; validate all external input.
- Small, focused modules; clear naming; document non-obvious decisions (README / ADRs).
- Pin dependencies; keep them minimal and up to date.

## 5. Knowledge graph
- Every change, decision, problem and fix (including environment and tooling issues) is recorded in
  `knowledge/graph.json`, in the right knowledge group, with context / action / rationale / outcome
  and refs to the commit or PR.
- Rebuild with `python3 scripts/build_knowledge_graph.py` and commit `graph.json` and `graph.html`
  on the same branch as the change. Never edit `graph.html` by hand.
- See `knowledge/README.md` for the schema and conventions.

## 6. Data changes
- Every dataset added to or changed in `dataset/` gets a new entry at the top of
  `dataset/data_history.md`: source (with checksum), contents, integrity checks, findings, and the
  trade-offs the data builds in.
- The commit message for a data change carries the same findings and trade-offs, in summary.
- Never edit source data in place without recording why in `data_history.md`.

## 7. Safety, deletion and secrets
- Never delete anything, on the computer or in this repo (files, folders, branches, tags, commits,
  remote resources, data), without the owner's explicit permission for that specific deletion.
  Ask first, name exactly what would be deleted, and wait for a yes.
- Never expose secrets: no keys, tokens, passwords or credentials in code, commits, logs, issues,
  PRs, screenshots, chat or external services. Use env vars or a secret manager, keep `.env` files
  git-ignored, and scan for leaks (gitleaks) before every commit and push.
- Build with security best practices by default: validate all input, least privilege, secure
  defaults, dependency scanning, and a security review before each release (see `docs/PLAN.md`).

## 8. Decision notes
- Keep `docs/DECISIONS.md` up to date while building: every notable decision gets an entry in its
  category (Architecture, Backend, Data, Security, AI agent, Frontend, Testing, Delivery) with
  **Decision**, **Why**, **How it is implemented** (with file paths), and **Alternatives rejected**.
- Mirror each decision as a node in the knowledge graph.

## Rules Log
1. (2026-12-26) Never use Claude's name or any AI attribution in commits, pushes or PRs.
2. (2026-12-26) Always create a branch for each new feature.
3. (2026-12-26) Commit messages must state what the feature/change is, why it exists, what it
   helps with, and supporting information.
4. (2026-12-26) Follow industry standards and best practices.
5. (2026-12-26) Maintain this file: append every new rule the user gives, and treat it as the standard.
6. (2026-12-26) Record every change, decision, problem and solution in the knowledge graph
   (`knowledge/`), grouped by technical category, and commit it with the change.
7. (2026-12-26) Record every dataset change, with its findings and trade-offs, in
   `dataset/data_history.md` and in the commit message.
8. (2026-12-26) Never delete anything on the computer or in this repo without the owner's explicit
   permission; never expose secrets; build everything with security best practices.
9. (2026-12-26) While building, keep decision notes grouped by category so the owner can revisit
   why each decision was taken and how it was implemented (`docs/DECISIONS.md` + knowledge graph).
