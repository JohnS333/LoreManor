This is a extract software to events from Discord, In-game and livestreams and convert them into ordered dated descriptioned events with an intuitive UI

It is a System that Automatically Extract clippable moments from livestreams , and save them as events that happened with the mp4 for each clip
Ideally keeping everything in chronological order to make it VERY EASY to allocate these into storyline videos

This is a frontend ui that hooks directly into your windows folder.

# Data Model and Flow

## Data Model

Each collection is stored as a JSON array in the active project directory. The
client and server share the definitions in [shared/types/api.ts](shared/types/api.ts).

### Channel (`channels.json`)

- `channelURL` (`string`) — YouTube channel URL.
- `channelName` (`string`) — Display name, inferred from the URL when possible.

### VOD (`vods.json`)

- `videoID` (`string`) — YouTube video ID used to merge fetched VODs and link events.
- `videoURL` (`string`) — YouTube watch URL.
- `datetime` (`string`) — Start or release time as an ISO 8601 UTC string. Fetching falls back to an upload or release date at midnight UTC, or an empty string when no date is available.
- `vodTitle` (`string`) — Video title.
- `thumbnailURL` (`string`) — Preview image URL.
- `extractedEvents` (`boolean`) — Whether events have been extracted for the VOD.

### Event (`events.json`)

- `eventID` (`string`) — Event identifier.
- `sourceType` — `VOD`, `manual`, or `Discord`.
- `vodId` (`string` or `null`) — Source VOD's `videoID`, or `null` when the event has no source VOD.
- `datetime` (`string` or `null`) — Absolute timeline time in ISO 8601 format, or `null` when unavailable. For extracted events, this is the VOD datetime plus `starttime`.
- `starttime` (`string`) — Start offset within the VOD in `HH:MM:SS.mmm` for extracted events. Manual events use an empty string.
- `endtime` (`string`) — End offset within the VOD in `HH:MM:SS.mmm` for extracted events. Manual events use an empty string.
- `description` (`string`) — Text describing what happened.
- `filepath` (`string`, optional) — Manual event media under OneDrive uses a portable path such as
  `OneDrive\Pictures\image.png`. Other files keep their absolute Windows paths. Pasted images are saved under `media/manual-events/` in the
  project directory.
- `shortsViable` (`boolean` or `null`) — Suitability for a short-form clip, or `null` when unset.
- `allocatedTracks` (`string[]`) — Allocation track names such as `Story` and `Devlog`.
- `projectAllocations` (`string[]`) — Associated video project IDs (`projectID`).

### Allocation Track (`allocation-tracks.json`)

Each entry is a non-empty string naming a track. The main Events lanes are
`Story` and `Devlog`.

### Video Project (`videoprojects.json`)

- `projectID` (`string`) — Project identifier.
- `projectName` (`string`) — Display name.
- `projectType` — `Storyline` or `Devlog`.
- `eventIDs` (`string[]`) — Event identifiers (`eventID`) included in the project.

### Shortform projects (`shortformProjects.json`)

Open **Shortform** in the top bar. Eligible event cards show duration when
start and end times are available. A gold glow on the right indicates membership
in at least one group. The library shows events marked
`shortsViable: true`, newest first. Create a named draft, drop an event on
New group, or select several and create together. Drop onto an existing
group to reuse events. Each project represents one group and stores a stable projectID, projectName,
referencedEvents (event IDs), creativeDirection and status. Empty drafts are
allowed. Automatic status advances from Idea to Footage ready to a count of ready briefs or No viable story.
Event group cards glow green on the right when a current brief is ready.
Choosing Editing or Published manually changes the glow to light blue or
dark blue, respectively.
Select a group and confirm **Delete group** to remove its entry from
`shortformProjects.json`. All events, other groups, and the group's folder
with its clips and briefs remain intact.

Each new group uses the first eight hexadecimal UUID characters as its ID
and folder name, for example `shortformVideos/8e6b12ad/`. New clip pairs use
UTC event times and a short hash to distinguish simultaneous events, e.g.
`2026-12-18T15-04-09.120Z-ca978112.mp4` and the matching VTT. Existing long
IDs and prepared filenames remain valid. Gemini also receives clip numbers,
event dates (with undated clips last), and each VOD clip's source YouTube URL,
VOD title, and original VOD timestamp window as context so briefs can flag
referenced off-clip moments for the editing agent to fetch via `yt-dlp`. Cut
times remain clip-local. Download one or all assigned
clips there. Existing downloaded-clips pairs are copied, otherwise the original
clipper runs with unchanged offsets and clip-local captions. Link manual events
to MP4, MOV or WebM files. A same-name VTT is copied when available and must
already use local time. Removing references keeps files on disk. Missing or
unsupported events must be removed or supplied with video before generation.

