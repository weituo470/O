# Third-party notices — local session readers

- **session-history**, [commit 83ca41a9cdfa9778aac7536f4e466e9c2faa201d](https://github.com/Seroliya/session-history/tree/83ca41a9cdfa9778aac7536f4e466e9c2faa201d), [MIT license](https://github.com/Seroliya/session-history/blob/83ca41a9cdfa9778aac7536f4e466e9c2faa201d/LICENSE). The Zstandard frame walker adapts `scripts/lib/zstd.mjs`, with explicit byte limits and no bundled fallback decoder. Codex and DSH metadata projectors refer to `references/formats.md` and `scripts/lib/adapters/{codex,dsh}.mjs`; ALL does not include that project's transcript formatting, CLI, installer or fzstd.
- **CatchUp**, [v1.4.0 commit e61a59358e4cbc830b33dad8d80ff67dbf501812](https://github.com/wilbeibi/catchup/tree/e61a59358e4cbc830b33dad8d80ff67dbf501812), [MIT license](https://github.com/wilbeibi/catchup/blob/e61a59358e4cbc830b33dad8d80ff67dbf501812/LICENSE). ALL's Grok Bot metadata reader adapts the schema, account-key convention and timestamp/truncation projection from `internal/grokbot/grokbot.go` and references `internal/grokbot/grokbot_test.go` for synthetic shapes. It intentionally excludes hashed-key bodies, transcript emission and handoff. DSH versioned layout was cross-checked against `internal/deepseek/deepseek.go`. No Go binary is bundled.

## MIT License

Copyright (c) 2026 Seroliya

Copyright (c) 2026 wilbeibi

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Application marks in the session canvas

ALL's managed Windows installer can generate a **machine-local** cache of the
installed OpenAI Codex, DeepSeek Harness, Grok Bot, Google Antigravity and
Anthropic Claude application icons. Vendor artwork is not distributed in this
source tree or portable package. Each mark belongs to its respective owner;
display identifies a session's source, not endorsement. See
[provider icon provenance and fallbacks](docs/PROVIDER-MARKS.md).
