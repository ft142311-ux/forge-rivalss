# League Hub Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans or superpowers:subagent-driven-development to implement this plan task-by-task.

**Goal:** Give Forge-Rivals a dedicated League hub and remove only the home championship summary card.

**Architecture:** Add a small client hub with roster-style cards and thin alias pages that render existing league pages. Keep `/rankings`, `/matches`, `/events`, their APIs, and all game data paths unchanged.

**Tech Stack:** Next.js App Router, React/TSX, Tailwind, existing lucide/shadcn components, Node test runner.

**Spec:** `docs/superpowers/specs/2026-11-30-league-hub-design.md`

## Global Constraints

- Do not change Firestore schema, season-cycle logic, Pyramid Cup logic, or league APIs.
- Preserve direct access to existing `/roster`, `/rankings`, `/matches`, `/events`, and tournament routes.
- Remove only the home championship summary display.
- Reuse existing data sources; do not add duplicate league fetches.

## Review Focus

- Home menu no longer renders championship-summary copy or stats.
- League hub exposes all existing league destinations with mobile-safe cards.
- Alias routes reuse existing page implementations rather than duplicating business logic.
- Existing roster and league URLs remain available.
- TypeScript and static UI tests remain green.

### Task 1: League navigation contract

**Files:**
- Create: `tests/league-hub-ui.test.mjs`
- Create: `src/app/league/page.tsx`
- Create: `src/app/league/standings/page.tsx`
- Create: `src/app/league/matches/page.tsx`
- Create: `src/app/league/calendar/page.tsx`
- Modify: `src/app/page.tsx`

- [ ] Write tests for the hub links, aliases, and removal of the home summary copy.
- [ ] Run the focused test and observe the expected failure.
- [ ] Implement the hub, aliases, home card/nav changes, and summary removal.
- [ ] Run focused tests, typecheck, and core tests.