Completed footage cards glow green on the right. **Redownload** fetches a fresh
VOD clip without reusing cached video. **Copy again** refreshes a manual video
from its linked source. **Download all** keeps completed clips.

A live download continues through an API restart. If the downloader also
stops, click **Download** to start that clip again. LoreManor clears matching
partial files in its clip staging folders on demand. It never appends bytes
to a partial MP4. **Redownload** stages fresh footage before replacing a
completed clip. An interrupted batch keeps its completed clips.

Downloads and brief generation run independently per group. The active group
is locked while processing. Switch groups, create another group, or work on
video projects while it runs. Generate becomes available once all referenced
videos and required VOD captions are ready.

Gemini uses the saved group name as a clue to why the clips belong together.
It can choose a different angle and title based on the footage. Renaming a
group marks briefs generated with the name as outdated without triggering a
new request. Briefs generated by earlier workers before group names became
prompt context remain current if the event dates, footage and direction match.
Save optional direction before generating. Generate sends the referenced
videos with audio, available VTTs, and source VOD metadata in chronological
order to Gemini 4 Hydrogen Flex (high thinking, low resolution, 2 fps) using
the prompt in `server/src/prompts/shortBrief.txt`. Gemini Flex requests switch
to Standard after retry 10 if high demand continues, including event extraction.
API charges may apply.
The model applies strict short-form viability gating (first-frame hooks,
curiosity gaps, open/closed loops, But/Therefore escalation, and punchline
endings), actively combines separate events into one stronger story when
individual clips are thin, prescribes lower-level CapCut pacing/reframing/SFX
decisions, recommends exact creator mic VO scripts only when live audio plus an
on-screen hook caption cannot carry the hook, and writes a `yt-dlp` fetch plan
with the original VOD link whenever dialogue references an off-clip event. It
can reorder beats and propose **zero to three Shorts total for the entire
group**. Each brief can draw from multiple events and should have a distinct
premise and payoff. One story gets one brief even if it spans many clips. The
group shares one production status and one `EDITBRIEF.md` with a section per
Short or a reason when none qualify. Earlier per-event outputs remain visible
until regenerated. Regeneration archives
the previous file in history/. Use **Open file location** to open the group's
local folder in Windows Explorer, including while downloads or brief generation
are running. No rendering or publishing runs in LoreManor.

## Data Model and Flow Diagram

The persistence layer is currently a Windows folder containing the JSON data,
caption files, and extracted video clips shown below.

