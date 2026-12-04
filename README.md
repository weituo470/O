# O — Local-first AI Session Manager

**Switch AI tools without starting your project over.**

### [Live Demo](https://weituo470.github.io/O/)

[Roadmap](docs/ROADMAP.md) · [Status](STATUS.md) · [Releases](https://github.com/weituo470/O/releases)

English · [简体中文](README.zh-CN.md)

O (formerly ALL) is a local desktop workspace for people who use multiple AI tools. It brings sessions from sources you authorize into one project view, so you can see where you left off and return to the original tool.

![A short web demo: switch the time range, select a Grok Bot or DSH session, and see where to pick up](docs/assets/session-resume-demo.gif)

The loop uses sample data from the browser demo. It doesn't open a real session.

## What you can do

- **Find a chat without remembering the tool.** Ask the Steward about a topic. Results identify the original session, the matching evidence, and what O could not search. [0.2.39 baseline and known regression](STATUS.md)

- **Address multiple agents through the Steward.** Preview a standing instruction, then confirm the recipients. Rule-file readbacks and actual chat replies are reported separately. [Coverage and limits (Chinese)](docs/STEWARD-BROADCAST.md)

- **Ask who worked on a project, who owns it now, and what is verified.** Each finding has inspectable evidence. Correct the record or save the answer and its sources as one local PNG; unknowns stay unknown. [Project memory](docs/PROJECT-MEMORY.md)

- **Quick search (手边)** is where you find a past chat and pick up where you left off. Browse the project map or use suggested sessions. O distinguishes opening the original chat from locating it. [Supported sources](docs/qa/PROVIDERS-022.md)
- **The Steward (总管)** is the assistant you ask about project progress and handoff notes. Bring your own DeepSeek, Claude, or OpenAI-compatible API. ChatGPT sign-in and Codex installation are not required to configure an API. [Model setup and test status](docs/qa/STEWARD-MULTI-API.md)
- **Keep a delivery record.** Task cards track outcomes, time, and scores. Agent self-scores and human ratings stay separate; a score does not mark the work accepted. [Rating collection and limits](docs/qa/AUTO-TASK-RATINGS.md)

## What stays local?

![Data flow: the authorized session index, project records, and local memory stay on your device. When you send a message, its text and attachments go to the selected API; project and chat context are opt-in.](docs/assets/data-flow.en.svg)

Searching the session index doesn't call a model. The API flow above applies to a connection you configure. The optional local Codex route is separate. [Request scope and key storage](docs/qa/STEWARD-MULTI-API.md)

## Try it from source

**Windows is the current public development baseline.** The public preview is source-only; Windows and macOS installers are not available from Releases yet. The sample workspace needs no account, API key, or real sessions.

With pnpm 10.16.0 and either **Node.js 22.22+ in the 22.x line** or **24.13+**, run from the repository root:

```powershell
pnpm install --frozen-lockfile
pnpm dev:fixture
```

[Developer guide](START-HERE.md)

Node 20 is not supported: the desktop source and tests use built-in SQLite and Zstandard APIs.

## License

O's original code and documentation are available under the [MIT License](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for separately licensed materials and vendor marks.
