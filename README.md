# Forge-Rivals — canonical local development world

> **Important:** older reset instructions in this file have been superseded. Do not run historical reset commands, import an old emulator export, or overwrite the canonical world as part of routine development.

## Canonical world

The current canonical development world is `CLEAN_S1_V1`, created in the local Firebase Emulator project `demo-forge-rivals`.

- Active season: Season 1
- Phase at creation: `REGULAR_SEASON`
- Season 1 start: `2026-11-09T15:00:00.000Z` (18:00 MSK)
- League structure: 15 groups/tables across four divisions
- League slots: 120
- Canonical league fixtures: 840
- Firebase Auth and Firestore are accessed through the local Emulator Suite for development and tests

The existing canonical-world backup/export is retained as the recovery point. Do not replace it or restore a different export without a fresh backup and explicit approval.

## Development safety rules

1. Work against the local Firebase Emulator project `demo-forge-rivals` for gameplay development and integration testing.
2. Do not connect development scripts to Firebase Production.
3. Do not reset, reseed, or import data into the canonical world during ordinary feature work.
4. Any future destructive world operation requires a new verified emulator export and explicit approval before execution.
5. Registration must claim an existing canonical league slot; it must not generate tables, slots, or fixtures.
6. Season transitions must use the guarded prepare → publish → activate lifecycle. Do not bypass the canonical archive, rollover-plan, or cleanup fences.

## GitHub Codespaces: cloud development (recommended)

The primary development environment is GitHub Codespaces. The repository includes a Dev Container that installs Node.js 22 and Java 21, installs root and Firebase Functions dependencies, then starts the game and the isolated Firebase Emulator Suite.

### Start a Codespace

1. Open the repository on GitHub and switch to `feature/beta-fresh-season-one`.
2. Select **Code → Codespaces → Create codespace on feature/beta-fresh-season-one**.
3. Wait for the Dev Container setup to finish. The game is served on port 9002; Codespaces forwards it as a private, authenticated URL. Open the forwarded **Forge-Rivals Beta** port to play from your phone or computer.
4. Open port 4000 for the Firebase Emulator UI.

### Emulator data persistence and canonical Season 1

The Codespace stores emulator state under `.firebase-codespaces-data/` in its persistent workspace. The directory is git-ignored and is never committed. On a subsequent start, the launcher imports it only when a valid `firebase-export-metadata.json` exists, and exports emulator state on exit.

**Important:** the canonical `CLEAN_S1_V1` backup is not present in the Git repository. A newly created Codespace therefore starts an EMPTY isolated emulator until the approved canonical export is restored into `.firebase-codespaces-data/`. Do not run any reset, bootstrap, seed, or season-generation script before that restore. The launcher never connects to the Beta hosted Firebase project or Production.

For a clean first setup, create the Codespace and then restore the already-approved `CLEAN_S1_V1` Firebase Emulator export into `.firebase-codespaces-data/` before starting gameplay. Keep that export outside Git and retain a separate backup copy.

### Services and access

- Game: forwarded port 9002 (private)
- Firebase Emulator UI: forwarded port 4000 (private)
- Auth Emulator: 9099
- Firestore Emulator: 8080
- Functions Emulator: 5001

The app and server-side Firebase clients are pinned to the disposable project ID `demo-forge-rivals`. No hosted Firebase credentials are required. Codespaces may stop when idle; the workspace and ignored emulator-data directory persist across normal stop/start. Rebuilds and deletion of a Codespace should be treated as data-risk events: export and retain a separate backup first.

## LAN development: play from a phone on the same Wi-Fi

The local development server and Firebase Emulator Suite can be reached from a phone on the same trusted home/private Wi-Fi network. This mode uses only the disposable local project `demo-forge-rivals`; it does not connect to Beta or Production Firebase.

### Install the local development environment on Windows

1. Open PowerShell in the cloned repository folder.
2. Run `npm run setup:local`. The setup script checks Node.js 22 LTS, npm and Java 21 (Firebase Emulator requirement); when `winget` is available it installs missing prerequisites, then installs root and Functions dependencies using the committed lockfiles. If Node/Java was just installed, reopen PowerShell and rerun the command so PATH refreshes.
3. The script creates `.env.local` from `.env.example` only if it does not already exist; it never overwrites existing local settings or adds cloud credentials.

### Start the game on Windows LAN

1. From the project root, run `npm run local:lan`.
3. The launcher opens separate emulator and Next.js terminal windows, pins server-side Firebase access to the local `demo-forge-rivals` emulator project, and prints available computer IPv4 addresses.
4. Connect the phone to the same Wi-Fi and open the printed `http://<COMPUTER-IP>:9002` address.

The launcher does not modify `.env.local`, install credentials, or run any reset/seed command.

The browser automatically uses the hostname in the page URL to connect to Auth Emulator on port 9099 and Firestore Emulator on port 8080. Server-side Firebase Admin continues to use loopback endpoints on the computer.

### Windows Firewall

If Windows Firewall prompts, allow Node.js/Firebase Emulator traffic on **Private networks only**. If no prompt appears, an administrator can add private-profile inbound TCP rules for ports 9002, 8080, 9099, 5001 and 4000. Do not expose these ports on Public networks or forward them from the router to the internet.

Both devices must be on the same LAN. Guest Wi-Fi client isolation can prevent the phone from reaching the computer. Temporarily disable a phone VPN if it routes local traffic away from Wi-Fi.

### Local endpoints

| Service | Computer loopback | Phone uses computer IP |
|---|---|---|
| Next.js game | `http://127.0.0.1:9002` | `http://<COMPUTER-IP>:9002` |
| Authentication | `127.0.0.1:9099` | `<COMPUTER-IP>:9099` |
| Firestore | `127.0.0.1:8080` | `<COMPUTER-IP>:8080` |
| Functions | `127.0.0.1:5001` | `<COMPUTER-IP>:5001` |
| Emulator UI | `http://127.0.0.1:4000` | `http://<COMPUTER-IP>:4000` |

The emulator listeners bind to `0.0.0.0` so LAN devices can reach them. Do not run this setup on an untrusted network. Keep the emulator project ID fixed at `demo-forge-rivals`.

**Data safety:** these commands do not reset, reseed, import, or export the canonical world. Keep the existing emulator backup untouched. Do not use `firebase emulators:exec` reset scripts against the canonical world.

## Scheduled server tasks

These schedules are defined in the Firebase Functions code. They become active only after an approved Functions deployment; CI does not deploy or activate them.

- Season orchestrator: every 5 minutes UTC
- Inactive-club retirement sweep: daily at 03:15 UTC
- Transfer-market and player-auction expiry: every 5 minutes UTC

Protected scheduled routes require the shared `CRON_SECRET`, stored in Firebase Secret Manager. Never commit the secret or service-account credentials.

## Beta validation baseline

- TypeScript check
- Core regression tests
- Full test suite
- Firebase Emulator registration transactions
- Production build

CI validation is not a deployment. The working branch and draft pull request must remain unmerged until explicitly approved.
