# SuperAgent for DeepSeek Harness

**SuperAgent Router** dispatches report tickets from a native DSH conversation, relays Worker questions in that conversation and routes explicit replies back to the same ticket. The **SuperAgent** sidebar opens three read-only tabs: **Task board** for status columns, **Ticket list** for search, filters and previews, and **Run routing** for observed Router and Worker activity. There is no workbench ticket form or browser mutation API.

## Use

1. Register an ordinary DSH workspace. Open **SuperAgent → Router chat**, then select the target workspace. The button opens the one persistent native Router conversation for this profile.
2. Complete the prefilled `SA-REPORT <workspaceId> -- ` draft with an explicit text report request and send it yourself in the native chat. An existing draft is never replaced; in that case copy the prefix from the workbench. A host-confirmed dispatch notice is evidence that a ticket was registered.
3. Open **Task board** to scan tickets, **Ticket list** to search and preview, or **Run routing** for two-role history. For a waiting question, use **Reply in DSH chat** to prepare its exact `SA-ANSWER` prefix in the originating native conversation, add the answer, and send it yourself. Pre-0.5.0 conversations can finish only their original tickets; they cannot admit new ones.
4. After delivery, read the candidate on the board. A draft is not an approval; acceptance, explicit stop, and retry are not exposed through the browser or Router. Historical decisions remain readable.

## Scope

- Report-only; Router receives an explicit user request and does not monitor external sources or ordinary conversations. The Router has one profile-owned conversation and a private anchor workspace for the native composer. Its anchor is not a ticket target. The exact owner message selects the registered target workspace; model-provided titles do not grant authorization.
- The Worker is a separate top-level native DSH Session, stays bound to its ticket, uses the configured default model, and has no tools. Neither workspace file access nor commands are needed. No GitHub, browser automation, external event monitor, change publication or remote Worker.
- Single host/profile; the strict RPC exposes the ticket list and a bounded metadata-only timeline to the exact DSH browser Peer. Only observed live turns animate; historical traces may be incomplete. The browser Peer is not a human identity or a general multi-user authorization system. Keep DSH launch URLs private. Do not interpret report submission as a verified result.

## Build and verify

```sh
npm ci --ignore-scripts
npm run build
npm test
npm pack
```

Set `DSH_INSTALL_DIR` to the installed `@deepseek-ai/dsh` package directory to include actual DSH integration tests. The target is DSH `0.2.2-rc.5` and Node.js 24. Tests use isolated state and deterministic providers, not production credentials. Build before linking or packing. Install the local bundle in the intended DSH profile only; if installation requires restarting, refresh the same DSH Web instance after the restart.

The plugin reuses native Cordis/Typert, DSH Agent/Session and persistence, the preset and tool registry, and native Client slots and theme tokens. SQLite records tickets, receipts and claims. See [third-party notices](THIRD-PARTY-NOTICES.md) for attribution.
