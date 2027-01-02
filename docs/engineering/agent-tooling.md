# Agent tooling for Forge Rivals Beta

This setup keeps project-specific instructions in the repository and installs optional tools into the local coding-agent environment. It does not change application dependencies or Firebase configuration.

## What is project-scoped
- AGENTS.md: safety rules and engineering conventions read by compatible coding agents.
- .agents/skills/forge-rivals-engineering/SKILL.md: reusable Forge Rivals workflow in the open Agent Skills format.
- Graphify: optional local codebase knowledge graph, generated from the checked-out repository.

## Local setup (Windows PowerShell)

Run from the Forge Rivals repository root on the Beta working copy:

```powershell
# 1. Install Graphify in an isolated Python tool environment
winget install astral-sh.uv
# Close/reopen PowerShell if uv is not on PATH
uv tool install graphifyy

# 2. Register Graphify as a project-scoped Codex skill
graphify install --project --platform codex

# 3. Install Matt Pocock's skills into this project.
# The installer is interactive: choose Codex and select only the engineering skills
# you want, including setup-matt-pocock-skills if offered.
npx skills@latest add mattpocock/skills

# 4. Verify project skill files and inspect the generated graph
Get-ChildItem .agents/skills -Recurse
graphify .
```

Do not run winget install if uv --version already works. Graphify's official PyPI package is graphifyy (two y's); the executable is graphify.

## Optional agent plugins

These are installed in the coding-agent environment, not as application dependencies:

### Superpowers
In the Codex app, open Plugins, search for Superpowers, and install the official plugin. Restart the coding session and verify its skills are visible.

### Ponytail
For Codex CLI, use the upstream marketplace flow:

```powershell
codex plugin marketplace add DietrichGebert/ponytail
codex plugin add ponytail@ponytail
```

Then open /hooks, inspect both lifecycle hooks, and explicitly trust them only if their contents and permissions are acceptable. Restart the session. Do not blindly trust hooks.

## Safety and scope
- These tools provide instructions and analysis; they do not get permission to deploy, modify Production, reset Firebase Emulator data, or alter the canonical season.
- Graphify may create local graph/cache artifacts. Review its output before committing generated files.
- Keep external skills pinned/reviewed before updates. Do not install duplicate versions of Matt Pocock skills through both a plugin and skills.sh.
- Do not add these tools to package.json; they are developer tooling, not runtime dependencies.
- Verify each installation with the relevant agent's plugin/skill listing and a small read-only task before using it for code changes.

## Upstream references
- Superpowers: https://github.com/obra/superpowers
- Matt Pocock Skills: https://github.com/mattpocock/skills
- Ponytail: https://github.com/DietrichGebert/ponytail
- Graphify: https://github.com/Graphify-Labs/graphify
- Agent Skills specification: https://github.com/agentskills/agentskills