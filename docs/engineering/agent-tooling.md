# Agent tooling for Forge Rivals Beta

This setup is designed for VS Code + Cline + Ollama. It does not require Codex, a paid coding-agent subscription, or changes to application runtime dependencies.

## Project-scoped instructions
- `AGENTS.md` contains the shared Forge Rivals safety rules. Cline reads root `AGENTS.md` automatically.
- `.agents/skills/forge-rivals-engineering/SKILL.md` is a reusable Agent Skill. Cline discovers skills in `.agents/skills/`.
- Graphify can build a local architecture graph from the checked-out repository.

## 1. Configure Cline with the local Ollama model

Install the Cline extension in VS Code (Extensions: `Ctrl+Shift+X`, search `Cline`). In Cline Settings choose provider `Ollama`, base URL `http://localhost:11434`, then select the model already installed in Ollama, for example `qwen2.5-coder:7b`.

Check Ollama first:

```powershell
ollama list
ollama serve
```

If Ollama is already running as a background service, `ollama serve` may report that the port is in use; that is not a reason to start a second server. Cline's local-model guide: https://github.com/cline/cline/blob/main/docs/running-models-locally/overview.mdx

## 2. Install Graphify

Run in PowerShell from the Forge Rivals repository root:

```powershell
# Skip this if uv is already installed
winget install astral-sh.uv
# Reopen PowerShell if uv is not on PATH
uv tool install graphifyy
graphify install --project
graphify .
```

Graphify's `--project` option installs the skill in the repository and detects the available agent. Review generated files and graph artifacts before committing them. Official instructions: https://github.com/Graphify-Labs/graphify

## 3. Install Matt Pocock Skills

```powershell
npx skills@latest add mattpocock/skills
```

Use the installer's project-scope option if offered. Keep only the TypeScript/engineering skills relevant to this repository. Cline supports project skills in `.agents/skills/` and `.cline/skills/`.

## 4. Superpowers and Ponytail

Do not use Codex-specific installation commands. Superpowers and Ponytail have host-specific adapters; install only an adapter explicitly documented for the coding agent you actually use. Cline can load compatible Agent Skills from the project skill directories, but a plugin's lifecycle hooks are not automatically portable.

Ponytail's documented adapters and install instructions: https://github.com/DietrichGebert/ponytail/blob/main/INSTALL.md

Superpowers upstream: https://github.com/obra/superpowers

## Safety and scope
- These tools provide instructions and analysis; they do not get permission to deploy, modify Production, reset Firebase Emulator data, or alter the canonical season.
- Keep Cline in approval mode for file edits and terminal commands. Review each diff and command.
- Do not trust third-party hooks or plugins without inspecting their source and permissions.
- Do not add developer tools to `package.json`; they are not application runtime dependencies.
- Never put API keys, Firebase service-account credentials, or other secrets in the repository.
- Verify each installation with a read-only task before allowing code changes.

## Agent Skills standard
https://github.com/agentskills/agentskills