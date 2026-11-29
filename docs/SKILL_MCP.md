# Call a taught skill through local MCP

Use Browser Control and companion 0.3.13 or later. Start the MCP server using Node and the absolute path to `bridge/skill-mcp.mjs` in the extracted companion or source checkout. An MCP client that reads JSON configuration can use this entry.

```json
{
  "mcpServers": {
    "browser-control-skills": {
      "command": "node",
      "args": ["/absolute/path/to/browser-control/bridge/skill-mcp.mjs"]
    }
  }
}
```

1. Record a website lookup with one or more text inputs and one final button outside a form. Native selects and checkboxes can record fixed filters.
2. Open the recorded page. In **Settings → Skills**, choose **Use as local MCP tool** on the skill. Enter a tool name, the accessible name of an `output` or `role="status"` region, and one example value per field. Use a test example whose result is stable while the tool is enabled.
3. Select **Test and enable**. Browser Control checks that the region updates and includes the text inputs. Keep the tab and sidebar open, then connect or refresh your local MCP client. The input argument names are derived from the recorded field labels.
4. Call the tool with new input. Use **Disconnect** in the sidebar to revoke access.

A call to `lookup_dashboard({ customer: "Morgan" })` can return the following object.

```json
{ "result": "Morgan | In progress | compact", "revision": 1, "repaired": false }
```

The tool runs locally in the linked browser document. An ordinary call makes no Codex turn. If the final button is missing, Browser Control can send its old name and a bounded list of visible button names to Codex. It lets Codex pick one observed candidate, checks that the candidate reproduces the saved example, and verifies the output for the caller's input. Only then does it save a revision and return the caller's result. Inputs and result text stay out of the repair prompt. Keep a working Browser Control ChatGPT sign-in for repairs.

The first implementation handles renamed final buttons in user-approved single-page lookups. A changing result, inaccessible page, ambiguous button, or a replacement that fails verification leaves the saved revision in place. The latest valid revision is also used for manual replay. Revocation and navigation close the local session. The command exposes one session tool per enabled sidebar and uses the companion's authenticated loopback transport.

Use a results region that updates directly to the final answer. A page that echoes the new input before replacing old rows can pass the rendered-text check early. The check does not establish server-side freshness.

## Development check

```sh
npm run build
BROWSER_CONTROL_BENCH_SAMPLES=1 node scripts/benchmark-skill-replay.mjs --headless --verify-mcp
```

The check uses a disposable Chromium profile, the packaged sidebar, the native bridge, and a separate MCP stdio process. A scripted Codex App Server tests the model call and cancellation deterministically. It verifies the original call, one successful repair after a rename, reuse of the saved revision, rejection of an incorrect repair, and a late response after disconnect.
