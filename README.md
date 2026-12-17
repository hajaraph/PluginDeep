# PluginDeep 0.8.1

Independent chat for DeepAI Code in the VS Code / VSCodium activity bar under Windows. The panel communicates directly with the DeepAI API; DeepAI Code Desktop is not required and is never launched. No web tab opens at startup.

## Installation and Startup

1. Select the local `dist/plugin-deep-0.8.1.vsix` file under **Extensions → … → Install from VSIX…**. Published builds are available on the [releases page](https://github.com/hajaraph/PluginDeep/releases).
2. Open a trusted folder in a local Windows window, click **PluginDeep** in the activity bar, then **DeepAI direct**, and sign in (Google or Apple). Models are fetched automatically as soon as you are signed in.
3. Open a trusted folder in a local Windows window and click **PluginDeep** in the activity bar.

The panel detects the server or starts it without a window, with the profile `~/.deepai-code` or `T3CODE_HOME`. It finds the project for the workspace folder and resumes the remembered thread or the most recent active conversation. If the folder is new, the first message creates the project and the conversation. Opening alone sends no message and no code snippet.

## Direct DeepAI mode (no Desktop)

The **DeepAI direct** button opens browser sign-in and saves the account key in VS Code Secret Storage. **Chat direct** opens the model picker and streams replies. Reads run automatically. Writes, shell commands and MCP calls follow the permission level in the panel. Set `pluginDeep.agent.maxSteps` to limit tool calls per turn. The plugin saves conversations in Pi JSONL format under `~/.deepai-code/userdata/deepai/pi/deepai/sessions/` for both profiles.

## Permissions, sandbox and validation

All three approval levels have access to the virtual terminal. Reading project files and inspecting the project require no confirmation.

| Permission | Virtual commands and JavaScript | File edits | Host commands, project checks, browser, web search and MCP calls |
| --- | --- | --- | --- |
| Ask for approval (default) | Ask | Ask | Ask |
| Auto | Allow | Allow | Ask |
| Full access | Allow | Allow | Allow |

The default terminal (`run_command`) runs virtual Bash under `/project`, including on Windows. Try `grep -rn "shared/" src --include="*.ts" | grep "import"`. Tests in `sandbox_js` use QuickJS with `assert` and `console.log`. Unsupported virtual commands fail without an automatic host retry. The model can explicitly use `run_host_command` for installed programs such as Node.js and PowerShell. The step list identifies **Sandbox** and **Host** commands.

By default, file tools read and edit the real project. To restrict the model's tools to the in-memory copy, enable **+ → Sandbox only**. This independent lock also blocks host commands, project checks, browser tools and MCP in Full access. The previous sandbox setting keeps this lock enabled on upgrade. The previous Auto-accept edits setting maps to Auto.

The first virtual call copies up to 2,500 files (12 MiB total), prioritizing text files up to 1 MiB each before supported images up to 10 MiB each, excluding hidden paths, dependencies and common build outputs. Each thread has its own snapshot. It stays available during background work and across model switches. It does not mirror subsequent host changes. Use **Sandbox — Review virtual changes** or **Sandbox — Discard virtual changes** in the Command Palette. Disconnecting, reloading or discarding the copy drops virtual edits. The next virtual call takes a fresh snapshot. A timeout or interrupted command may require a reset.

This is an interpreter-based test environment with a 10-second execution limit per call. It does not provide OS-level isolation. Normal DeepAI requests, chat history and attachments still apply. Only use trusted projects and avoid sharing sensitive files.

Set `pluginDeep.validation.afterEdits` to false to disable automatic checks after real edits (up to three per turn).

For browser checks, install Python Playwright with `python -m pip install "playwright>=1.48"` and `python -m playwright install chromium`. The browser tool starts a temporary static or project development server, tests a local page and returns console events and a screenshot. Project scripts execute on the host. Vision models may receive the screenshot.

**Test model tool calling** uses a simulated file and up to two real API calls per selected model. No project file is required. Provider charges and rate limits apply.

## Web search

Models supporting tool calls can use `web_search` to find public documentation and current information. For example, ask “Search the web for the VS Code webview documentation and cite the official guide.” Expand the web search step to see the query, links and excerpts from up to five results.

PluginDeep sends the model's search terms to [Exa's hosted MCP service](https://exa.ai/mcp) on demand. It requires no API key or local MCP configuration. The request excludes chat history, project files and DeepAI account credentials. Review the search terms for sensitive information before approving. Full access sends searches without confirmation. Provider rate limits may apply.

Disable `pluginDeep.webSearch.enabled` in VS Code to remove this built-in tool. **Sandbox only** also prevents its use. Run the optional live search test by setting `PLUGINDEEP_WEB_TEST=1` before `npm test`.

## Project layout

- `src/extension.ts` is the VS Code activation entry point.
- `src/agent/` contains tool execution, MCP, skills, session history and task activity.
- `src/validation/` contains the sandbox, project checks, browser runner and model diagnostics.
- `src/deepai/` contains authentication, API requests and the model catalog.
- `src/config/` reads Desktop and PluginDeep settings.
- `src/shared/` contains file references, Markdown and shared helpers.
- `src/webview/draft.ts` defines the CodeMirror editor loaded by the chat webview.
- `media/` holds the webview and its static assets. `test/` mirrors the source areas.

TypeScript checks the extension and dependency declarations with `module: Preserve` and `moduleResolution: Bundler` because esbuild resolves the imports. esbuild produces a CommonJS extension and a separate ESM sandbox worker targeting Node 18. The build also copies the optional Python browser runner. The VS Code API types match the minimum supported editor version. The JavaScript tests use tsx to load the TypeScript modules.

Run npm run typecheck to check types, npm run compile to typecheck and create the runtime bundle, npm test to run the tests, or npm run package to build and package a VSIX in dist/.

### Live activity and models

The activity panel shows **Think** only when the provider streams text or a summary. Click a step header or use Enter or Space to toggle its details. File links still open files.

Hover over the context ring or focus it with the keyboard to see the last measured request and the model that processed it. The percentage uses the provider's total token count (input plus output) and the model's advertised context window. Cached input and reasoning tokens count once. The next request can differ after new messages, tool results or compaction. The ring stays hidden when usage or capacity is unknown.

When a tool needs your approval, review the action and its destination above the message field. Choose **Allow once** or **Deny**. Switching threads leaves the request pending in its original thread. Pausing that task cancels the request.

### Context compaction

The context tooltip shows the automatic threshold. Before each agent request, PluginDeep checks the latest measured usage plus an estimate for new tool results and instructions. With no reading, it estimates the pending request. Pi and DSH use the Desktop compaction settings in `~/.deepai-code/userdata/deepai/pi/deepai/settings.json`. By default, the threshold is 75% of the model window, capped at 320,000 tokens. The default recent history budget is 20,000 tokens.

Use `/compact` to summarize earlier exchanges before the threshold. During a task, the command waits for the current response and tool results. The latest user instruction and its attachments stay in the conversation alongside recent messages and complete tool groups. Older text and file references are summarized in successive blocks. Each block can consume Theos. The panel displays progress and the summary when it is ready. The gauge returns with the next measured request.

If a summary fails or is interrupted, PluginDeep retains the previous history. After a failure it displays a warning and skips further automatic attempts for that task. Use `/compact` to retry. The original entries stay in the local session log.

While the panel is visible, the header checks the DeepAI account balance about every 30 seconds. The signed change compares the last two readings and includes other activity on that account. Hover over the balance to see the time of the last reading. If a refresh fails, the last known amount is dimmed and the change disappears. An unknown balance appears as a dash.

On Windows, automatic shell selection uses an installed Bash or sh for recognizable Unix searches such as `grep -rn "shared/" src --include="*.ts" | grep "import"`. The plugin selects the shell before approval and runs the command once. An explicit shell selection takes precedence.

The model picker shows vision and reasoning support, context and output limits, and available prices. Use **Refresh models** to update it. PluginDeep requests the current catalog at startup and when you open the picker after six hours. It saves the last successful list per account in VS Code. If the service is unavailable, the panel warns you and displays that list. The first load needs a connection. If the provider removes your active model, select a replacement before sending another message.

### Instructions, skills and MCP

The plugin uses the DeepAI API directly. It honors the explicit `pi`, `dsh` or `deepseek` profile from the catalog. Without a profile, it selects DSH for `deepseek-v4.1-flash` and `deepseek-v4.1-flash-fast`, including variants with a four-digit date suffix. Other models use Pi. The profile directories are `~/.deepai-code/userdata/deepai/dsh` and `~/.deepai-code/userdata/deepai/pi/deepai`.

When DSH recognizes a French or English request for a project overview, it offers only `list_files`, `search`, `read_file` and available skills, even in Full access. Explicit requests for edits, commands or MCP use the usual permissions. DSH also recognizes server and tool names from the active MCP catalog. If DSH detects the same result three times within the last 12 calls, it stops calling tools and asks the model to answer from the evidence collected. For short results and errors, the arguments must also match.

The plugin reads `~/.agents/AGENTS.md` first, then the active profile's instructions, then project instructions from parent to child. Pi checks `AGENTS.override.md` before `AGENTS.md` in each directory. DSH starts at the repository root, or the workspace folder if there is no repository, and adds local instructions such as `AGENTS.local.md`. Both support `CLAUDE.md` as a fallback.

Both profiles discover skills in `~/.agents/skills`, the profile's `skills` folder and project `.agents/skills`. Pi also checks `.pi/skills`, `.claude/skills`, `~/.pi/agent/skills` and `~/.claude/skills`. DSH checks project and user `.dsh/skills`. Give each skill a YAML description in `SKILL.md`. Only metadata is sent by default. Pi can read the file and DSH can call `skill`. Use `/skill:name`, `/name` or `$name` to include the instructions in a message, including a message sent during a task. The expanded content is saved in the local conversation history.

MCP servers come from `~/.agents/mcp.json` and the active profile's `mcp.json`. In a trusted Pi project, `.pi/mcp.json` can override these definitions and start local commands. The plugin supports stdio and Streamable HTTP. In both profiles, `tool_search` searches visible tools by server name, tool name or keyword. Results include tools already available to the model and activate matching deferred tools. A server that failed to start is reported when you search for its name. DSH exposes tools directly by default. The plugin does not run Desktop's JavaScript codemode or its OAuth sign-in flow.

## Usage

- **New thread without history**, `/new`, and the **+** of the title bar keep your current permissions. PluginDeep uses DeepAI Desktop preferences for the model and its reasoning options. Project-specific values take precedence over global values.

- PluginDeep follows the VS Code or VSCodium language. A French interface activates French. Other languages use American English. Messages, files, and agent descriptions remain in their original language.
- The animated dots indicate the task is in progress. In the dropdown list, a ring marks the active step. The panel respects the reduction of animations of the editor and the system.
- The blue **■** button pauses the task and becomes **▶** to resume. DeepAI objectives use their native pause.
- For an ordinary task, **■** interrupts the generation of the current turn. **▶** sends a short continuation instruction in the same thread, which can consume quota. Already performed actions and the draft are preserved.
- Intermediate messages of the same task can be replayed while working. Once the response is finished, the panel groups them automatically with the steps. Click the counter to re-read them.
- Click **+** or select another conversation in history to work in parallel. A blue ring marks each running task. An amber ring means the task needs approval. Click the conversation to return to its progress or respond to the request. You can pause only the selected task. Each thread has its own queue and sandbox, but host edits affect the same project files.
- The trash can returns when the task finishes. Click it and then **✓** to delete the local thread. **×** or **Esc** cancels deletion. Closing the extension or signing out stops background tasks.
- Under your messages, click **Copy message** to copy the text and its mentions. **Modify from this message** returns to the previous restore point and puts the request back in the input box, with its mentions and image. This action removes the message and the following exchanges from the thread after confirmation. You can keep files or restore them if DeepAI allows and the opened files are saved. This action is unavailable during a task or with pending messages.
- You can switch models and reasoning effort during a task. The current response and its tool calls finish first. The next request uses the new profile, instructions, skills and MCP tools. The thread keeps its messages, file results, authors and permissions. Permission controls stay locked during execution.
- Type `@` then part of a path to choose a file or a folder of the open project. Folders come from the paths of the indexed files. Click a folder mention to find it in the explorer. The search covers the first 30,000 files returned by the editor. The panel excludes notably `.env` files, common secret keys, and Node dependencies.
- Select a file or folder from the `@` suggestions to insert a reference. The editor displays its name and keeps the path in the message. The model can read the referenced files with the tools available in the thread.
- Markdown formatting appears as you type, including headings, lists, emphasis, links and code. Sending and copying preserve the Markdown source. Shift+Enter adds a line break.
- Type `/` to filter Skills and provider commands. `/skills` lists Skills, `/model` lists models, and `/think` lists the available reflection levels. The **+** button in the input area also gives access to files, Skills, and MCP.
- Use **↑**, **↓**, **Enter**, or **Tab** to choose a suggestion and **Esc** to close. Check the draft before sending.
- Select a skill to insert its name in the draft. Use the Desktop setting `showSkillsInSlashMenu` to control menu visibility.
- After a task, a summary shows added and removed lines for each changed text file. **Sandbox** marks virtual changes. Click a file or **View changes** to open the read-only comparison. The panel keeps steps, reviews and snapshots in memory for active tasks and up to three recently completed background conversations. Older saved conversations reopen from their local logs.
- Choose **Side by side** or **Inline**. The left button hides the file list, the arrows move between blocks, and a file title folds its changes. Large patches over 3,500 lines or 600,000 characters appear as plain text.
- The review compares files before the first write or edit and at the end of the task. For host commands it takes a limited snapshot of eligible project files before the first approved command (up to 2,500 files, with a 12 MiB budget). Other edits made during that time may appear. Binary files, protected paths and files over 2 MiB are excluded. Changes made by external tools may go undetected.
- `/mcp` lists tools and resources from connected servers. Selecting a tool inserts its name into your draft.
- The menu **+ → Join selection** and the command **Join selection to chat** add an excerpt, its file name, and line numbers. Remove it with the cross if needed. The text and the selection are sent to the chosen provider at send time.
- Use **+ → Attach an image**, paste or drop one PNG, JPEG, WebP or GIF up to 10 MiB. You can send an image alone. Queued messages and instructions sent during a task keep their image. If you switch to a text-only model, select a vision model before sending a pending image.
- Each upload has a number within its thread. Vision models receive the image with the message and can use `view_attachment` to reopen it by number, including after compaction. The default is the latest user upload. Project files and browser captures stay separate. Uploads are stored in the local thread log and sent to the selected provider with the request. No workspace file or public URL is created.
- `read_file` reads these image formats and UTF-8 or BOM-marked UTF-16 text. For a long line, follow the returned `offset` and `column`. Image attachments and image results from project files are saved in the local conversation. Only vision models receive their pixels. Browser screenshots are available for the current task only.
- After sending, click the thumbnail in the message to enlarge it. Click again or press **Esc** to close. If DeepAI no longer finds the image, its name remains displayed.
- **Enter** sends the message and **Shift + Enter** inserts a line. The square interrupts the current task.
- During a task, **Enter** queues the message (**Queue**). **Ctrl + Enter** steers the active task (**Steer**) with its current settings. The trash can removes only the pending message. **… → Modify message** removes it from the queue and puts it back in the input box. It becomes a new message when you send it.
- When queueing is disabled, **Enter** steers the active task directly. Pending messages keep their position. To re-enable the queue, open **+ → Enable queue**.
- DeepAI keeps the ordinary queue. If a message changes permissions, PluginDeep keeps that message and the following ones in memory until the end of the turn, in the open thread. After an interruption, resuming the queue is manual. Closing or reconnecting the panel can lose these local messages.
- Markdown responses keep line breaks, task lists in read-only mode, quotes, and callouts like `> [!TIP]`. Large tables scroll horizontally. The button to the right of the model name copies the entire response in Markdown.
- Streaming responses format incomplete Markdown while the reply arrives. Image links in Markdown open on demand. Tool steps shimmer while preparing or running, including file writes and external tools. Reduced motion disables the effect.
- Links to titles navigate within the response. Project files recognized in the text and inline code display as your mentions, with their icon and name. Hovering reveals the full path. A click opens the file at the indicated line, for example line 42 for `./chat.js#L42`. HTTP and HTTPS URLs are clickable.
- Code blocks show their language or **Plain text**. Local syntax highlighting applies to the end of the response for recognized languages and blocks of at most 50,000 characters. Use the arrow to insert the block at the cursor in the project editor, or the two squares to copy. Without an active project editor, the arrow opens a document without a title.
- During work, the panel above the input shows the last action and reasoning effort. Click **Working** to expand the steps. Scrolling up pauses automatic scrolling until you return to the bottom. At the end, click the step count under your message to review the list.
- Expand a completed file read to see the returned text or open its image preview. Click the file link to open a project file in the editor.
- The permissions menu saves your choice in `~/.deepai-code/userdata/plugin-deep/settings.json`. This preference applies across projects and survives VS Code restarts. **Full access** allows commands and file changes without individual approval. Choose **Ask** to restore prompts. PluginDeep defaults to **Ask** if the saved mode is missing or invalid.
- When the provider awaits your agreement, click **Review**. Check the request in the editor window before choosing **Allow once** or **Deny**. For other requests, the panel proposes the official client.
- The duration appears above the final response once the task is finished. Expand **In progress** to see the active status. The reflection switches from **Tools** to **Waiting** when the last tool finishes and the response is awaited. After an interruption, **Resume message** fills the draft.

## Connection and Privacy

The local CLI emits an authorization reserved for one hour for reading and steering conversations. The extension host uses it to open the local thread. Credentials remain out of the chat view. PluginDeep remembers the port and the credentials of the project and the thread, without storing a token or a copy of the conversation contents.

**Online** indicates that the local server is connected. The provider account must also be active to generate a response. On a drop, use **... → Reconnect to local server**. The web client commands remain available on demand. The web link uses a one-time link valid for one minute. Do not share this link.

If Pi is unavailable, close the old local server instance and reopen the editor. PluginDeep uses the engine shipped with Desktop. After a failure, **Resume message** puts the last request back in the draft. Only a new send restarts the task.

Saving a Markdown file in VS Code refreshes the skill catalog on the next request. Saving `mcp.json` resets MCP connections. Reload the VS Code window to pick up external configuration changes.

**Disconnect the panel** closes its flow without stopping tasks or revoking other clients. Access is managed in **Settings → Connections** of DeepAI Code.

## Releases and Building the VSIX

Releases are built by the workflow [`.github/workflows/release.yml`](.github/workflows/release.yml): tests, VSIX packaging with `@vscode/vsce`, then publishing the GitHub Release with the VSIX attached (along with a `SHA256SUMS.txt`).

### Build the VSIX Locally

```bash
npm ci
npm test
npm run package
```

The `vscode:prepublish` hook checks types and builds the bundle before packaging. The output is `dist/plugin-deep-<version>.vsix`, using the version from `package.json`.

### Publish a New Version

1. Increment `version` in `package.json` and `package-lock.json`, then update the title and the download link at the top of this README.
2. Create the release notes in `.github/release/v<version>.md` (for example `.github/release/v0.7.40.md`), based on the template `.github/release/release.md`. This versioned file is published as-is as the GitHub Release notes; if it is missing, the workflow falls back on the template.
3. Commit, then create and push the matching tag: `git tag v<version> && git push origin v<version>`.
4. The workflow verifies that the tag matches exactly `version` in `package.json`, reruns `npm test`, builds the VSIX, and attaches it to the GitHub Release `v<version>`.

The workflow can also be run manually from the **Actions** tab (*Release VSIX → Run workflow*): without "publish release", it just builds the VSIX as a downloadable artifact.

## Compatibility and Tests

Tested with DeepAI Code 0.3.59 and VSCodium 1.143 under Windows, in an isolated profile. The host must have native WebSocket. The local protocol may evolve with Desktop. The loaded thread history is limited to the recent messages provided by the server.

Run `npm test` at the root. The tests use no paid model.

---

— Signature: Demondra