```mermaid
flowchart LR
    subgraph Client
        direction TB
        channelInput["Channels"]
        fetchVods["Channel:<br/>Fetch Vods Button"]
        vods["VODs"]
        extractEvents["Extract<br/>Events Button"]
        events["Events"]
        downloadClip["Download clip / re-download button"]

        channelInput --- fetchVods
        fetchVods --> vods
        vods --> extractEvents
        extractEvents --> events
        events --> downloadClip
    end

    subgraph Server["Server (Node.js)"]
        direction TB
        fetchVodData["YT-DLP fetch vods:<br/>check vods.json to see which ones have already been fetched,<br/>then fetch the rest"]
        analyzeVideo["AI API call: analyze this video by accessing [url] or [transcript].<br/><br/>Based on the spoken words, chunk these into moments that denote noteworthy distinct events.<br/>Each event should have:<br/>Event ID and Timestamp<br/>Description of the event"]
        clipper["YT-DLP<br/><br/>clipper.py<br/>parameters: url and timestamps"]
    end

    ytChannel["YT Channel"]

    subgraph Persistence["Persistence"]
        direction TB
        subgraph LoreManor["LoreManor folder on Windows"]
            direction TB
            subgraph ProjectFolder
                direction TB
                eventsJson["events.json"]
                channelsJson["channels.json"]
                vodsJson["vods.json"]
                captions["videoID.vtt caption files"]
                videos["downloaded-clips/<br/>&lt;eventID&gt;-&lt;hash&gt;.mp4<br/>&lt;eventID&gt;-&lt;hash&gt;.vtt"]
            end
        end
    end

    eventsJson -->|OneDrive media path| resolver["Server resolves local OneDrive folder"]
    resolver --> images["Synced images and videos"]
    images --> events
    events -->|shortsViable| shorts["Shortform event groups"]
    shorts --> shortData["shortformProjects.json"]
    shortData -->|Event membership and group status highlights| shorts
    shorts -->|Delete group entry only| shortData
    shorts -->|Prepare clips per group in background| folder["shortformVideos / 8-char ID / timestamped clips"]
    shorts -->|Open file location| explorer["Windows Explorer"]
    explorer --> folder
    shorts -->|Redownload one clip| clipper
    videos -->|Copy existing pairs| folder
    clipper -->|Missing clips| folder
    shortData -->|Group name and creative direction| hydrogen
    vodsJson -->|Source VOD links and offsets| hydrogen
    folder -->|Generate with video and local captions| hydrogen["Gemini 4 Hydrogen Flex (high thinking)"]
    hydrogen --> brief["0–3 briefs per group / EDITBRIEF.md and history"]
    brief --> shorts
    ytChannel --> fetchVodData
    fetchVods --> fetchVodData
    fetchVodData --> vods
    vods --> vodsJson
    analyzeVideo & hydrogen -->|Explicit high demand| retryQueue["Jittered backoff up to 16 minutes"]
    retryQueue -->|At retry 10| standardTier["Gemini Standard"]
    standardTier --> analyzeVideo & hydrogen
    retryQueue -->|Retry status| shorts & extractEvents
    shorts & extractEvents -->|Reconnect by job ID| retryQueue
    retryQueue <--> jobFiles["Local job records"]
    jobFiles <--> workers["Independent workers"]
    workers --> clipper
    extractEvents --> analyzeVideo
    analyzeVideo --> clipper
    events --> eventsJson
    channelInput --> channelsJson
    events -->|On state change| eventsJson
    clipper --> videos
    downloadClip --> clipper
```

### Recommendations

- Use a single canonical schema for frontend state and persisted JSON so field
  names and types cannot drift between the client and server.
- Add stable identifiers and explicit relationships, such as a `channelId` on
  VODs, following the existing `vodId` relationship on events.
- Store timestamps in one documented format, preferably ISO 8601 in UTC, and
  validate that event start and end times fall within the source VOD.
- Define how concurrent state changes are handled when more than one process
  writes to the Windows folder.
- Consider a small schema version in each JSON file to support future migrations.


## Project Structure

- `client/` contains the React 19 and Vite frontend.
- `server/` contains the Node.js and Express API.
- `shared/` contains types and contracts used by both applications.
- `DESIGN_LANGUAGE.md` defines the "Manor Timber & Aged Brass" design system and CSS tokens implemented in `client/src/index.css` and `client/src/App.css`.

The frontend and API are independent npm workspaces. The Vite development server proxies `/api`
requests to Express on port `3001`.

## Main Workspace UI

- The main page has three primary vertical tracks: **Channels**, **VODs**, and
  **Events**. They are independently scrollable and remain usable when additional
  allocation tracks are shown.
- The Events track is ordered chronologically. Events derived from VODs or other
  external sources are locked in the timeline and cannot be manually reordered.
  A horizontal divider with a **+** button appears above the newest event and
  between each pair of event cards. The top divider opens the Add event dialog
  with Manual selected and the current time; dividers between events default
  to the midpoint between their timestamps. The dialog also allows choosing
  Discord or VOD. Manual and Discord events can set their date and time; VOD
  events require a linked VOD and start/end offsets, with their timeline time
  derived from the VOD start time. The Description field is focused when the
  dialog opens. Manually added events can be dragged and dropped anywhere in
  the timeline with live predictive
  snapping; releasing the mouse confirms the new position and updates the
  event's datetime to the midpoint of its new neighbors.
  Use **Edit** on a manual event to update its date and time directly in local
  time. Saving moves the event to its new chronological position.
- Manual events can link to an image or video by its OneDrive or absolute Windows path.
  Images preview on the event card. Paste an image onto a manual event card to
  attach it immediately, or paste it into the Media filepath or Description
  field in the Add/Edit manual event dialog; saving the dialog links it to that
  event. Pasted images are saved under the project's `media/manual-events/`
  directory.
- The Events track contains two side-by-side allocation lanes: **Devlog** on
  the left and **Story** on the right. Events belong to at least one lane;
  events with no Story or Devlog allocation default to Devlog.
