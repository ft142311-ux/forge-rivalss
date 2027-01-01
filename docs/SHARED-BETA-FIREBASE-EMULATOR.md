# Shared online Firebase Emulator for Forge Rivals Beta

Status: architecture proposal and deployment gate. This document does not authorize or perform a cloud deployment, Firebase reset, production change, or public exposure.

## Decision

Use one dedicated, always-on Linux VM for the closed Beta world. Run the existing Next.js application and Firebase Emulator Suite on the same VM. All testers connect over a private Tailscale network (tailnet). Do not expose emulator ports to the public internet and do not deploy this emulator-backed build to Vercel.

**Scope limitation:** Firebase explicitly describes the Emulator Suite as a development, evaluation, prototyping and CI tool, not a self-hosted Firebase replacement. This design is only a temporary, invitation-only QA sandbox for a small trusted tester cohort. It is not suitable for an open public beta, production user accounts, sensitive data, availability commitments or a launch backend. If the goal changes to public access or persistent real-user service, use a dedicated Firebase test project (or another supported hosted backend) instead of exposing Emulator Suite as a service. See the [Firebase Emulator Suite guidance](https://firebase.google.com/docs/emulator-suite).

This keeps browser SDK access compatible with the current emulator client, which derives the emulator hostname from `window.location.hostname`.

## Topology

- Testers' devices: Tailscale client, authenticated tailnet membership.
- Private DNS: stable MagicDNS name for the VM, e.g. `forge-rivals-beta`.
- Next.js app: port 9002, reachable only over tailnet.
- Firebase Auth Emulator: port 9099, reachable only over tailnet.
- Firestore Emulator: port 8080, reachable only over tailnet.
- Functions Emulator: port 5001, loopback-only in the current Windows launcher. If a browser flow later requires direct Functions Emulator access, expose it only after a dedicated ACL and firewall review.
- Emulator UI: port 4000, operator-only. Prefer bind to loopback; never grant testers access.
- Persistent volume: Firestore emulator export/import and operational data under a dedicated disk path.
- Admin SDK in the Next.js server process: `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080`, `FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099`, `GCLOUD_PROJECT=demo-forge-rivals`.

The browser opens the app through its MagicDNS hostname. Current `resolveFirebaseEmulatorHost(window.location.hostname)` then directs Auth and Firestore SDK traffic to that same tailnet hostname on ports 9099 and 8080. Do not use localhost in the browser config: on a tester's phone it means the phone itself.

## Network and access controls

1. Put the VM in a dedicated tailnet and require Tailscale identity/MFA for every tester.
2. Use Tailscale ACLs/grants to allow approved tester identities to reach only TCP 9002, 9099 and 8080 on this VM.
3. Restrict TCP 4000 to operator/admin identities only. Restrict SSH to named operators only.
4. Host firewall must default-deny inbound traffic. Permit these ports only on the Tailscale interface; deny them on public NICs.
5. Do not configure public port forwarding, public reverse-proxy routes, or a public Cloudflare Tunnel to emulator ports.
6. Do not expose Firebase Emulator UI publicly. Emulator Auth is a test identity service, not a production identity boundary.
7. Remove tester access promptly when a tester leaves. Keep the Beta test roster small and named.

If testers cannot install a private-network client, stop and design a separately reviewed authenticated gateway. Do not solve that convenience problem by publishing raw emulator ports.

## Environment isolation

Use a dedicated emulator-only deployment artifact with these values set at build and runtime:

```env
NEXT_PUBLIC_USE_FIREBASE_EMULATORS=true
NEXT_PUBLIC_FIREBASE_PROJECT_ID=demo-forge-rivals
GCLOUD_PROJECT=demo-forge-rivals
GCP_PROJECT=demo-forge-rivals
FIRESTORE_EMULATOR_HOST=127.0.0.1:8080
FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099
```

- `NEXT_PUBLIC_USE_FIREBASE_EMULATORS` is a Next.js public build-time setting. Build the VM artifact with it explicitly set to true; do not rely on a runtime-only change after build.
- The Admin SDK must use loopback emulator endpoints from the same VM.
- Do not provide production service-account credentials to this environment.
- Do not set `FIREBASE_ADMIN_USE_ADC=true`.
- Do not reuse the production or hosted Beta Firebase project ID.
- Add a startup fail-closed check: if emulator mode is not true, or project ID is not exactly `demo-forge-rivals`, the app must refuse to start.
- Do not run `firebase deploy` from this host.
- Keep the existing hosted Beta Firebase project intact and disconnected.

## Data lifecycle and backups

- Use a dedicated persistent volume, not an ephemeral container filesystem.
- Seed a clean test world only through a reviewed, idempotent seed command.
- Before any reset, export the current emulator state to a timestamped backup directory.
- After export, verify the export directory exists, is non-empty, and has a manifest/checksum.
- Keep at least one off-VM encrypted backup; test restore to a separate disposable emulator before relying on it.
- Schedule automatic daily backups and retain a short rolling window plus a pre-reset snapshot.
- Never mount a Production export or production credentials into this VM.
- Keep Auth users and Firestore exports paired; a Firestore-only backup is not a complete account recovery plan.

## Runtime operations

- Run app and emulators as non-root services/containers.
- Pin Node, Java, Firebase CLI and the exact application commit.
- Persist emulator data outside container layers.
- Add health checks for Auth, Firestore, app readiness, and disk capacity.
- Use restart policies with bounded restart loops and alert on repeated crashes.
- Serialize seed/reset/snapshot operations with a single maintenance lock.
- Pause match scheduler, season automation and all writers before snapshot/reset; resume only after verification.
- Log operational events without logging ID tokens, passwords, private keys or full user PII.

## Required acceptance gates

### A. Network isolation
- From a non-tailnet internet host, ports 9002, 9099, 8080, 5001 and 4000 are unreachable.
- From an approved tester tailnet device, app, Auth and Firestore are reachable.
- From a tester identity, Emulator UI port 4000 is unreachable.
- An unapproved tailnet identity cannot reach the VM.
- SSH is operator-only.

### B. Emulator routing and fail-closed behaviour
- Browser Auth and Firestore SDK requests target the VM MagicDNS hostname, not localhost and not Firebase cloud.
- Server Admin SDK targets 127.0.0.1 emulator endpoints.
- Project ID is exactly `demo-forge-rivals`.
- With emulator mode false, wrong project ID, or missing emulator endpoints, startup fails closed.
- Verify built JS contains the emulator flag and no hosted Beta Firebase configuration.

### C. Multi-user game acceptance
- Two independent tester accounts can register and create clubs.
- Both users observe the same league tables, fixtures and match results.
- A user cannot read another user's private profile or mutate server-authoritative game collections.
- Registration, match settlement, economy, market, friendly, trial, tournament and chat flows pass.
- Concurrent writes preserve the globally unique numeric-only Match ID namespace across all match types.

### D. World and reset acceptance
- Seed exactly 15 groups, 120 slots and 840 league fixtures.
- Verify Pyramid Cup generation and its 56 first-stage matches.
- Verify all match IDs are numeric-only, globally unique and greater than the pre-existing allocator high-water mark.
- Run the full Fresh Season 1 reset integration suite against a disposable emulator only.
- Verify unrelated Friendly, Trial, Scrimmage and Tournament fixtures survive reset and restore.
- Verify archive integrity, profile match history, numeric side effects and restore lease-loss behaviour.
- Run the existing CI suite on the exact deployed commit.

### E. Backup and recovery
- Take an export while writes are paused.
- Restore it into a separate disposable emulator.
- Verify Auth identities, player profiles, league data, match history, market data and allocator registry.
- Record restore duration and confirm the app can reconnect after emulator restart.

## Local-only Windows launch (no LAN or VPS)

For the user's current local-only testing plan, prefer the loopback launcher instead of the Shared Beta/Tailscale or LAN launchers:

```powershell
npm run local:emulator
```

This starts Firebase Emulator Suite using `firebase.json` (all emulator services bound to `127.0.0.1`) and Next.js bound to `127.0.0.1:9002`. It forces the disposable project ID `demo-forge-rivals`, checks that required ports are free, and persists Emulator exports under the Git-ignored `.local-emulator-data` directory. On subsequent starts it imports that directory only when the Firebase export manifest exists. Stop the Emulator with Ctrl+C and wait for export-on-exit before shutting down.

Open:
- Game: `http://127.0.0.1:9002`
- Emulator UI: `http://127.0.0.1:4000`

This launcher is intentionally local to the computer. It does not expose the app or Emulator to a phone, LAN, tailnet or public internet. Use it for local QA only. The existing `local:lan` and `shared-beta:start` commands are separate modes and are not needed for this workflow.

## Windows host launcher (first implementation)

The repository now includes a Windows PowerShell launcher for scheduled QA sessions:

- `npm run shared-beta:start` runs `scripts/start-shared-beta.ps1`.
- `firebase.shared-beta.json` binds Auth and Firestore to all interfaces so approved tailnet peers can reach them; Functions Emulator and Emulator UI are loopback-only.
- `scripts/run-shared-beta-emulators.ps1` starts the emulator under the isolated `demo-forge-rivals` project. On the first run it starts empty; on later runs it imports `.shared-beta-data` only when a Firebase export manifest exists. Graceful shutdown exports back to that directory.
- `scripts/run-shared-beta-app.ps1` builds Next.js with `NEXT_PUBLIC_USE_FIREBASE_EMULATORS=true` and starts the app on port 9002. It refuses to start the app if the build fails.
- Emulator state directories are ignored by Git and must never be committed.

Before a session:
1. Install and sign in to Tailscale on the host; invite only named testers to the private tailnet.
2. Configure Tailscale grants/ACLs so testers can reach only TCP 9002, 9099 and 8080 on the host. Functions Emulator port 5001 and Emulator UI port 4000 are loopback-only.
3. Configure Windows Defender Firewall to block public inbound access to ports 9002, 9099 and 8080. The launcher checks Tailscale presence but deliberately does not create or alter firewall rules.
4. Run `npm run shared-beta:start` and type the explicit confirmation token.
5. Verify the app, Auth and Firestore from a second approved tailnet device before inviting the cohort.

During shutdown, stop the Emulator process with Ctrl+C and wait for its export to complete before closing the terminal or powering off the host. A forced shutdown may lose writes since the last successful export. The launcher does not yet create a second off-device encrypted backup; that remains a rollout gate, not a claimed capability.

This launcher has not been executed on the user's computer. Its PowerShell syntax, port reachability, firewall rules, multi-user behavior and export/restore must be validated on the actual host before testers are invited.

## Windows offline backup procedure (first implementation)

The repository includes `scripts/backup-shared-beta.ps1` and the command `npm run shared-beta:backup -- -DestinationRoot "E:\\ForgeRivalsBackups"`.

1. End the test session and stop the Emulator with Ctrl+C.
2. Wait until export-on-exit completes and the Emulator terminal returns.
3. Choose a destination outside the repository, preferably an encrypted removable drive or a separately protected volume.
4. Run the backup command with that destination path.
5. The script refuses to run while Auth, Firestore, Functions or Emulator UI ports are still listening, requires `firebase-export-metadata.json`, creates a timestamped ZIP, verifies that the ZIP contains the export manifest, calculates SHA-256, and writes a JSON sidecar.
6. It retains the newest 10 verified ZIPs by default. Older ZIPs are deleted only after the new archive and hash have been verified.

Example:

```powershell
npm run shared-beta:backup -- -DestinationRoot "E:\\ForgeRivalsBackups"
```

Verify an existing archive and its checksum sidecar before any restore attempt:

```powershell
npm run shared-beta:verify-backup -- -ArchivePath "E:\\ForgeRivalsBackups\\forge-rivals-shared-beta-YYYYMMDD-HHMMSSZ.zip"
```

The verifier checks the sidecar identity, project ID, filename, SHA-256, ZIP readability, and embedded Firebase export manifest. It does not import data or modify any Emulator. A successful integrity check is not a restore drill.

This is an offline copy, not an automatic off-device/cloud backup. If the destination drive is connected to the same computer, theft, fire or disk failure can still destroy both copies. Keep the drive disconnected and stored separately between sessions. A restore drill into a separate disposable Emulator is still required before treating the backup as recoverable.

The backup script has been added to the repository but has not been executed on the user's Windows computer. Validate PowerShell behavior and perform a restore drill before relying on it. Do not copy these archives into hosted Beta or Production.

## Rollout sequence

1. Provision the VM and private tailnet; no app or Firebase data changes.
2. Configure firewall and verify public ports are closed before starting services.
3. Deploy a pinned emulator-only build with an empty disposable dataset.
4. Run network, routing and fail-closed checks.
5. Restore/seed a dedicated test world from a reviewed emulator export.
6. Run two-account acceptance and full game/season/reset tests.
7. Invite a small tester cohort and monitor stability.
8. Keep the hosted Beta Firebase project untouched until the shared emulator has passed acceptance and a separate migration/rollback decision is approved.

## Rollback

Stop the emulator-backed app and emulator services, revoke tailnet tester access, preserve the last export, and return the Beta URL to its previous hosted configuration only through a separately reviewed deployment. Never copy emulator data into Production.

## Current repository findings

- `firebase.json` binds emulators to `127.0.0.1`, appropriate for local development.
- `firebase.lan.json` binds Auth, Firestore, Functions and Emulator UI to `0.0.0.0`. It must not be used on a public host without a strict host firewall and tailnet-only ACLs. Prefer restricting the Emulator UI to loopback.
- `src/firebase/index.tsx` derives browser emulator host from the app hostname and uses ports 9099 and 8080.
- `src/lib/firebase-admin.ts` defaults Admin SDK emulator endpoints to loopback and uses `GCLOUD_PROJECT` in emulator mode.
- `src/firebase/config-resolver.ts` currently hardcodes the demo project ID and rejects invalid emulator hostnames.
- Existing `scripts/start-local-lan.ps1` is a local-LAN launcher, not a secure public-host deployment script.
- Existing local match scheduler validates loopback-only emulator endpoints. A remote deployment needs a separate service configuration, not a relaxation of the local scheduler's safety checks.

No deployment, reset, seed, Firebase cloud write, or Production operation is performed by this document.
