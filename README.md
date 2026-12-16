# PluginDeep 0.7.54

Independent chat for DeepAI Code in the VS Code / VSCodium activity bar under Windows. The panel communicates directly with the DeepAI API; DeepAI Code Desktop is not required and is never launched. No web tab opens at startup.

## Installation and Startup

1. Download `plugin-deep-0.7.54.vsix` from the [releases page](https://github.com/hajaraph/PluginDeep/releases) (release `v0.7.54`), then, in **Extensions → … → Install from VSIX…**, select the downloaded file.
2. Open a trusted folder in a local Windows window, click **PluginDeep** in the activity bar, then **DeepAI direct**, and sign in (Google or Apple). Models are fetched automatically as soon as you are signed in.
3. Open a trusted folder in a local Windows window and click **PluginDeep** in the activity bar.

The panel detects the server or starts it without a window, with the profile `~/.deepai-code` or `T3CODE_HOME`. It finds the project for the workspace folder and resumes the remembered thread or the most recent active conversation. If the folder is new, the first message creates the project and the conversation. Opening alone sends no message and no code snippet.

## Direct DeepAI mode (no Desktop)

The **DeepAI direct** button in the panel header signs you in to DeepAI in your browser (Google or Apple) and stores the account key in VS Code Secret Storage, without launching DeepAI Code Desktop. Once signed in, the button becomes **Chat direct**: it opens a direct chat that lists the DeepAI models with their per-model Think (reasoning effort) levels and streams the model's reply. The direct chat is an agent: the model can read, edit, write and search workspace files and run commands (outputs capped for tokens), tool steps per message are unlimited by default (cap them with the `pluginDeep.agent.maxSteps` setting). Reads run automatically; writes and commands follow the permission level in the panel (approval prompt, auto-accept edits, or full access). Conversations are stored as native pi sessions under `~/.deepai-code/userdata/deepai/pi/deepai/sessions/<project>/`, like DeepAI Code Desktop's own pi history, and restored when the panel opens; Desktop model favorites come first and skills (`~/.agents/skills`, project `.pi/skills`) load automatically in the `/` menu. A mentioned skill (`/name` or `$name` anywhere in the message, including messages steered mid-task) has its `SKILL.md` injected into the request; `AGENTS.md` instructions from `~/.agents`, the Desktop pi/dsh homes (`~/.deepai-code/userdata/deepai/pi/deepai`, `~/.deepai-code/userdata/deepai/dsh`) and the workspace are injected at the start of every conversation; and MCP servers declared in `~/.agents/mcp.json` or the Desktop pi `mcp.json` are connected automatically, their tools exposed to the model and listed in the `/mcp` menu. Attached images are sent as `image_url` blocks to models whose catalog `input` includes `image` (the model selector says so), and stored as pi image blocks; other models refuse the image with a clear message. A context meter in the composer shows the share of the model's context window used by the last request (blue, amber from 75 %, red from 90 %); hover for exact tokens. Since 0.7.42 there is no local Desktop mode at all: the panel only talks to the DeepAI API directly, and a stored account loads the models automatically when the panel opens.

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
- Selected files and Skills appear in blue in the draft. After sending, click their name to open the project file or the locally available `SKILL.md`. Skills are searched by displayed or identifier name. For local Skills, the panel uses the declared name or the document title when it allows replacing the folder name.
- Under each response, the summary groups the files modified by DeepAI. Counters use the DeepAI overview or, failing that, the available operations. Click a file to open it, or **View changes** to inspect the available differences in read-only mode.
- In **PluginDeep · Modifications**, show code **side by side** or **inline**. The left button hides the file list. Arrows move through blocks and a click on a title folds the file. Unchanged lines absent from the patch are indicated by count. Unrecognized differences or those exceeding 3,500 lines or 600,000 characters remain viewable as plain text.
- Without Git, at each send, the panel keeps in memory a starting copy of the admissible source files and text files of the trusted project open in the editor (1,000 candidates, 512 KiB per file, 12 MiB in total). Only modifications signaled by DeepAI during thread monitoring are used to compute differences. The local workspace state preserves recent differences, which may contain code, within the limit of 200 entries and 2 MiB. Missing versions of old exchanges are not reconstructed.
- **Cancel** asks for confirmation and applies only to the last response with a usable restore point or a full local comparison. The panel checks content before and after each text modification. Creations, deletions, renames, or touched files prevent canceling the batch. The result remains in the editors to save.
- `/mcp` allows reusing the MCP tool names seen in recent thread events. **List MCP tools** prepares a request to send to the provider. The **Editor** actions, if available, open MCP servers and resources in VS Code. MCP extension configuration remains in Desktop.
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

File search and Skill refresh run for the project open in the editor. On Pi, if the provider declares no Skill, the panel looks for subfolders containing a `SKILL.md` in the Pi Skill directories and in the project's and the user's `.agents` directories. Local suggestions do not guarantee that the engine has loaded the Skill.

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
