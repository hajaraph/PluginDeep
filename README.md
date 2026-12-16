# PluginDeep 0.7.56

Independent chat for DeepAI Code in the VS Code / VSCodium activity bar under Windows. The panel communicates directly with the DeepAI API; DeepAI Code Desktop is not required and is never launched. No web tab opens at startup.

## Installation and Startup

1. Select the local `dist/plugin-deep-0.7.56.vsix` file under **Extensions → … → Install from VSIX…**. Published builds are available on the [releases page](https://github.com/hajaraph/PluginDeep/releases).
2. Open a trusted folder in a local Windows window, click **PluginDeep** in the activity bar, then **DeepAI direct**, and sign in (Google or Apple). Models are fetched automatically as soon as you are signed in.
3. Open a trusted folder in a local Windows window and click **PluginDeep** in the activity bar.

The panel detects the server or starts it without a window, with the profile `~/.deepai-code` or `T3CODE_HOME`. It finds the project for the workspace folder and resumes the remembered thread or the most recent active conversation. If the folder is new, the first message creates the project and the conversation. Opening alone sends no message and no code snippet.

## Direct DeepAI mode (no Desktop)

The **DeepAI direct** button opens browser sign-in and saves the account key in VS Code Secret Storage. **Chat direct** opens the model picker and streams replies. Reads run automatically. Writes, shell commands and MCP calls follow the permission level in the panel. Set `pluginDeep.agent.maxSteps` to limit tool calls per turn. The plugin saves conversations in Pi JSONL format under `~/.deepai-code/userdata/deepai/pi/deepai/sessions/` for both profiles.

## Project layout

- `src/extension.js` is the VS Code activation entry point.
- `src/agent/` contains tool execution, MCP, skills, session history and task activity.
- `src/deepai/` contains authentication, API requests and the model catalog.
- `src/config/` reads Desktop and PluginDeep settings.
- `src/shared/` contains file references, Markdown and shared helpers.
- `media/` holds the webview and its static assets. `test/` mirrors the source areas.

This project uses CommonJS JavaScript and Node's built-in test runner. The repository does not record why TypeScript was not chosen. JavaScript let VS Code load the extension without a type-compilation step when the project began. The current esbuild step bundles dependencies for distribution; it does not add type checking. TypeScript could now catch mistakes in VS Code API calls and shared session data. A migration should include @types/vscode, a separate tsc --noEmit check, and an explicit build output. The current source remains JavaScript while the runtime bundle stays compatible with VS Code.

Run npm run compile to create the runtime bundle, npm test to run the tests, or npm run package to build and package a VSIX in dist/.

### Live activity and models

The activity panel shows **Think** in order alongside tool calls. Expand it to review earlier steps. Scrolling up pauses automatic scrolling until you return to the bottom. Think starts when a reasoning level is requested or the provider signals reasoning. The elapsed time includes the wait for the first answer or tool call. Token counts and short summaries appear when the provider supplies them.

The model picker shows vision and reasoning support, context and output limits, and available prices. Use **Refresh models** to update it. PluginDeep requests the current catalog at startup and when you open the picker after six hours. It saves the last successful list per account in VS Code. If the service is unavailable, the panel warns you and displays that list. The first load needs a connection. If the provider removes your active model, select a replacement before sending another message.

### Instructions, skills and MCP

The plugin uses the DeepAI API directly. It selects the DSH profile for models marked `harness: "deepseek"` and for `deepseek-v4.1-flash` and `deepseek-v4.1-flash-fast`. Other models use Pi. The profile directories are `~/.deepai-code/userdata/deepai/dsh` and `~/.deepai-code/userdata/deepai/pi/deepai`.

The plugin reads `~/.agents/AGENTS.md` first, then the active profile's instructions, then project instructions from parent to child. Pi checks `AGENTS.override.md` before `AGENTS.md` in each directory. DSH starts at the repository root, or the workspace folder if there is no repository, and adds local instructions such as `AGENTS.local.md`. Both support `CLAUDE.md` as a fallback.

Both profiles discover skills in `~/.agents/skills`, the profile's `skills` folder and project `.agents/skills`. Pi also checks `.pi/skills`, `.claude/skills`, `~/.pi/agent/skills` and `~/.claude/skills`. DSH checks project and user `.dsh/skills`. Give each skill a YAML description in `SKILL.md`. Only metadata is sent by default. Pi can read the file and DSH can call `skill`. Use `/skill:name`, `/name` or `$name` to include the instructions in a message, including a message sent during a task. The expanded content is saved in the local conversation history.

MCP servers come from `~/.agents/mcp.json` and the active profile's `mcp.json`. In a trusted Pi project, `.pi/mcp.json` can override these definitions and start local commands. The plugin supports stdio and Streamable HTTP. Pi uses `tool_search` to load deferred tools, including servers configured for codemode. DSH exposes tools directly by default. The plugin does not run Desktop's JavaScript codemode or its OAuth sign-in flow.

## Usage

- **New thread without history**, `/new`, and the **+** of the title bar use the model, its reflection options, and permissions defined in DeepAI Desktop. Project-specific values take precedence over global values. If DeepAI provides no setting, PluginDeep takes the compatible choices from the previous thread or folder. A manual choice remains prioritized in the draft. The provider can always use its tools. A read via `thread_read` appears under **Reviewed history**.

- PluginDeep follows the VS Code or VSCodium language. A French interface activates French. Other languages use American English. Messages, files, and agent descriptions remain in their original language.
- The animated dots indicate the task is in progress. In the dropdown list, a ring marks the active step. The panel respects the reduction of animations of the editor and the system.
- The blue **■** button pauses the task and becomes **▶** to resume. DeepAI objectives use their native pause.
- For an ordinary task, **■** interrupts the generation of the current turn. **▶** sends a short continuation instruction in the same thread, which can consume quota. Already performed actions and the draft are preserved.
- Intermediate messages of the same task can be replayed while working. Once the response is finished, the panel groups them automatically with the steps. Click the counter to re-read them.
- Change projects with the folder button. The clock and the title open the project conversations. Click the trash can, then **✓**, to delete the thread in DeepAI and its local differences permanently. **×** or **Esc** cancels the request. The trash can is disabled while working on the thread. The **+** button prepares a new thread.
- Under your messages, click **Copy message** to copy the text and its mentions. **Modify from this message** returns to the previous restore point and puts the request back in the input box, with its mentions and image. This action removes the message and the following exchanges from the thread after confirmation. You can keep files or restore them if DeepAI allows and the opened files are saved. This action is unavailable during a task or with pending messages.
- Choose the model, reflection, and permissions for the next message, even during a task. The panel **In progress** keeps the settings of the active task. The change applies when the next message is sent.
- Type `@` then part of a path to choose a file or a folder of the open project. Folders come from the paths of the indexed files. Click a folder mention to find it in the explorer. The search covers the first 30,000 files returned by the editor. The panel excludes notably `.env` files, common secret keys, and Node dependencies.
- A mention like `@rpc.js` becomes a Markdown link with an absolute path such as `D:/PluginDeep/rpc.js`. The label shows the file name and hovering reveals its Windows path. The plugin adds neither file content nor a read instruction. The model chooses which tools to use based on the thread permissions.
- For a request with file mentions only, PluginDeep prepares the local review of the mentioned files. The starting copies remain local.
- Type `/` to filter Skills and provider commands. `/skills` lists Skills, `/model` lists models, and `/think` lists the available reflection levels. The **+** button in the input area also gives access to files, Skills, and MCP.
- Use **↑**, **↓**, **Enter**, or **Tab** to choose a suggestion and **Esc** to close. Check the draft before sending.
- Select a skill to insert its name in the draft. Use the Desktop setting `showSkillsInSlashMenu` to control menu visibility.
- Under each response, the summary groups the files modified by DeepAI. Counters use the DeepAI overview or, failing that, the available operations. Click a file to open it, or **View changes** to inspect the available differences in read-only mode.
- In **PluginDeep · Modifications**, show code **side by side** or **inline**. The left button hides the file list. Arrows move through blocks and a click on a title folds the file. Unchanged lines absent from the patch are indicated by count. Unrecognized differences or those exceeding 3,500 lines or 600,000 characters remain viewable as plain text.
- Without Git, at each send, the panel keeps in memory a starting copy of the admissible source files and text files of the trusted project open in the editor (1,000 candidates, 512 KiB per file, 12 MiB in total). Only modifications signaled by DeepAI during thread monitoring are used to compute differences. The local workspace state preserves recent differences, which may contain code, within the limit of 200 entries and 2 MiB. Missing versions of old exchanges are not reconstructed.
- **Cancel** asks for confirmation and applies only to the last response with a usable restore point or a full local comparison. The panel checks content before and after each text modification. Creations, deletions, renames, or touched files prevent canceling the batch. The result remains in the editors to save.
- `/mcp` lists tools and resources from connected servers. Selecting a tool inserts its name into your draft.
- The menu **+ → Join selection** and the command **Join selection to chat** add an excerpt, its file name, and line numbers. Remove it with the cross if needed. The text and the selection are sent to the chosen provider at send time.
- **Ctrl + V** joins a PNG, JPEG, WebP, or GIF image of at most 10 MiB. The plugin adds to the message a direct read instruction, visible on hover of the thumbnail and in Desktop. This instruction does not block the tools. The model must accept the images. Click the thumbnail before sending to remove it.
- After sending, click the thumbnail in the message to enlarge it. Click again or press **Esc** to close. If DeepAI no longer finds the image, its name remains displayed.
- **Enter** sends the message and **Shift + Enter** inserts a line. The square interrupts the current task.
- During a task, **Enter** queues the message (**Queue**). **Ctrl + Enter** steers the active task (**Steer**) with its current settings. The trash can removes only the pending message. **… → Modify message** removes it from the queue and puts it back in the input box. It becomes a new message when you send it.
- When queueing is disabled, **Enter** steers the active task directly. Pending messages keep their position. To re-enable the queue, open **+ → Enable queue**.
- DeepAI keeps the ordinary queue. If a message changes permissions, PluginDeep keeps that message and the following ones in memory until the end of the turn, in the open thread. After an interruption, resuming the queue is manual. Closing or reconnecting the panel can lose these local messages.
- Markdown responses keep line breaks, task lists in read-only mode, quotes, and callouts like `> [!TIP]`. Large tables scroll horizontally. The button to the right of the model name copies the entire response in Markdown.
- Links to titles navigate within the response. Project files recognized in the text and inline code display as your mentions, with their icon and name. Hovering reveals the full path. A click opens the file at the indicated line, for example line 42 for `./chat.js#L42`. HTTP and HTTPS URLs are clickable.
- Code blocks show their language or **Plain text**. Local syntax highlighting applies to the end of the response for recognized languages and blocks of at most 50,000 characters. Use the arrow to insert the block at the cursor in the project editor, or the two squares to copy. Without an active project editor, the arrow opens a document without a title.
- During work, the panel above the input shows the last action and the reflection level. Click **In progress** to expand the steps. The list follows each new tool. Icons distinguish notably reads, modifications, searches, and commands. The chevron to the right of an action shows its details. At the end, click the step count under your message to get the tracking.
- The reflection animates each active tool and stays on the last line while waiting for the response. Expand a finished read (`Read` or `read_file`) to see the text returned by DeepAI, within the limit of 65,536 characters. If the result is missing from the history, the plugin asks DeepAI for it without re-reading the file from disk. If the result remains unavailable, the arguments remain displayed.
- The **shield** and `/permissions` open the permissions. If Desktop defines **Full access** by default and the provider supports it, new threads authorize commands, file modifications, and network access without individual validation. To restore validation, choose **Ask**. Existing threads keep their settings.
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
node --test
npx --yes @vscode/vsce@3 package
```

The generated file takes the version from `package.json`: `plugin-deep-<version>.vsix`.

### Publish a New Version

1. Increment `version` in `package.json` and `package-lock.json`, then update the title and the download link at the top of this README.
2. Create the release notes in `.github/release/v<version>.md` (for example `.github/release/v0.7.40.md`), based on the template `.github/release/release.md`. This versioned file is published as-is as the GitHub Release notes; if it is missing, the workflow falls back on the template.
3. Commit, then create and push the matching tag: `git tag v<version> && git push origin v<version>`.
4. The workflow verifies that the tag matches exactly `version` in `package.json`, reruns `node --test`, builds the VSIX, and attaches it to the GitHub Release `v<version>`.

The workflow can also be run manually from the **Actions** tab (*Release VSIX → Run workflow*): without "publish release", it just builds the VSIX as a downloadable artifact.

## Compatibility and Tests

Tested with DeepAI Code 0.3.59 and VSCodium 1.143 under Windows, in an isolated profile. The host must have native WebSocket. The local protocol may evolve with Desktop. The loaded thread history is limited to the recent messages provided by the server.

Run `node --test` at the root. The tests use no paid model.

---

— Signature: DeepAI Code (coding assistant)
