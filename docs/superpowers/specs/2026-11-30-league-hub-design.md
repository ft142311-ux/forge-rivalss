# Forge-Rivals League Hub Design

## Intent

Make the home screen cleaner by removing only its championship summary card and give league features a dedicated `/league` hub that follows the existing `/roster` card navigation pattern.

## Scope

- Add `/league` as the parent hub.
- Keep existing `/rankings`, `/matches`, `/events`, and Pyramid Cup behavior and URLs intact.
- Add direct `/league/standings`, `/league/matches`, and `/league/calendar` entry routes that reuse those existing pages.
- Add a League card to the home menu and a League item to the home bottom navigation.
- Remove only the home championship-summary card; keep next-opponent data and all league data/API/game mechanics.

## Non-goals

No Firestore schema, season-cycle, Pyramid Cup, API, or existing league page behavior changes.

## Approach

Use a thin hub and route aliases instead of moving or duplicating existing pages. This preserves direct URLs and keeps each existing data loader as the single source for its section.

## UI decisions

The hub uses the same max width, header, back control, cards, icons, spacing, typography, active states, and responsive layout as `/roster`. Its sections are: standings (`/league/standings`), match center (`/league/matches`), calendar (`/league/calendar`), and the existing rankings hub (`/rankings`) for league pyramid/archive/Cup access.
