# Framecraft Studio

Framecraft is a local studio for animated explainers with embedded Hindi, Hinglish or English captions. The bundled Metro project contains five editable scenes, source-backed research, a script, a timeline and a 38-second MP4.

## Start the studio

Use Node 22 or later, Brave, Chrome or Chromium, and FFmpeg with FFprobe for media verification. New AI generation needs Codex CLI. The bundled project uses built-in scene artwork. Configure MongoDB and Azure Blob Storage in the studio host’s `.env`, then run the commands from this directory.

```sh
npm ci
codex login
npm run dev
```

Open [Framecraft Studio](http://localhost:4173) to see All videos. Open a video’s project from the gallery or use the **Projects** picker for any project. **Back to home** returns to All videos. A production build uses `npm run build` followed by `npm start`. If you already have local projects, stop the old studio and run the storage migration before opening the new version.

## Workflow

1. Create a project, then start **Research**. Review the cited evidence and caveats. Turn off **Web research** in the New project form to skip live research. The script is then written from the topic and instructions, without citations. With it on, **Research requirements** guide the sources.
2. Generate the **Script**. Edit individual passages, regenerate a section, or regenerate the whole script. Approve it before opening storyboard generation.
3. Generate the **Storyboard**. Review and approve each scene. Use **Scenes** to edit its properties, regenerate its artwork, or preview it. The project setting for automatic progression explicitly opts in to approval and generation.
4. Drag scene clips to reorder them. Use the scissors and duplicate buttons for timeline edits. The caption track seeks directly to phrases. **Captions** exposes text, timing and styling.
5. Use **Export video** for a draft, full project, or single scene. Exports default to 5 concurrent frames and CRF 19. Open the export dialog or **Render settings** to download the result. **Generation** shows progress, errors, cancellation, and retry controls.

## Scene generation modes

Choose **Normal**, **Motion** or **Blender** when creating a project. Existing projects default to Normal and retain the SVG, 3D and hybrid renderers. Motion uses a 9:16 canvas with Story Scene, Presenter, System or Documentary visual direction. To change the style later, save it in Project settings and use **Rebuild all scenes** under Render to refresh existing artwork.

Both modes use Framecraft research, script, narration, storyboard, timing, captions and Remotion export. In Motion, Codex generates timed Canvas layers. The studio checks their bounds and samples frames in a sandboxed browser worker before saving. A failed check feeds the existing repair loop. Set `STUDIO_CHROME` to your Chrome, Chromium or Brave executable if necessary. Run `npm install` after updating to install the new dependencies and bundle the worker. Run `STUDIO_TEST_MOTION=1 node --import tsx --test tests/motion.test.ts` to exercise browser validation and MP4 export with simulated AI output.

Motion's renderer, briefs, drawing examples and four style previews come from [TechWithEmmaYT, revision 2a261ef](https://github.com/TechWithEmmaYT/AI-Faceless-2D-Short-Form-Motion-Graphics/tree/2a261ef). The [upstream license](src/motion/TECHWITHEMMA-LICENSE.md) lists content creation and commercial use as requiring a license and restricts redistribution.

### Blender

Blender reels are vertical 9:16 films with detailed 3D sets and 2D stick characters, built in Blender from the approved storyboard. Research, script, narration, storyboard and captions work as in the other modes, and progress appears under **Generation activity**. Install Blender 4.2 or newer (or set `STUDIO_BLENDER`) and FFmpeg with libvpx on the studio host.

- **Build scene** (or **Generate scenes**) renders the locked lead into a workspace, then asks Codex to build one packed `scene.blend` with CPU review stills for every shot. Blender validates the camera, frame range, EEVEE engine, packed images and use of the lead. Failures go back to the provider up to `STUDIO_BLENDER_REPAIRS` times (default 2). `STUDIO_BLENDER_BUILD_TIMEOUT_MS` limits a build attempt (default 90 minutes).
- **Render** renders every frame with EEVEE and validates and saves each one. **Pause** stops Blender immediately. Rendering again rechecks the saved frames and continues. The verified film then gets the project's captions and narration and becomes the final MP4.
- The **Scenes** page shows the Blender studio: a live preview that streams rendered seconds, the latest frame, shot review stills, the render monitor with progress, average time per frame and ETA, the shot plan, and downloads for `scene.blend`, the silent film and the worker log.
- The lead is the same in every Blender reel. Change it only in `blender/cast/lead.json`. Supporting characters use the same stick style. Storyboard or canvas edits require a rebuild. Caption edits do not.
- With Azure storage, any studio can continue a Blender project. After a build the studio saves `scene.blend` and the review stills; while rendering it saves every finished 5 seconds of frames as a near-lossless chunk (about 8 MB at 720 × 1280); when the frames are done it saves the silent film. Another studio downloads what it is missing before it shows, renders or resumes, and clears a local workspace that belongs to an older build. Working files live in `projects/<id>/blender` on each studio. The provider guide is `blender/QUALITY.md`. The style kit in `blender/kit` is MIT-licensed (see `blender/kit/LICENSE`). Run `STUDIO_TEST_BLENDER=1 node --import tsx --test tests/blender.test.ts` to exercise build validation, pause and resume, encoding and captioning with real Blender and a simulated provider.

## Rendering and project data

- `src/schemas/` validates project settings, research, scripts, storyboard, captions and generated designs. Scene starts are composition-relative. Caption ranges are scene-relative, start-inclusive and end-exclusive. Transitions fit inside the incoming scene and never change its duration.
- `src/remotion/` contains the composition and frame-driven renderers shared by Remotion Player and the final render. The 2D renderer uses SVG text, paths, primitives and overlays. The 3D renderer uses a Remotion-compatible React Three Fiber canvas and procedural meshes. Hybrid scenes combine the two. The local renderer uses Chrome with software WebGL and encodes H.264 through Remotion and FFmpeg. The preview falls back to SVG when WebGL2 is unavailable. The export dialog has an explicit 2D fallback.
- `src/server/` runs a loopback-only API. MongoDB stores projects, scene designs and history, render versions, job progress and publishing records. Azure Blob Storage holds generated and imported files. Records keep container names, blob paths, sizes, and checksums. A restart marks interrupted jobs as failed and preserves completed artifacts. Retrying a multi-scene generation skips finished scenes.
- Codex runs read-only in a fresh per-call directory. The CLI's structured output schema is narrowed to its supported subset. Zod applies the full local validation. Native live web search is enabled for research, with observed search events required before publishing a research artifact. Research review remains important for confirming the relationship between a claim and its citation.
- In Normal mode, Codex creates the visual design for each scene. The studio emits a typed React component from that design through a shared template and performs a TypeScript compilation check. The player consumes the corresponding validated design using the same scene component. The model supplies SVG path data, shape parameters, and procedural geometry. Dependency imports and executable code are owned by the studio. Project scenes can use procedural artwork or an embedded glTF 2.0 or GLB model imported under **Assets**. The first animation clip, when present, is sampled from the scene frame. External storyboard asset notes remain references.
- [Framecraft skills](.agents/skills) have native Codex frontmatter. The server stages selected Markdown files in an isolated temporary directory and invokes their names via stdin. The CLI uses the signed-in account. Tested with Codex CLI 0.178.0.

## Local configuration

| Environment variable | Default |
| --- | --- |
| `PORT` | `4173` |
| `STUDIO_PROJECTS_DIR` | `projects` for legacy migration |
| `STUDIO_CODEX_BIN` | `codex` on PATH |
| `STUDIO_CODEX_MODEL` | CLI account default |
| `STUDIO_CODEX_EFFORT` | CLI default |
| `STUDIO_CODEX_TIMEOUT_MS` | `240000` per turn |
| `STUDIO_REPAIR_ATTEMPTS` | `2` per scene |
| `STUDIO_CHROME` | Brave on macOS, system Chromium on Linux or Remotion-managed Chrome |
| `STUDIO_RENDER_CONCURRENCY` | `3` for the demo CLI |

Multiple studios can share MongoDB and Azure Blob Storage. Each renders locally. Codex, Remotion, and FFmpeg work in temporary directories. The studio verifies Azure uploads before removing completed files from those directories. A failed upload or metadata write leaves the completed file in the host’s `framecraft-media-*` temporary workspace so it can be recovered while you retry the job.

Scene generation logs are stored in MongoDB. Any studio connected to the same database can use them when continuing a project with Codex. A successful full-video export clears the project’s logs. Draft and single-scene exports keep them.

### MongoDB and Azure configuration

| Environment variable | Value |
| --- | --- |
| `MONGODB_URI` | MongoDB connection URI with read and write access |
| `MONGODB_DATABASE` | `videos-generation` |
| `STORAGE_PROVIDER` | `azure` |
| `AZURE_STORAGE_ACCOUNT_NAME` | Azure Storage account name |
| `AZURE_STORAGE_CONNECTION_STRING` | Azure Storage connection string with an account key for signing blob reads |

The studio creates the private `videos`, `scenes`, `assets`, `previews`, `audio`, and `projects` containers. The browser receives a temporary read-only SAS URL when it requests an export, narration, or scene source. YouTube can upload from authenticated temporary downloads. **Integrations** shows storage status. The Azure connection test checks upload, checksum read-back, and SAS download.

### Migrate existing local projects

Stop the old and new studio processes. Set `STUDIO_PROJECTS_DIR` if your local projects are outside `projects/`. Keep the same `STUDIO_INTEGRATION_KEY` so the studio can open migrated publishing credentials.

```sh
npm run storage:migrate
```

The migration copies active and trashed projects, their files and embedded models, current scene generation logs, the project counter and encrypted integrations. It checks referenced local files, verifies uploaded bytes and reads back the MongoDB records. It can be rerun against the same local snapshot after an interruption. Conflicting cloud records are reported and preserved. The command leaves the entire local storage tree in place. Start the new studio after migration reports success and check existing projects and exports before archiving the old storage.

Projects are silent by default. To attach a user-supplied audio recording to an existing storyboard, wait for that project to finish generation, then run `node --env-file-if-exists=.env --import tsx scripts/attach-narration.ts <project-id> <audio.mp3> <timing.json>` and reopen the project. The timing sheet lists each scene in storyboard order as `{ "sceneId": "...", "cues": [{ "text": "...", "start": 0.1, "end": 1.6 }] }`. Times are absolute seconds in the recording. The studio converts them to scene-relative caption frames, adjusts the scene cuts, shows the narration waveform in the timeline, and includes narration in final and individual scene exports.

## Verify and regenerate

```sh
npm run check
npm test
STUDIO_TEST_RENDER=1 npm test
npm run test:cloud
npm run demo:render -- public/demo
npm run demo:render -- /tmp/framecraft-stills --stills
node --import tsx scripts/codex-smoke.ts
```

The multi-studio test starts two local servers in an isolated database, races edits, simulates lease expiry and checks worker handover. The cloud integration test uses a disposable MongoDB database and unique blob prefix in the configured storage account. It migrates a fixture, checks both connections, uploads a model, renders narrated draft and final MP4s, validates range playback and downloads, and reopens the project after restarting the studio. The media integration test renders 2D and hybrid stills twice and compares PNG bytes. It then exports one scene and probes the encoded file. The live Codex smoke script uses a temporary project root, generates a research-backed Metro explainer, and exports a silent draft from the generated scenes. The [bundled demo video](public/demo/metro-explainer.mp4) is the 1080 × 1920, 30 FPS project included in the editor.

### Automatic workflow, project history, and narration uploads

Enable automatic generation when creating a project to start research immediately, accept the generated script, create an Eleven v4 voiceover, accept the storyboard, and generate all scenes. Use the top project menu to reopen a timeline or watch its latest export. The Generation panel and Render settings show recorded wall-clock stage and scene timings. Exact timing information is available for stages run after timing tracking was added.

For Eleven v4, set `ELEVEN_LAB_API_KEY` and `VOICE_ID` in the server’s private `.env` and restart each studio process. The key needs access to list models and synthesize speech with the selected voice. The studio checks for `eleven_v4` before synthesis. It sends the approved sections together, in order, without translating or rewriting them. Hindi and English use language codes. Hinglish uses multilingual detection.

**New project** and **Project settings** include **Eleven v4 voice settings**. Each speech request sends stability (50%), similarity (75%) and clone strength (0%) unless you adjust these per project. Clone strength is for professional voice clones. Existing projects start with these defaults. To hear a change in an existing recording, save settings and choose **Script → Regenerate audio** (uses ElevenLabs credits).

In **Script**, approve your edits and choose **Generate audio**. Preview each track or choose **Use this audio**. Uploads become active immediately and stay selected even if you regenerate speech. Generating or regenerating audio uses provider credits. Rendering or rebuilding visuals reuses the selected recording. Automatic generation creates the voiceover right after the script, so every automatic project uses credits. Clear the Eleven v4 option under automatic generation to skip it for a project. An uploaded recording is always kept. Rerunning the script stage automatically also replaces earlier generated speech. If you edit a script by hand, regenerate the matching recording and storyboard before export.

ElevenLabs character timestamps drive word highlights. If timestamps are missing, the studio uses the same local speech model as manual uploads. Changing the selection recomputes the timeline and requires a fresh export for that recording.

The Script page offers a single copyable voice script, a duration-based word budget, and narration upload. Audio-only MP3, MPEG (including `.mp3.mpeg` and MP2), M4A (AAC or ALAC) and AAC files are accepted from 5 to 200 seconds up to 16 MiB. The studio detects the audio format from the file contents, preserves MP3 bytes and converts other supported audio to MP3 locally. The original file is untouched. Uploading a recording decodes it locally and uses speech timestamps to retime scene cuts and caption phrases. The uploaded audio determines the running time. Use the preview's volume controls to listen. The project can accept narration before the storyboard exists and apply it as the storyboard becomes available.

For uploads on another machine, install `faster-whisper` into a Python virtual environment and download a multilingual Whisper model locally. Set `STUDIO_SPEECH_PYTHON` and `STUDIO_SPEECH_MODEL` or place the environment and model at `.speech/venv` and `.speech/model`. The server uses offline model loading and does not send the recording to a transcription provider.

## Social publishing

Open **Integrations** to configure the services and **Publishing** to review a project. The local dashboard is the operator interface.

### Set up the worker

Use the same code version, MongoDB database, Azure account and integration encryption key on each machine. Stop older versions before the first upgrade. Stop all studios before a storage migration.

Each studio can create, edit, generate and render its own projects. Opening a project does not reserve it. A write takes a project lease for the operation, including background work. The lease renews every 10 seconds and expires after 60 seconds if the process stops unexpectedly. The server checks both ownership and expiration when committing. Reopen a project after an edit conflict to review the latest saved version before reapplying your changes. The project picker refreshes when opened. For API edits and project deletion, send the project GET response’s `ETag` in `If-Match`. A missing version returns HTTP 428 and a conflict returns HTTP 409.

One studio runs the shared scheduled publishing worker. Use that studio to manage account connections and publication requests. Configure workers consistently across machines that can take over. Other instances retry election every 10 seconds, including after a clean shutdown. A crashed worker's lease expires after 60 seconds. A replacement checks project ownership before recovering unfinished jobs. Jobs that are due when the studio starts are checked against current approvals before running.

In MongoDB, the `studio` document in `locks` has the live lease details. The `studio_lease_history` collection records each lease acquisition and its clean release, when reported. A crash can leave a history entry without a release time.

Create a local `.env` from `.env.example`. Generate a persistent 32-byte encryption key with `openssl rand -hex 32`. Keep that key with your private backups. Framecraft encrypts saved credentials and YouTube resumable session URLs. MongoDB stores version-specific decisions, actor/source, publication history, and job checkpoints.

| Environment variable | Purpose |
| --- | --- |
| `STUDIO_INTEGRATION_KEY` | 64 hex digits for encryption of stored credentials and resumable upload checkpoints |
| `STUDIO_LIVE_PUBLISH` | Set to 1 to enable live publishing for approved jobs. |
| `YT_CLIENT_ID` | Google OAuth client ID for YouTube Shorts in the dashboard |
| `YT_CLIENT_SECRET` | Google OAuth client secret for YouTube Shorts in the dashboard |
| `STUDIO_GOOGLE_REDIRECT` | Exact loopback redirect, defaults to `http://localhost:4173/api/integrations/youtube/callback` at the default port |

### Publish a YouTube Short from the dashboard

Enable YouTube Data API v3 in the Google Cloud project. For a Web application OAuth client, register `http://localhost:4173/api/integrations/youtube/callback` as an authorized redirect URI, or register the exact URL set in `STUDIO_GOOGLE_REDIRECT`. Open **Publishing** and click **Connect YouTube** to authorize the channel once.

Render a square or vertical final MP4 of up to three minutes. Click **Generate metadata for YouTube** to have Codex write the title, description, and hashtags. Review the generated text and choose visibility and audience, then click **Publish to YouTube Shorts**. The page shows upload progress and links to the Short once YouTube has processed it.

### YouTube

Enable YouTube Data API v3, configure the Google OAuth consent screen and client, and open **Connect Google account** from the dashboard on the same loopback host as the redirect URL. Select the destination channel in Google's picker. Framecraft revalidates the channel and uses an encrypted refresh token for renewal.

Uploads use resumable `videos.insert` and normal YouTube processing. A qualifying square or vertical upload of up to three minutes is eligible for Shorts. **Private** is the suggested visibility for test uploads, and the publication record displays actual visibility if reported by YouTube. The suggested cover frame is a review recommendation because this upload flow does not set a Shorts cover. Check your Google Cloud project’s upload quotas and channel eligibility. [Google desktop OAuth](https://developers.google.com/identity/protocols/oauth2/native-app) · [YouTube resumable uploads](https://developers.google.com/youtube/data/guides/using_resumable_upload_protocol) · [YouTube Shorts requirements](https://support.google.com/youtube/answer/15424877)

### Review and verification

1. Render a final MP4 and select **Generate metadata for YouTube**.
2. Review the video and its metadata. Saving or regenerating metadata invalidates its approval.
3. Confirm the destination channel and the exact render. Scheduling uses Asia/Kolkata by default.
4. Start with **Dry run**. It validates the media, metadata, current approvals, requested accounts, and scheduling rules without calling the public-posting APIs. It works with no credentials. Connection tests are separate. If a live job reports an uncertain outcome, reconcile it in the platform’s account before considering a replacement upload.

`npm test` exercises approval invalidation, project serials, scheduling, dry-run idempotency, partial failures, token protection, resumable upload recovery and YouTube upload recovery. Live account connections and real platform publication require your own approved credentials.

### Hooks, humor, and renderer changes

Set **Humor** from 1 (straight explanation) to 5 (absurd comedy) on the new project form or in Project settings. The default is 2. Framecraft passes this setting and the [hook skill](.agents/skills/framecraft-hook/SKILL.md) to Codex for script and storyboard generation. Existing approved scripts and recordings can keep their timing until you regenerate or replace them.

In **Storyboard** or **Render settings**, use **Rebuild all scene visuals** to regenerate the approved scenes with 2D, 3D, Hybrid, or their original storyboard renderer choices. During scene generation, the same control offers **Stop and rebuild all scenes**. It preserves the approved narration, captions, scene timing, and old export files. Enable the final MP4 checkbox to create a new export after rebuilding. A new export requires its own publication approval. To change just one scene, use **Renderer for this regeneration** in that scene’s properties.

### What generation receives

Each request runs a fresh ephemeral Codex turn with the output schema, selected skill names, an instruction to treat project fields as data, and JSON. The editor supplies the project configuration (including instructions, humor, format and pacing) and any regeneration request. The Generation log identifies the selected skills. The table omits the common `framecraft-` prefix.

| Stage | Skills | Additional material |
| --- | --- | --- |
| Research | research | Topic, live web search and its results |
| Script | script-generation, short-form-video-script, hook | Research and word budget, with correction feedback if needed. Section rewrites receive the script and section index instead of a budget |
| Storyboard | storyboard, short-form-video-script, hook, captions | Research, approved script and any scene to replace |
| Artwork | animation-2d, captions, plus animation-3d for spatial scenes | Current scene including captions and camera, usable same-renderer design if present and repair feedback |
| Publishing | publishing | Separate payload with platform, topic, language, video metadata, research, script and selected storyboard fields |

Humor levels 3–5 add humor-comedian to writing, storyboard and artwork. Only artwork retries add scene-validation. Web search is disabled outside research. The CLI runs read-only with the shell tool disabled and skips user config.toml. It can still supply its own instructions, global skill metadata and account defaults. The app does not attach prior conversations, the repo, raw audio, model binaries or integration secrets. Each call still consumes context for the selected instructions. See [Codex skill discovery](https://developers.openai.com/codex/skills/).

The [short video skill](.agents/skills/framecraft-short-form-video-script/SKILL.md) adapts [the WATCH framework](https://github.com/social-media-skills/skills/blob/f28cef2b7067ec64e79c9d85421c022c06659e03/skills/short-form-video-script/SKILL.md) and links two published SciShow transcripts. The [comedy skill](.agents/skills/framecraft-humor-comedian/SKILL.md) adapts [surreal comedy techniques](https://github.com/Yukkione/skills-humor-comedian-SKILL.md/blob/c6e91efe6ff7a8ada201fea23200526be347b2fa/skills/humor-comedian/SKILL.md). Each adaptation includes its upstream MIT notice. Both are scoped to verified Hinglish explainers.

### Generation samples

[Sample comedy script](examples/metro/script.json) and [8-second 3D preview](examples/metro/preview.mp4) are separate live CLI outputs. The preview uses the original Metro storyboard and captions. Run `node --import tsx scripts/render-sample.ts` to reproduce the preview locally. Run `node --import tsx scripts/skills-smoke.ts` to generate a fresh script and design in a temporary folder using two paid or quota-consuming CLI requests. Pass that folder to the render script to preview the new scene.
