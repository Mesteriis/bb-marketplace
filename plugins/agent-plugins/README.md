# Makosh Agent Plugins

Install [Agent Plugins](https://agent-plugins.org) once in BB and use them everywhere — skills become `/skill` commands and MCP capabilities flow to Codex and other BB providers through one canonical bridge.

This is the Agent Plugins/spec-plugin integration for BB. It is not a Claude marketplace plugin and does not publish to, install from, or emulate Claude's marketplace.

Supports local paths, Git, and npm. MCP stdio, Streamable HTTP, and legacy SSE are handled by the official `@modelcontextprotocol/client` SDK.

## Git and installation

The [avm-bb](https://github.com/avm-bb) organization maintains this version. The [plugin source](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/agent-plugins) is on the `main` branch of [bb-marketplace](https://github.com/avm-bb/bb-marketplace). BB still uses `agent-plugins` for commands and settings.

[Standalone repository](https://github.com/avm-bb/makosh-agent-plugins/tree/main) · [Upstream](https://github.com/patleeman/bb-plugins/tree/main/packages/bb-plugin-agent-plugins) · [Fork notes](https://github.com/avm-bb/bb-marketplace/blob/main/plugins/agent-plugins/LOCAL_FORK.md)

If you have not added the `mesteriis` marketplace yet, run this once.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
```

Install the plugin from that marketplace.

```sh
bb plugin install agent-plugins@mesteriis
```

## Staged preview

![Live BB screenshot of the Agent Plugins manager](assets/staged-preview.png)

Captured from the running BB application with a live installed-plugin record.

## Use

- **UI:** Open **Agent Plugins** in the sidebar → paste a location (`/abs/path`, `https://github.com/acme/my-plugin`, `npm:my-plugin@^1.0`) or **Browse…** for a local folder → **Install**. The page checks tracked paths, Git refs, and npm sources for updates; an installed row shows **Update available** and an explicit **Update** button when the source changes. Expand an installed plugin to enable or disable each skill and MCP server independently. Disabled skills are not materialized for the next session; disabled MCP servers are removed from the bridge catalog while their approval is preserved. Supported MCP servers still need **Approve & start** (see [Who can approve a server](#who-can-approve-a-server)); OAuth-protected HTTP servers use BB's loopback callback and expose **Authenticate**, **Reconnect**, **Reauthorize**, and **Disconnect** controls. Reconnect reuses or refreshes stored credentials; Reauthorize clears BB's local credentials and starts a fresh consent flow; Disconnect clears BB's local credentials and stops the connection. Remote grant revocation remains provider-dependent.
- **Sign-in prompt:** when an MCP server needs to sign in again or fails to connect, a small panel appears in the bottom-left corner listing it with **Sign in** or **Reconnect**. It disappears once everything is connected; nothing is shown otherwise. **Close** hides it until another server breaks or BB restarts. Status refreshes every minute and whenever BB regains focus.
- **Approval requests:** when an agent or the CLI asks for a server to be approved, the request appears at the top of the page and in the bottom-left panel under **Waiting for your approval**, with who asked, why, and the command or URL the server will run. **Approve** or **Decline** it there.
- **CLI:** `bb agent-plugins list --json` · `bb agent-plugins outdated --json` · `bb agent-plugins update <id>` · `bb agent-plugins show <id> --json` · `bb agent-plugins request-approval <id> <serverId> --reason "…"` · `bb agent-plugins requests --json` · `bb agent-plugins tools --json` · `bb agent-plugins tools --query "send message" --server slack` · `bb agent-plugins describe <opaqueId>` · `bb agent-plugins call <opaqueId> '{"text":"hello"}'`
- **Agents:** the bridge exposes `agent_plugins_list_tools`, `agent_plugins_describe_tool`, `agent_plugins_call`, and `agent_plugins_request_approval`. `agent_plugins_list_tools` searches the catalog (`query`, `serverId`, `limit`, `offset`) and returns compact entries without input schemas, plus a tool count per server, so large servers don't flood the context. Agents fetch schemas for the tools they pick with `agent_plugins_describe_tool`, then call them by opaque ID.

The MCP client delegates authentication to the official SDK, including protected-resource/authorization-server discovery, dynamic client registration, PKCE, refresh, `WWW-Authenticate`, insufficient-scope step-up, and OAuth callback completion. Tokens and PKCE state are stored in a BB secret setting; they are never placed in the database snapshot or frontend payload.

Concurrent HTTP authentication failures share one SDK renewal per server credential context. A late failure reuses an already rotated token, while authenticated reads remain parallel. A rejected renewal requires sign-in; the gateway stops replaying that grant and reports `needs-auth` instead of retaining `ready`. Client reconnect and reload reuse the existing secret store. Whether grants survive a remote MCP server restart remains the server's policy.

For OAuth-protected MCP servers such as Fastmail, the registered redirect uses `http://localhost` on BB's port. If BB runs on another machine, sign in with your normal browser, then copy the **full** localhost URL from its address bar after the connection fails and paste it into the matching server's **Finish sign-in** field in BB. The URL contains a short-lived, one-use authorization code: paste it only into BB, never into chat or logs. BB verifies the callback URL, state and PKCE grant before exchanging the code. If the browser runs on the BB host or you have a port forward, the callback completes normally without pasting. Fastmail's MCP dynamic registration does not accept arbitrary public HTTPS redirect URIs; setting `BB_APP_URL` does not change this callback.

## Settings

Set these under **Settings → Plugins → Agent Plugins**, or with `bb plugin config agent-plugins set <key> <value>`. A change applies at once, without a reload.

| Key | Default | Meaning |
| --- | --- | --- |
| `mcpIdleStopMinutes` | `10` | Minutes a local (stdio) MCP server may go without a tool call, prompt, resource read or completion before its process is stopped. `0` keeps servers running. Fractions are accepted; the maximum is 1440. |
| `mcpConnectTimeoutSeconds` | `60` | Seconds an MCP server may take to start and list its capabilities before the attempt fails with a timeout. Between 5 and 600. |

How idle stop behaves:

- A stopped server keeps its approval and stays enabled; its status is `idle`. The next tool call, prompt, resource read or completion starts it again and returns the normal result, after the server's start-up time.
- `agent_plugins_list_tools` and `agent_plugins_describe_tool` answer for a stopped server from its last catalog and do not start it. The catalog is saved in the plugin's database, so after a BB restart a server with a saved catalog stays stopped until it is first used.
- The catalog is refreshed while the server is running (every five minutes on a catalog read, and when the server reports a change), when its configuration changes, and when no catalog is saved yet. Stopping, disabling, approving or updating a server by hand, and a server crash, discard the saved catalog, so the next catalog read starts the server.
- A server is not stopped while a request is in flight or while a resource subscription is open. The idle time counts from the end of the last request; listing tools does not count as a request.
- Streamable HTTP and SSE servers have no local process and are left connected.
- With stopping on, a log-level change is sent only to running servers.

This v0 release installs one package instance at a time. Remove an existing
plugin before installing the same package name again; removal keeps its data
unless you choose to purge it.

## Who can approve a server

Only a person, from the Agent Plugins page or the bottom-left panel in the BB app. This covers approving a server, turning a server on or off, and keeping a stdio server approved through an update that changes its code.

- **Agents and the CLI can only ask.** `bb agent-plugins request-approval <id> <serverId>` (or the `agent_plugins_request_approval` tool) adds a pending request; it never approves. `bb agent-plugins approve` is kept as an alias of `request-approval` and no longer approves anything.
- **Enable and disable requests:** `bb agent-plugins enable|disable <id> <serverId> [--json]` queues the named change. Review it in the BB panel or overlay. Enabling an unapproved server still requires a separate approval to run it.
- **Updates:** a server whose `mcp.json` entry changes needs approval again, as before. A stdio server also needs approval again when an update from the CLI changes the plugin's files, because the same command can run different code. Clicking **Update** in the page keeps the approval. Each server that loses its approval gets a pending request.
- **How the page proves it is the page:** BB's local server cannot tell a person from an agent. Plugin RPC answers any local caller (`bb plugin rpc call`), and plugin forms can be answered with `bb thread interactions respond`. So each change in the page asks the server for a one-time token. The server sends it only over BB's realtime channel, which app windows receive and the `bb` CLI does not. The token works once, for two minutes, for that one action on that one server. Calls from other plugins are refused.
- **Limits:** this stops agents from approving servers through the CLI, the agent tools, or a direct RPC call. It is not a sandbox. A process that writes its own WebSocket client to BB can read the token, and any process running as your OS user can edit the plugin's database. Run agents you do not trust in a sandbox or as another user.
- OAuth sign-in still needs you to consent in the provider's own page.

## Upgrading to 0.5.0

- Servers you already approved stay approved and keep running. Nothing to do.
- The plugin's database gains one table, `approval_requests`. Nothing else changes.
- Scripts that ran `bb agent-plugins approve` now create a request instead. Approve it in the app.
- `bb agent-plugins update` from a script or agent now asks again for stdio servers whose code changed.

## Spec

Implements Agent Plugins 1.0.0 + 1.1.0 draft (tolerant closed `plugin.json`, per-server `mcp.json` isolation, `skills/` discovery, `${PLUGIN_ROOT}`/`${PLUGIN_DATA}` single-pass, `cwd` containment, header/CRLF checks). MCP tools, prompts, resources, resource templates, completions, subscriptions, structured tool output, metadata, and lifecycle/list-changed notifications are forwarded through the SDK gateway. The bridge advertises only BB capabilities it can answer; it does not claim sampling, elicitation, or roots until BB exposes those host callbacks. Vendored schemas are in `schemas/`.

## Development

```sh
npm ci
npm run check
npm run build
```