- Each VOD has an ID-based color shared by its card's left bar, its connector
  lines, and the left bars of its event cards in all allocation tracks.
  VODs with linked events show a dot in that color at the connector's origin
  on the midpoint of the card's right edge.
  Connector lines are clipped to the vertical bounds of the event-card
  scrolling area and fade out over 28 pixels at its top and bottom edges,
  keeping headers and the space below the tracks clear.
  A connector is measured and drawn only while both cards are within 120 pixels
  of their respective scroll areas. It reappears as the cards return to range.
- An event may be allocated to both Story and Devlog and may reference one or
  more video projects through `projectAllocations`.
- Use **Edit** on an event card to save a new description or **Delete** to
  remove the event after confirmation. Deleting does not remove the source VOD,
  transcript, or clips. Re-extracting a VOD replaces its existing event set.
- Event cards show the event date, local time, and clip duration, use the
  source VOD's thumbnail as a background image fading out from left to right,
  and include a YouTube button that opens the source video at the event's start
  timestamp.
- VOD event cards have a download button that uses `clipper.py` to save the
  event's timestamped MP4 and a time-aligned VTT segment under
  `downloaded-clips/` in the active project directory. After a successful
  download, the button changes to a circular re-download icon; existing
  downloads are detected when the project is reopened. Downloads fetch only
  the requested VOD section and avoid forced keyframe re-encoding; clip
  boundaries may shift to nearby keyframes.
- Click the YouTube Shorts icon on an event card to toggle `shortsViable` in
  `events.json`. The icon is red when marked and gray when unmarked.
- In the allocation lanes, drag an event card's edge across the divider to
  expand it into both lanes or shrink it back to one.
  The card's Story/Devlog membership is saved in `allocatedTracks` in `events.json`.
- Video projects are an optional grouping layer. A project has a project type of
  **Storyline** or **Devlog** and contains references to event IDs.
- The Events panel has a **Storyboard** view alongside the chronological
  allocation timeline. Its event library runs oldest-to-newest from left to
  right with horizontal scrolling. Create a Storyline or Devlog video project,
  then drag events into its row and reorder them to define that video's sequence.
  Edit a video's title from its storyboard row; title changes are saved in
  `videoprojects.json`.
  Drag a project event back to the event library to remove it from that project.
  Project order is saved in `videoprojects.json`; each event's
  `projectAllocations` is kept in sync in `events.json`.
- The initial frontend state is empty until channel information is fetched or
  persistence JSON files exist. The UI must not invent sample channels, VODs,
  events, or projects.
- When no directory preference exists, the Settings dialog defaults to
  `OneDrive\Minecraft Stuff\Youtubing\LoreManor\GLMC`. A saved directory
  overrides this default, and **Clear** persists an empty selection.
- Sync the same OneDrive folders on each PC. The server resolves `OneDrive\` using
  the Windows OneDrive environment variable (falling back to OneDriveConsumer or
  OneDriveCommercial). Absolute paths under a configured OneDrive root resolve
  against that matching root, even when another OneDrive environment variable
  has priority. Legacy drive-root and user-profile OneDrive paths resolve on
  read and become portable on the next events save. Files outside OneDrive are
  not copied or synced.
- Domain data is persisted through `PUT /api/persistence/:collection`. Supported
  collections map to `channels.json`, `vods.json`, `events.json`,
  `allocation-tracks.json`, `videoprojects.json`, and `shortformProjects.json` in the active project directory.
  The server validates each payload and replaces JSON files atomically. Existing
  `projects.json` files are loaded for compatibility and removed after the first
  successful save to `videoprojects.json`.
- Channels are loaded from `channels.json` when a project directory is selected.
  Adding a channel saves the updated channel list through the persistence API;
  the name is inferred from the URL when possible and may be overridden.
- Use **Fetch VODs** on a channel to retrieve its YouTube streams with `yt-dlp`.
  Full video metadata is fetched so livestream dates are included. New videos
  are merged by video ID into the existing VOD collection and saved through the
  persistence API to `vods.json`; existing VODs are loaded when the project
  directory is selected. Server terminal logs show fetch stages and each VOD
  whose metadata is retrieved. The server requires `yt-dlp` on `PATH`.
- If YouTube blocks transcript retrieval with a sign-in or bot check, set
  `YTDLP_COOKIES_FROM_BROWSER` to a browser/profile spec supported by yt-dlp
  (for example, `edge` or `chrome`) before starting the server. Transcript
  extraction then passes that value to yt-dlp's `--cookies-from-browser`
  option. If the browser cookie database is locked, export YouTube cookies in
  Netscape format and set `YTDLP_COOKIES_FILE` to the file's absolute path;
  this setting takes precedence over `YTDLP_COOKIES_FROM_BROWSER`. Cookie files
  contain login credentials: keep them outside the project directory and never
  commit or share them. LoreManor does not copy or persist browser cookies.
  In PowerShell:

  ```powershell
  $env:YTDLP_COOKIES_FILE = 'C:\Users\YourName\yt-cookies.txt'
  npm run dev
  ```

  See yt-dlp's [cookie export guidance](https://github.com/yt-dlp/yt-dlp/wiki/Extractors#exporting-youtube-cookies) for current instructions. YouTube cookies may expire or rotate; refresh the export when yt-dlp starts reporting authentication errors.

- Configure a Gemini API key in **Settings** to enable **Extract events** on
  each VOD. The server fetches English captions with `yt-dlp`, caches them as
  `<videoID>.vtt` in the active project directory, and reuses a non-empty cached
  transcript on later extractions. Gemini-generated events are validated,
  normalized to the shared event schema, merged into `events.json`, and shown
  in the Events track. Successful extraction sets the VOD's `extractedEvents`
  flag; its card then offers **Remove all events**, which removes only that
  VOD's events and clears the flag. Existing `vods.json` entries without the
  flag are loaded as `false`. The API key is saved by the server at
  `.loremanor/gemini-api-key` as a local, unencrypted file in the active project
  directory and is excluded from Git by `.loremanor/.gitignore`; the browser
  only sends it when saving or replacing the key, and receives only whether one
  is configured. Existing
  browser-stored keys are moved into the selected project's folder. The key is
  not written to server logs. Event extraction uses `gemini-3.8-flash` through the
  Gemini Interactions API Flex tier. Each Gemini attempt has a 15-minute timeout. Event extraction and
  group brief prompts retry after 1, 2, 4, 8, then 16 minutes, repeating the
  16-minute interval without an attempt limit. Flex requests switch to Standard
  at retry 10, including active jobs resumed by the worker. Each wait is randomly shortened
  by up to 10% to spread retries across jobs. Retries continue only while
  Gemini explicitly reports high demand (HTTP 429 or 503). Other errors stop
  immediately. The buttons show the scheduled retry time and active retries.
  The server records jobs locally under `%USERPROFILE%\.loremanor\jobs`.
  Reloading the page reconnects to active jobs. If a response is empty,
  truncated, or lost, the dashboard shows Reconnecting and checks the same
  job ID every five seconds without submitting another prompt. Workers run independently
  of the API, so closing the page or restarting the API does not cancel work
  or billing. After a worker stops, the server recovers queued prompts on
  startup and checks again every 15 seconds. A saved answer can finish locally.
  If dispatch was recorded but no answer or explicit rejection was saved,
  automatic replay stops to avoid double billing. Finished jobs are retained
  for 24 hours. The queue is per computer and does not sync through OneDrive. Event extraction never falls back to Standard. The server build copies the extraction and short-brief prompts alongside
  the compiled application.



# Persistence
Recommended flow:

The server loads JSON when the project directory is selected.
The client holds the loaded data in React state.
User actions update React state immediately.
Completed actions trigger an API save:
Add/remove a channel
Reorder an event
Assign an allocation
Create/update a project
Text editing saves on submit, blur, or with a short debounce.
The server writes atomically using a temporary file followed by rename.


## Development

Install dependencies and start both applications:

```powershell
npm install
npm run dev
```

The frontend is available at `http://localhost:5173`. The API is available at
`http://localhost:3001/api`.

## Other Commands

```powershell
npm run build
npm run lint
```


# React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some Oxlint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the Oxlint configuration

If you are developing a production application, we recommend enabling type-aware lint rules by installing `oxlint-tsgolint` and editing `.oxlintrc.json`:

```json
{
  "$schema": "./node_modules/oxlint/configuration_schema.json",
  "plugins": ["react", "typescript", "oxc"],
  "options": {
    "typeAware": true
  },
  "rules": {
    "react/rules-of-hooks": "error",
    "react/only-export-components": ["warn", { "allowConstantExport": true }]
  }
}
```

See the [Oxlint rules documentation](https://oxc.rs/docs/guide/usage/linter/rules) for the full list of rules and categories.



# For users

Prerequisites: yt-dlp --update
nodejs
Python 3 on PATH (used by the bundled server `clipper.py`)
