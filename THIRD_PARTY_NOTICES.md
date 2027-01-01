# Third-party notices

Original collection code is MIT licensed (see [LICENSE](LICENSE)). The parts below come
from other projects and keep their own notices.

Add an entry here in the same change that vendors or ports third-party code.
Name the source, the revision, the license, and the paths it landed in.

## BB plugin UI registry

- Source: <https://github.com/get-bb/bb>, `packages/plugin-registry`, tag
  `desktop-v0.49.0` (scaffolded by `bb plugin new`).
- Paths: `plugins/mail/components/ui/`, `plugins/mail/lib/`,
  `plugins/mail/hooks/`.
- Also `plugins/remote-hub/components/ui/`, `plugins/remote-hub/lib/`,
  `plugins/remote-hub/hooks/` from tag `desktop-v0.50.1`.
- The same registry at tag `desktop-v0.50.1` supplies Button, Card, Input,
  Textarea and their helpers in `plugins/telegram/components/ui/` and
  `plugins/telegram/lib/utils.ts`.
- Also `plugins/commander/components/ui/`, `plugins/commander/lib/`, and
  `plugins/commander/hooks/` copied from the Mail paths above in revision
  `c1fee6f8e8b6f2a5c54aa0b843fc3fe8fa232c2f` (main; identical to the revision copied).
- Makosh Goal vendors BB UI components and helpers from the plugin registry and
  shared UI at tag `desktop-v0.51.0` under `plugins/goal/components/`, `lib/` and `hooks/`.
- License: MIT, Copyright (c) 2026 Michael Yong.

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

## KaTeX

- Source: <https://github.com/KaTeX/KaTeX>, npm package `katex@0.18.10`.
- Path: bundled into the Makosh Telegram app for Instant View formulas.
- License: MIT. See the [KaTeX license](https://github.com/KaTeX/KaTeX/blob/v0.18.10/LICENSE).

## jsQR

- Source: <https://github.com/cozmo/jsQR>, npm package `jsqr@1.4.0`.
- Path: bundled into the Makosh Telegram app to decode Mini App camera
  frames locally when the browser's QR detector is unavailable.
- License: Apache-2.0. The full license is reproduced under "Velo" below.

## react-markdown and remark-gfm

- Sources: <https://github.com/remarkjs/react-markdown>, npm package
  `react-markdown@10.1.0`, and <https://github.com/remarkjs/remark-gfm>,
  npm package `remark-gfm@4.0.1`.
- Path: bundled into the Makosh Telegram app for Markdown attachment previews.
- License: MIT. See the [react-markdown license](https://github.com/remarkjs/react-markdown/blob/10.1.0/license)
  and [remark-gfm license](https://github.com/remarkjs/remark-gfm/blob/4.0.1/license).

## zip.js

- Source: <https://github.com/gildas-lormeau/zip.js>, npm package `@zip.js/zip.js@2.20.0`.
- Path: bundled into the Makosh Telegram app to assemble ZIP attachments.
- License: BSD-3-Clause. See the [zip.js license](https://github.com/gildas-lormeau/zip.js/blob/v2.20.0/LICENSE).

```text
BSD 3-Clause License

Copyright (c) 2023, Gildas Lormeau

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## Velo

- Source: <https://github.com/avihaymenahem/velo>, commit
  `ec47a7a5095bb5deffc24e9b6812e39107508dbe`.
- Paths: `plugins/mail/src/core/threading.ts`, `plugins/mail/src/core/sync.ts`,
  `plugins/mail/src/core/search.ts`, `plugins/mail/src/adapters/bb/sqlite-store.ts`,
  `plugins/mail/src/ui/sanitize.ts`, `plugins/mail/src/ui/message-frame.tsx`,
  `plugins/mail/src/ui/reading-pane.tsx`.
  Each ported file names its Velo source path in a header and states that it
  was modified.
- License: Apache-2.0, Copyright 2025 Velo Mail. Velo ships no NOTICE file.

```text

                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to the Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by the Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding any notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided alongside the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   APPENDIX: How to apply the Apache License to your work.

      To apply the Apache License to your work, attach the following
      boilerplate notice, with the fields enclosed by brackets "[]"
      replaced with your own identifying information. (Don't include
      the brackets!)  The text should be enclosed in the appropriate
      comment syntax for the file format. Please also get an
      "applicable patent or copyright grant" from each Contributor.

   Copyright 2025 Velo Mail

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
```

## pdf.js (pdfjs-dist)

- Source: <https://github.com/mozilla/pdf.js>, npm `pdfjs-dist` 6.5.438
  (build `0a4153349`), an exact dependency of `plugins/mail`.
- Paths: bundled into `plugins/mail/dist/app.js` (the PDF viewer and its
  worker, which the page starts from a `blob:` URL), and loaded by
  `plugins/mail/dist/server.js` from `plugins/mail/node_modules/pdfjs-dist`
  inside a `worker_threads` worker (attachment text). The page side is
  `plugins/mail/src/adapters/bb/pdf-page.ts` with the worker text from
  `pdf-worker-source.ts`; the server side is
  `plugins/mail/src/adapters/bb/pdf-text.ts`. `dist/app.js` keeps one inert
  `@napi-rs/canvas` string from pdf.js's Node-only canvas factory, which
  never runs in a page.
- License: Apache-2.0, Copyright Mozilla Foundation. The full license text
  is the Apache License 2.0 reproduced under "Velo" above, and ships as
  `plugins/mail/node_modules/pdfjs-dist/LICENSE`. pdf.js ships no NOTICE
  file. The license header of pdf.js is kept in the bundled code.
- The optional dependency `@napi-rs/canvas` may be installed with
  `pdfjs-dist`, but Mail does not use it: the server worker refuses to
  resolve it, and no canvas code is bundled.

## Fardgram

The dark chat layout and chat row/avatar styles in Makosh Telegram are adapted
from [Fardgram](https://github.com/amirrezamortazavifard/Fardgram/tree/4ccf7c5b32a78206779e0981af1743b86c399c11).
The upstream MIT license is included in `plugins/telegram/licenses/Fardgram-MIT.txt`.

## TDLib community patches

- Source: [TDLib commit 03220f6](https://github.com/tdlib/td/tree/03220f6b3043c6fd7785fbf0901d63f19ad19974).
- Paths: `plugins/telegram/tdlib/0001-community-banned-members.patch`,
  `plugins/telegram/tdlib/0002-folder-communities.patch` and
  `plugins/telegram/tdlib/0003-edit-folder-communities.patch`.
- Copyright Aliaksei Levin and Arseny Smirnov. The Boost Software License,
  Version 1.0, is included in `plugins/telegram/licenses/TDLib-Boost-1.0.txt`.

## NTgCalls

Makosh Telegram can use [NTgCalls 3.0.7](https://github.com/pytgcalls/ntgcalls/tree/v3.0.7)
as a separately installed macOS audio runtime. It runs in a subprocess and is
not bundled in the plugin. The upstream wheel ships its license and notices.
The [upstream license](https://github.com/pytgcalls/ntgcalls/blob/v3.0.7/LICENSE)
is LGPL-3.0.

The same runtime can use [Pillow 13.0.0](https://github.com/python-pillow/Pillow/tree/13.0.0)
to convert preview frames to JPEG. Pillow is installed separately under its
[upstream license](https://github.com/python-pillow/Pillow/blob/13.0.0/LICENSE).

## Tree Sidebar

- Source: https://github.com/chadbailey59/bb-plugin-tree-sidebar
- Ported from local Tree Sidebar 0.1.0 on 2026-11-15; upstream commit not recorded.
- Path: `plugins/sidebar/src/core/tree.ts` (adapted domain types and activity ordering).

MIT License

Copyright (c) 2026 Chad Bailey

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

## BB Surf / Steel Browser

`plugins/steel-browser` is an independent BB plugin, without Makosh branding.
Source: MateoCerquetella/bb-plugins at 0ae0d539b3a46c1ffb158e119a7e3c23060f9a5b,
MIT; original notices and license are preserved in its directory.
Local adaptation: registered BB host ID selection, tests and SDK compatibility.
Steel engine is separate upstream software under Apache-2.0.

## Makosh Taskboard

Adapted from Mateo Cerquetella Taskboard, MIT, revision `0ae0d539b3a46c1ffb158e119a7e3c23060f9a5b` of https://github.com/MateoCerquetella/bb-plugins/tree/main/plugins/taskboard. Paths: `plugins/taskboard/`. Full upstream license and vendored BB UI notices are preserved in `plugins/taskboard/LICENSE` and `plugins/taskboard/THIRD_PARTY_NOTICES.md`.

## Independent BB plugin imports

See [the import inventory](subtrees.json) for per-package upstream sources and migration scope. Makosh editions keep upstream authorship and license terms. The display name identifies the maintained edition in BB.

## Unified Inbox

`plugins/unified-inbox` is imported from https://github.com/robertsinke/bb-plugin-unified-inbox. Makosh Unified Inbox retains the original license and third-party notices. See its `LOCAL_FORK.md` for the source revision.

## Independent plugins imported with git subtree

[subtrees.json](subtrees.json) lists each original repository, directory and base revision. Where a separate maintained repository exists, the registry includes its URL, branch and revision. Each package retains its original license and notices. The collection license covers original collection code. See [licenses](licenses/) for notices from upstream repository roots.

- `plugins/agent-instructions/tsconfig.base.json` and `plugins/source-control/tsconfig.base.json` come from [smsunarto/bb-plugins at 3adfcdac](https://github.com/smsunarto/bb-plugins/blob/3adfcdac51744af4b4ba519ee616adf76aed2e66/tsconfig.base.json). The copy in `plugins/scott-secrets/` comes from [4936b032](https://github.com/smsunarto/bb-plugins/blob/4936b0323c4b3901d8ff3316618bb28622c2c439/tsconfig.base.json). [MIT](licenses/smsunarto--bb-plugins/LICENSE), copyright 2026 Scott Sunarto.
- [Tokenomics](plugins/tokenomics/LICENSE) includes the [license supplied by the author](https://github.com/danielbachhuber/bb-plugins/blob/7b4eaf744b3fc99da786d0f4d00bea1dfd822873/bb-plugin-tokenomics/LICENSE). MIT, copyright 2026 Daniel Bachhuber.
- [Skills](plugins/skills/LICENSE) and [Open in Window](plugins/open-in-window/LICENSE) include the license from the root of their respective upstream repositories.


## Lottie web Canvas player

- Source: <https://github.com/airbnb/lottie-web>, npm version `5.13.0`.
- Paths: Canvas light player bundled by `plugins/telegram/src/ui/tgs-sticker.tsx`.
- License: MIT.

The MIT License (MIT)

Copyright (c) 2015 Bodymovin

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

## OpenPGP.js (openpgp)

- Source: <https://github.com/openpgpjs/openpgpjs>, npm `openpgp` 6.3.2, an
  exact dependency of `plugins/mail`.
- Paths: bundled into `plugins/mail/dist/server.js` only (never the page),
  used through `plugins/mail/src/adapters/bb/pgp-openpgp.ts` for making
  keys, signing, verifying, encrypting and decrypting.
- License: LGPL-3.0-or-later, Copyright ProtonMail and the OpenPGP.js
  contributors. The library is used unmodified. Its source is the npm
  package at the version above; `plugins/mail` builds its bundle from that
  package with `npm ci && npm run build`, so a changed copy of the library
  can be put in its place and the plugin rebuilt.

## Material Icon Theme

- Source: <https://github.com/material-extensions/vscode-material-icon-theme/tree/3929c5487ca03352f31cfba675b367448449094d/icons>.
- Paths: `plugins/telegram/src/ui/document-icon-assets.ts`. The original SVG
  artwork is embedded as local data URLs for document cards.
- License: MIT, Copyright (c) 2025 Material Extensions.
  See `plugins/telegram/licenses/material-icon-theme-MIT.txt`.

## Plan Progress in Makosh Sidebar

- Source: <https://github.com/mrsu-smirnov/bb-plugin-plan-progress>, the
  repository's maintained `plugins/plan-progress` 0.6.0 snapshot, with provider-aware reminders and their tests ported from
  upstream 0.6.2 (commit `c4e0a65b41e2745467520774245b3b72248c0537`). Protocol and
  original idea: <https://github.com/zycck/claude-mods>.
- Adapted paths: `plugins/sidebar/src/core/planning/`,
  `plugins/sidebar/src/adapters/bb/planning/`,
  `plugins/sidebar/src/ui/progress-stream.tsx`,
  `plugins/sidebar/src/ui/plan-track.tsx`, `plugins/sidebar/src/ui/progress-time.tsx`,
  timing marks in `plugins/sidebar/src/core/progress.ts`, the planning skill and behavioral
  tests. The engine, provider isolation, diagnostics, reminder safeguards,
  composer display and answer speed are retained; the same track and stream renderers are
  reused in the composer and compact sidebar. There are no imports or runtime calls to
  the separate plugin.
- License: MIT, Copyright (c) 2026 Yuri Smirnov; protocol and idea by zycck
  (MIT). Full notice: `plugins/sidebar/licenses/plan-progress-MIT.txt`.

## Makosh AI Account Pooler bridge bundle

- Path: `plugins/makosh-ai/src/adapters/bb/pool-bridge.bundle.generated.ts`,
  generated by `plugins/makosh-ai/scripts/build-pool-bridge.mjs` from the
  plugin's own `src/adapters/bb/pool-bridge.ts`.
- Bundles zod 4.6.7 (<https://github.com/colinhacks/zod>), MIT License,
  Copyright (c) 2025 Colin McDonnell, and the runtime of
  `@get-bb/plugin-sdk` 0.6.132 (<https://www.npmjs.com/package/@get-bb/plugin-sdk>),
  whose package declares no license; it is the same runtime BB plugin builds
  bundle into their `dist/`.

## Lucide icons in Commander design artboards

- Source: npm `lucide-static@1.82.0` (<https://lucide.dev>), SVG files
  unchanged; also embedded as data URIs in the artboard HTML.
- Paths: `plugins/commander/docs/design/v2/icons/`,
  `plugins/commander/docs/design/v2/*.html`,
  `plugins/commander/docs/design/v2/stage-2a/icons/`,
  `plugins/commander/docs/design/v2/stage-2a/*.html`. Design reference only, not
  shipped in the plugin build. The artboards name the Inter font, which is
  not vendored here.
- License: ISC, Copyright (c) 2026 Lucide Icons and Contributors (full text in
  `plugins/commander/docs/design/v2/icons/LICENSE-lucide`).

## Commander archive helper (Rust crates)

- Paths: `plugins/commander/helper/` (source, `Cargo.lock`) and the built
  `plugins/commander/bin/commander-archive-helper`, which statically links the
  crates below (macOS arm64, `cargo build --release --locked`). The helper
  source is our own; the crates are used unmodified from crates.io.
- Direct dependencies: `zip` 8.6.0 (MIT, features `deflate`, `aes-crypto`),
  `tar` 0.4.46 (MIT OR Apache-2.0, no `xattr`), `base64`, `libc`, `serde`,
  `serde_json`, `sha2`, `zeroize`; `flate2` is a dev dependency used by tests
  and, through `zip`, a normal dependency.
- List generated with `cargo metadata --locked --filter-platform
  aarch64-apple-darwin` (normal dependencies reachable from the helper);
  `scripts/check-notices.mjs` fails the build when this table and `Cargo.lock`
  disagree.

| Crate | Version | License (SPDX, as declared) |
| --- | --- | --- |
| adler2 | 2.0.1 | 0BSD OR MIT OR Apache-2.0 |
| aes | 0.9.4 | MIT OR Apache-2.0 |
| base64 | 0.22.1 | MIT OR Apache-2.0 |
| block-buffer | 0.10.4 | MIT OR Apache-2.0 |
| block-buffer | 0.12.1 | MIT OR Apache-2.0 |
| bumpalo | 3.20.4 | MIT OR Apache-2.0 |
| cfg-if | 1.0.5 | MIT OR Apache-2.0 |
| cipher | 0.5.2 | MIT OR Apache-2.0 |
| cmov | 0.5.4 | Apache-2.0 OR MIT |
| const-oid | 0.10.3 | Apache-2.0 OR MIT |
| constant_time_eq | 0.4.2 | CC0-1.0 OR MIT-0 OR Apache-2.0 |
| cpubits | 0.1.1 | MIT OR Apache-2.0 |
| cpufeatures | 0.2.17 | MIT OR Apache-2.0 |
| cpufeatures | 0.3.1 | MIT OR Apache-2.0 |
| crc32fast | 1.5.6 | MIT OR Apache-2.0 |
| crypto-common | 0.1.7 | MIT OR Apache-2.0 |
| crypto-common | 0.2.2 | MIT OR Apache-2.0 |
| ctutils | 0.4.8 | Apache-2.0 OR MIT |
| digest | 0.10.7 | MIT OR Apache-2.0 |
| digest | 0.11.3 | MIT OR Apache-2.0 |
| equivalent | 1.0.3 | Apache-2.0 OR MIT |
| filetime | 0.2.30 | MIT/Apache-2.0 |
| flate2 | 1.1.11 | MIT OR Apache-2.0 |
| generic-array | 0.14.7 | MIT |
| getrandom | 0.4.3 | MIT OR Apache-2.0 |
| hashbrown | 0.17.2 | MIT OR Apache-2.0 |
| hmac | 0.13.0 | MIT OR Apache-2.0 |
| hybrid-array | 0.4.15 | MIT OR Apache-2.0 |
| indexmap | 2.14.2 | Apache-2.0 OR MIT |
| inout | 0.2.6 | MIT OR Apache-2.0 |
| itoa | 1.0.19 | MIT OR Apache-2.0 |
| libc | 0.2.191 | MIT OR Apache-2.0 |
| log | 0.4.35 | MIT OR Apache-2.0 |
| memchr | 2.8.3 | Unlicense OR MIT |
| miniz_oxide | 0.9.1 | MIT OR Zlib OR Apache-2.0 |
| pbkdf2 | 0.13.0 | MIT OR Apache-2.0 |
| proc-macro2 | 1.0.107 | MIT OR Apache-2.0 |
| quote | 1.0.47 | MIT OR Apache-2.0 |
| serde | 1.0.229 | MIT OR Apache-2.0 |
| serde_core | 1.0.229 | MIT OR Apache-2.0 |
| serde_derive | 1.0.229 | MIT OR Apache-2.0 |
| serde_json | 1.0.154 | MIT OR Apache-2.0 |
| sha1 | 0.11.0 | MIT OR Apache-2.0 |
| sha2 | 0.10.9 | MIT OR Apache-2.0 |
| simd-adler32 | 0.3.10 | MIT |
| syn | 3.0.10 | MIT OR Apache-2.0 |
| tar | 0.4.46 | MIT OR Apache-2.0 |
| typed-path | 0.12.4 | MIT OR Apache-2.0 |
| typenum | 1.20.1 | MIT OR Apache-2.0 |
| unicode-ident | 1.0.27 | (MIT OR Apache-2.0) AND Unicode-3.0 |
| zeroize | 1.9.2 | Apache-2.0 OR MIT |
| zip | 8.6.0 | MIT |
| zlib-rs | 0.6.9 | Zlib |
| zmij | 1.0.23 | MIT |
| zopfli | 0.8.4 | Apache-2.0 |

Copyright remains with the respective crate authors; each license text is available in the crate source on crates.io.

## Commander SMB helper (Rust crates)

- Paths: `plugins/commander/smb-helper/` (source, `Cargo.lock`) and the built
  `plugins/commander/bin/commander-smb-helper`, a binary separate from the
  archive helper (ADR 0003 §2). It statically links the crates below (macOS
  arm64, `cargo build --release --locked`). The helper source is our own; the
  crates are used unmodified from crates.io.
- Direct dependencies: `smb` 0.12.1 (MIT; features `async`, `sign`, `encrypt`
  only: no compression, no Kerberos, no QUIC, no RDMA). `smb` is vendored with a
  small patch in `plugins/commander/smb-helper/vendor/smb` (`vendor/PATCH.diff`,
  `vendor/PATCHES.md`; the crate is MIT, Copyright 2025 AVIV N; the full license
  text is `plugins/commander/smb-helper/vendor/smb/LICENSE.md`, taken unchanged from
  tag `v0.12.1` of https://github.com/afiffon/smb-rs). Every other crate is used
  unmodified from crates.io, `tokio`,
  `futures-util`, `serde_json`, `zeroize`.
- `ring` (ISC, with parts under the OpenSSL and SSLeay licenses) is named in
  `Cargo.lock` because optional features of `smb` and `sspi` list it, but it is
  NOT in the dependency graph of this build (`cargo tree --target
  aarch64-apple-darwin -i ring` prints nothing) and is not linked; if a later
  feature change brings it in, its ISC license text and the OpenSSL/SSLeay
  notices must be added here in the same change.
- Where the table says `MIT/Apache-2.0` it is the crate's own declaration of a
  dual license; `r-efi` and the other crates that offer a choice are used under
  MIT (or Apache-2.0 where MIT is not offered).
- List generated with `cargo tree --locked -e normal --target
  aarch64-apple-darwin` (crates linked into the helper);
  `scripts/check-notices.mjs` fails the build when this table and `Cargo.lock`
  disagree.

| Crate | Version | License (SPDX, as declared) |
| --- | --- | --- |
| addchain | 0.2.2 | MIT OR Apache-2.0 |
| aead | 0.6.1 | MIT OR Apache-2.0 |
| aes | 0.9.4 | MIT OR Apache-2.0 |
| aes-gcm | 0.11.1 | Apache-2.0 OR MIT |
| array-init | 2.1.0 | MIT OR Apache-2.0 |
| async-dnssd | 0.5.1 | MIT |
| async-recursion | 1.2.0 | MIT OR Apache-2.0 |
| base16ct | 1.0.0 | Apache-2.0 OR MIT |
| base64 | 0.22.1 | MIT OR Apache-2.0 |
| base64 | 0.23.1 | MIT OR Apache-2.0 |
| base64ct | 1.8.3 | Apache-2.0 OR MIT |
| binrw | 0.15.2 | MIT |
| binrw_derive | 0.15.2 | MIT |
| bitflags | 1.3.2 | MIT/Apache-2.0 |
| bitflags | 2.13.2 | MIT OR Apache-2.0 |
| bitvec | 1.1.1 | MIT |
| block-buffer | 0.10.4 | MIT OR Apache-2.0 |
| block-buffer | 0.12.1 | MIT OR Apache-2.0 |
| block-padding | 0.4.2 | MIT OR Apache-2.0 |
| bytemuck | 1.25.2 | Zlib OR Apache-2.0 OR MIT |
| byteorder | 1.5.0 | Unlicense OR MIT |
| bytes | 1.12.2 | MIT |
| cbc | 0.2.1 | MIT OR Apache-2.0 |
| ccm | 0.6.1 | Apache-2.0 OR MIT |
| cfg-if | 1.0.5 | MIT OR Apache-2.0 |
| chacha20 | 0.10.2 | MIT OR Apache-2.0 |
| cipher | 0.5.2 | MIT OR Apache-2.0 |
| cmac | 0.8.0 | MIT OR Apache-2.0 |
| cmov | 0.5.4 | Apache-2.0 OR MIT |
| const-oid | 0.10.3 | Apache-2.0 OR MIT |
| cpubits | 0.1.1 | MIT OR Apache-2.0 |
| cpufeatures | 0.3.1 | MIT OR Apache-2.0 |
| crypto-bigint | 0.7.11 | Apache-2.0 OR MIT |
| crypto-common | 0.1.7 | MIT OR Apache-2.0 |
| crypto-common | 0.2.2 | MIT OR Apache-2.0 |
| crypto-mac | 0.11.0 | MIT OR Apache-2.0 |
| crypto-primes | 0.7.2 | Apache-2.0 OR MIT |
| ctr | 0.10.1 | MIT OR Apache-2.0 |
| ctutils | 0.4.8 | Apache-2.0 OR MIT |
| curve25519-dalek | 5.0.0-rc.1 | BSD-3-Clause |
| dbl | 0.5.0 | MIT OR Apache-2.0 |
| der | 0.8.3 | Apache-2.0 OR MIT |
| deranged | 0.5.9 | MIT OR Apache-2.0 |
| des | 0.9.0 | MIT OR Apache-2.0 |
| digest | 0.10.7 | MIT OR Apache-2.0 |
| digest | 0.11.3 | MIT OR Apache-2.0 |
| displaydoc | 0.2.7 | MIT OR Apache-2.0 |
| ecdsa | 0.17.0-rc.22 | Apache-2.0 OR MIT |
| ed25519 | 3.0.0 | Apache-2.0 OR MIT |
| ed25519-dalek | 3.0.0-rc.1 | BSD-3-Clause |
| either | 1.19.0 | MIT OR Apache-2.0 |
| elliptic-curve | 0.14.3 | Apache-2.0 OR MIT |
| ff | 0.14.0 | MIT/Apache-2.0 |
| form_urlencoded | 1.2.3 | MIT OR Apache-2.0 |
| funty | 2.0.0 | MIT |
| futures | 0.3.34 | MIT OR Apache-2.0 |
| futures-channel | 0.3.34 | MIT OR Apache-2.0 |
| futures-core | 0.3.34 | MIT OR Apache-2.0 |
| futures-executor | 0.3.34 | MIT OR Apache-2.0 |
| futures-io | 0.3.34 | MIT OR Apache-2.0 |
| futures-macro | 0.3.34 | MIT OR Apache-2.0 |
| futures-sink | 0.3.34 | MIT OR Apache-2.0 |
| futures-task | 0.3.34 | MIT OR Apache-2.0 |
| futures-util | 0.3.34 | MIT OR Apache-2.0 |
| generic-array | 0.14.7 | MIT |
| getrandom | 0.2.17 | MIT OR Apache-2.0 |
| getrandom | 0.3.4 | MIT OR Apache-2.0 |
| getrandom | 0.4.3 | MIT OR Apache-2.0 |
| ghash | 0.6.0 | Apache-2.0 OR MIT |
| group | 0.14.0 | MIT/Apache-2.0 |
| hex | 0.4.3 | MIT OR Apache-2.0 |
| hkdf | 0.13.0 | MIT OR Apache-2.0 |
| hmac | 0.13.0 | MIT OR Apache-2.0 |
| hybrid-array | 0.4.15 | MIT OR Apache-2.0 |
| icu_collections | 2.4.0 | Unicode-3.0 |
| icu_locale_core | 2.4.0 | Unicode-3.0 |
| icu_normalizer | 2.4.0 | Unicode-3.0 |
| icu_normalizer_data | 2.4.0 | Unicode-3.0 |
| icu_properties | 2.4.0 | Unicode-3.0 |
| icu_properties_data | 2.4.0 | Unicode-3.0 |
| icu_provider | 2.4.0 | Unicode-3.0 |
| idna | 1.1.0 | MIT OR Apache-2.0 |
| idna_adapter | 1.2.2 | Apache-2.0 OR MIT |
| inout | 0.2.6 | MIT OR Apache-2.0 |
| itoa | 1.0.19 | MIT OR Apache-2.0 |
| kbkdf | 0.1.0-rc.1 | MIT OR Apache-2.0 |
| keccak | 0.2.2 | Apache-2.0 OR MIT |
| libc | 0.2.191 | MIT OR Apache-2.0 |
| litemap | 0.8.3 | Unicode-3.0 |
| log | 0.4.35 | MIT OR Apache-2.0 |
| maybe-async | 0.2.11 | MIT |
| md-5 | 0.11.0 | MIT OR Apache-2.0 |
| md4 | 0.10.2 | MIT OR Apache-2.0 |
| memchr | 2.8.3 | Unlicense OR MIT |
| mio | 1.2.5 | MIT |
| modular-bitfield | 0.11.2 | MIT/Apache-2.0 |
| modular-bitfield-impl | 0.11.2 | MIT/Apache-2.0 |
| num-bigint | 0.3.3 | MIT OR Apache-2.0 |
| num-conv | 0.2.2 | MIT OR Apache-2.0 |
| num-derive | 0.4.2 | MIT OR Apache-2.0 |
| num-integer | 0.1.47 | MIT OR Apache-2.0 |
| num-traits | 0.2.19 | MIT OR Apache-2.0 |
| oid | 0.2.1 | MIT OR Apache-2.0 |
| once_cell | 1.21.4 | MIT OR Apache-2.0 |
| owo-colors | 4.4.2 | MIT |
| p256 | 0.14.0-rc.14 | Apache-2.0 OR MIT |
| p384 | 0.14.0-rc.14 | Apache-2.0 OR MIT |
| p521 | 0.14.0-rc.14 | Apache-2.0 OR MIT |
| pastey | 0.1.1 | MIT OR Apache-2.0 |
| pbkdf2 | 0.13.0 | MIT OR Apache-2.0 |
| pem-rfc7468 | 1.0.0 | Apache-2.0 OR MIT |
| percent-encoding | 2.3.2 | MIT OR Apache-2.0 |
| picky | 7.0.0-rc.25 | MIT OR Apache-2.0 |
| picky-asn1 | 0.10.2 | MIT OR Apache-2.0 |
| picky-asn1-der | 0.5.7 | MIT OR Apache-2.0 |
| picky-asn1-x509 | 0.15.6 | MIT OR Apache-2.0 |
| picky-krb | 0.12.4 | MIT OR Apache-2.0 |
| pin-project-lite | 0.2.18 | Apache-2.0 OR MIT |
| pin-utils | 0.1.1 | MIT OR Apache-2.0 |
| pkcs1 | 0.8.0-rc.4 | Apache-2.0 OR MIT |
| pkcs8 | 0.11.0 | Apache-2.0 OR MIT |
| polyval | 0.7.3 | Apache-2.0 OR MIT |
| potential_utf | 0.1.6 | Unicode-3.0 |
| powerfmt | 0.2.1 | MIT OR Apache-2.0 |
| ppv-lite86 | 0.2.21 | MIT OR Apache-2.0 |
| primefield | 0.14.0 | Apache-2.0 OR MIT |
| primeorder | 0.14.0-rc.14 | Apache-2.0 OR MIT |
| proc-macro2 | 1.0.107 | MIT OR Apache-2.0 |
| quote | 1.0.47 | MIT OR Apache-2.0 |
| radium | 0.7.0 | MIT |
| rand | 0.10.4 | MIT OR Apache-2.0 |
| rand | 0.8.8 | MIT OR Apache-2.0 |
| rand_chacha | 0.3.1 | MIT OR Apache-2.0 |
| rand_core | 0.10.1 | MIT OR Apache-2.0 |
| rand_core | 0.6.4 | MIT OR Apache-2.0 |
| rfc6979 | 0.6.0-pre.0 | Apache-2.0 OR MIT |
| rsa | 0.10.0-rc.18 | MIT OR Apache-2.0 |
| rustcrypto-ff | 0.14.0-rc.1 | MIT/Apache-2.0 |
| rustcrypto-ff_derive | 0.14.0-rc.0 | MIT/Apache-2.0 |
| rustcrypto-group | 0.14.0-rc.1 | MIT/Apache-2.0 |
| sec1 | 0.8.1 | Apache-2.0 OR MIT |
| serde | 1.0.229 | MIT OR Apache-2.0 |
| serde_bytes | 0.11.19 | MIT OR Apache-2.0 |
| serde_core | 1.0.229 | MIT OR Apache-2.0 |
| serde_derive | 1.0.229 | MIT OR Apache-2.0 |
| serde_json | 1.0.154 | MIT OR Apache-2.0 |
| sha1 | 0.11.0 | MIT OR Apache-2.0 |
| sha2 | 0.11.2 | MIT OR Apache-2.0 |
| sha3 | 0.12.0 | MIT OR Apache-2.0 |
| signature | 3.0.0 | Apache-2.0 OR MIT |
| slab | 0.4.12 | MIT |
| smallvec | 1.16.6 | MIT OR Apache-2.0 |
| smb | 0.12.1 | MIT |
| smb-dtyp | 0.12.1 | MIT |
| smb-dtyp-derive | 0.12.1 | MIT |
| smb-fscc | 0.12.1 | MIT |
| smb-msg | 0.12.1 | MIT |
| smb-msg-derive | 0.12.1 | MIT |
| smb-rpc | 0.12.1 | MIT |
| smb-transport | 0.12.1 | MIT |
| socket2 | 0.6.5 | MIT OR Apache-2.0 |
| spki | 0.8.1 | Apache-2.0 OR MIT |
| sponge-cursor | 0.1.0 | MIT OR Apache-2.0 |
| sspi | 0.21.3 | MIT OR Apache-2.0 |
| stable_deref_trait | 1.2.1 | MIT OR Apache-2.0 |
| static_assertions | 1.1.0 | MIT OR Apache-2.0 |
| subtle | 2.6.1 | BSD-3-Clause |
| syn | 1.0.109 | MIT OR Apache-2.0 |
| syn | 2.0.119 | MIT OR Apache-2.0 |
| syn | 3.0.10 | MIT OR Apache-2.0 |
| synstructure | 0.14.0 | MIT |
| tap | 1.0.1 | MIT |
| thiserror | 2.0.21 | MIT OR Apache-2.0 |
| thiserror-impl | 2.0.21 | MIT OR Apache-2.0 |
| time | 0.3.55 | MIT OR Apache-2.0 |
| time-core | 0.1.9 | MIT OR Apache-2.0 |
| time-macros | 0.2.32 | MIT OR Apache-2.0 |
| tinystr | 0.8.5 | Unicode-3.0 |
| tokio | 1.54.1 | MIT |
| tokio-macros | 2.7.2 | MIT |
| tokio-stream | 0.1.19 | MIT |
| tokio-util | 0.7.20 | MIT |
| tracing | 0.1.44 | MIT |
| tracing-attributes | 0.1.31 | MIT |
| tracing-core | 0.1.36 | MIT |
| typenum | 1.20.1 | MIT OR Apache-2.0 |
| unicode-ident | 1.0.27 | (MIT OR Apache-2.0) AND Unicode-3.0 |
| universal-hash | 0.6.1 | MIT OR Apache-2.0 |
| url | 2.5.9 | MIT OR Apache-2.0 |
| utf8_iter | 1.1.0 | Apache-2.0 OR MIT |
| utf_types | 1.0.0 | Apache-2.0 OR MIT |
| uuid | 1.29.3 | Apache-2.0 OR MIT |
| widestring | 1.2.1 | MIT OR Apache-2.0 |
| writeable | 0.6.4 | Unicode-3.0 |
| wyz | 0.5.1 | MIT |
| x25519-dalek | 3.0.0-rc.1 | BSD-3-Clause |
| yoke | 0.8.4 | Unicode-3.0 |
| yoke-derive | 0.8.4 | Unicode-3.0 |
| zerocopy | 0.8.66 | BSD-2-Clause OR Apache-2.0 OR MIT |
| zerofrom | 0.1.8 | Unicode-3.0 |
| zerofrom-derive | 0.1.8 | Unicode-3.0 |
| zeroize | 1.9.2 | Apache-2.0 OR MIT |
| zeroize_derive | 1.5.0 | Apache-2.0 OR MIT |
| zerotrie | 0.2.5 | Unicode-3.0 |
| zerovec | 0.11.9 | Unicode-3.0 |
| zerovec-derive | 0.11.7 | Unicode-3.0 |
| zmij | 1.0.23 | MIT |

Copyright remains with the respective crate authors; each license text is available in the crate source on crates.io.

## Commander archive helper checksum check

- Path: `plugins/commander/src/adapters/bb/archive-helper-integrity.ts` and its
  test, ported from `plugins/remote-hub/src/adapters/bb/helper-integrity.ts`
  in this repository (same owner, same license) with the helper name changed.

## Dockside

Imported from https://github.com/MateoCerquetella/bb-plugins.git at `e8736f3858d0a544b70573ddbc92db0291faed53` into `plugins/dockside` under its MIT license.

## Fast Split

Imported from https://github.com/dmitriikapustin/bb-plugins-by-kapustin.git at `d862257ba1fafc9b400c06ad9bf6e6b7b9c5f40c` into `plugins/fast-split` under its MIT license.

## Cascade

Imported from https://github.com/SawyerHood/sawyer-plugins at `8b535729dd2251ceb293c7caf74e43e477f942a3` into `plugins/cascade` under its MIT license.

## Commander S3 provider (npm packages)

- Used by: `plugins/commander/src/adapters/bb/s3-client.ts`, `s3-provider.ts`, `s3-probe.ts`; declared in
  `plugins/commander/package.json` (`@aws-sdk/client-s3` 3.1179.0, `@smithy/node-http-handler` 4.14.2) and locked in
  `plugins/commander/package-lock.json`. Not copied: they are installed as dependencies and bundled by `bb plugin build`.
- Licenses: Apache-2.0 (the AWS SDK for JavaScript v3 and Smithy packages, Copyright Amazon.com, Inc. or its affiliates; the
  full text is `LICENSE` in each package), MIT (`bowser`, Copyright 2015 Dustin Diaz), 0BSD (`tslib`, Copyright (c) Microsoft
  Corporation). The production closure of the two direct dependencies is this table, from the lockfile:

| Package | Version | License |
|---|---|---|
| @aws-sdk/checksums | 3.1002.7 | Apache-2.0 |
| @aws-sdk/client-s3 | 3.1179.0 | Apache-2.0 |
| @aws-sdk/core | 3.981.2 | Apache-2.0 |
| @aws-sdk/credential-provider-env | 3.972.86 | Apache-2.0 |
| @aws-sdk/credential-provider-http | 3.972.88 | Apache-2.0 |
| @aws-sdk/credential-provider-ini | 3.973.32 | Apache-2.0 |
| @aws-sdk/credential-provider-login | 3.972.94 | Apache-2.0 |
| @aws-sdk/credential-provider-node | 3.972.99 | Apache-2.0 |
| @aws-sdk/credential-provider-process | 3.972.86 | Apache-2.0 |
| @aws-sdk/credential-provider-sso | 3.973.30 | Apache-2.0 |
| @aws-sdk/credential-provider-web-identity | 3.972.92 | Apache-2.0 |
| @aws-sdk/middleware-sdk-s3 | 3.972.92 | Apache-2.0 |
| @aws-sdk/nested-clients | 3.998.5 | Apache-2.0 |
| @aws-sdk/signature-v4-multi-region | 3.996.52 | Apache-2.0 |
| @aws-sdk/token-providers | 3.1177.0 | Apache-2.0 |
| @aws-sdk/types | 3.975.1 | Apache-2.0 |
| @aws-sdk/xml-builder | 3.972.43 | Apache-2.0 |
| @aws/lambda-invoke-store | 0.3.0 | Apache-2.0 |
| @smithy/core | 3.41.1 | Apache-2.0 |
| @smithy/credential-provider-imds | 4.5.2 | Apache-2.0 |
| @smithy/fetch-http-handler | 5.8.1 | Apache-2.0 |
| @smithy/node-http-handler | 4.14.2 | Apache-2.0 |
| @smithy/signature-v4 | 5.7.5 | Apache-2.0 |
| @smithy/types | 4.20.0 | Apache-2.0 |
| bowser | 2.15.1 | MIT |
| tslib | 2.9.1 | 0BSD |

## unpdf in Ledger (npm package)

- Used by: `plugins/ledger/src/adapters/bb/payroll/pdf-text.ts` (text of statement and payslip PDFs on the plugin
  server); declared in `plugins/ledger/package.json` (`unpdf` 2.2.3, exact) and locked in
  `plugins/ledger/package-lock.json`. Not copied: it is installed as a dependency and bundled into
  `plugins/ledger/dist/server.js` by `bb plugin build`; it runs only in a child process that the server forks from
  that file to read one PDF. It has no dependencies of its own; its optional peers `pdfjs-dist` and `@napi-rs/canvas`
  are not installed, and Ledger only reads text (no rendering).
- License: MIT, Copyright (c) 2023-PRESENT Johann Schopplich (`node_modules/unpdf/LICENSE`).
- unpdf ships a serverless build of pdf.js (Apache-2.0, Copyright Mozilla Foundation; the full license is the Apache
  License 2.0 reproduced under "Velo" above) with the PDFium JBIG2 decoder (BSD-3-Clause, Copyright The PDFium Authors)
  and OpenJPEG (BSD-2-Clause). Their texts ship as `node_modules/unpdf/dist/licenses/LICENSE_PDFJS`,
  `LICENSE_JBIG2`, `LICENSE_OPENJPEG`, `LICENSE_PDFJS_JBIG2` and `LICENSE_PDFJS_OPENJPEG`.

## Commander FTP/FTPS provider (npm package)

- Used by: `plugins/commander/src/adapters/bb/ftp-session.ts`, `ftp-provider.ts`, `ftp-probe.ts`; declared in
  `plugins/commander/package.json` (`basic-ftp` 6.2.6) and locked in `plugins/commander/package-lock.json`. Not copied: it is
  installed as a dependency and bundled by `bb plugin build`. It has no dependencies of its own.
- License: MIT, Copyright (c) 2019 Patrick Juchli (the full text is `LICENSE.txt` in the package).

## Commander WebDAV provider (npm packages)

- Used by: `plugins/commander/src/adapters/bb/webdav-xml.ts`; declared in `plugins/commander/package.json`
  (`fast-xml-parser` 5.12.1) and locked in `plugins/commander/package-lock.json`. Not copied: installed as a dependency and
  bundled by `bb plugin build`.
- License: MIT for all of them (`fast-xml-parser`, Copyright (c) 2017 Amit Kumar Gupta; the full text is `LICENSE` in each
  package). The production closure of the direct dependency, from the lockfile:

| Package | Version | License |
|---|---|---|
| fast-xml-parser | 5.12.1 | MIT |
| @nodable/entities | 3.1.0 | MIT |
| anynum | 1.0.1 | MIT |
| fast-xml-builder | 1.3.2 | MIT |
| is-unsafe | 2.0.3 | MIT |
| path-expression-matcher | 1.6.2 | MIT |
| strnum | 2.5.1 | MIT |
| xml-naming | 0.3.1 | MIT |

## Commander extension package installer (npm packages)

- Used by `plugins/commander/src/adapters/bb/extension-install.ts` to read package archives.
  Direct dependencies are declared in `plugins/commander/package.json` and the closure is locked in
  `plugins/commander/package-lock.json`. License texts are distributed with the upstream packages.

| Package | Version | License |
|---|---|---|
| yauzl | 3.4.0 | MIT |
| tar-stream | 3.3.0 | MIT |
| @types/yauzl | 3.4.0 | MIT |
| @types/tar-stream | 3.1.5 | MIT |
| pend | 1.2.0 | MIT |
| fast-fifo | 1.3.2 | MIT |
| streamx | 2.28.1 | MIT |
| teex | 1.0.1 | MIT |
| b4a | 1.9.0 | Apache-2.0 |
| bare-buffer | 3.7.3 | Apache-2.0 |
| bare-events | 2.9.2 | Apache-2.0 |
| bare-fs | 4.8.7 | Apache-2.0 |
| bare-path | 3.1.3 | Apache-2.0 |
| bare-stream | 2.13.4 | Apache-2.0 |
| bare-url | 2.5.8 | Apache-2.0 |
| events-universal | 1.0.1 | Apache-2.0 |
| text-decoder | 1.2.7 | Apache-2.0 |

## Commander Extension SDK (TypeScript)

The SDK bundles [Zod](https://github.com/colinhacks/zod) under the MIT license.

MIT License

Copyright (c) 2025 Colin McDonnell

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

## Commander source viewer (TypeScript)

The example vendors the core and selected grammars of [PrismJS 1.30.0](https://github.com/PrismJS/prism/tree/v1.30.0) from its npm distribution (MIT). The Node bundle also includes Zod (MIT), whose full license is in the Commander Extension SDK section above.

MIT LICENSE

Copyright (c) 2012 Lea Verou

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

## Commander Binary Viewer (Rust crates)

Зависимости отдельного примера `plugins/commander/extensions/binary-viewer`.
Сборка добавляет полные тексты лицензий в `THIRD_PARTY_NOTICES` пакета.
Тестовые файлы созданы для этого репозитория и распространяются по его лицензии MIT.

| Crate | Version | License |
| --- | --- | --- |
| base64 | 0.22.1 | MIT OR Apache-2.0 |
| itoa | 1.0.19 | MIT OR Apache-2.0 |
| libc | 0.2.191 | MIT OR Apache-2.0 |
| memchr | 2.8.3 | Unlicense OR MIT |
| object | 0.39.1 | Apache-2.0 OR MIT |
| proc-macro2 | 1.0.107 | MIT OR Apache-2.0 |
| quote | 1.0.47 | MIT OR Apache-2.0 |
| serde | 1.0.229 | MIT OR Apache-2.0 |
| serde_core | 1.0.229 | MIT OR Apache-2.0 |
| serde_derive | 1.0.229 | MIT OR Apache-2.0 |
| serde_json | 1.0.154 | MIT OR Apache-2.0 |
| syn | 3.0.10 | MIT OR Apache-2.0 |
| unicode-ident | 1.0.27 | (MIT OR Apache-2.0) AND Unicode-3.0 |
| zmij | 1.0.23 | MIT |

## Commander Git provider example

`plugins/commander/extensions/git-provider` bundles the in-repository Commander
Extension SDK and Zod (MIT, full text in the SDK section above and in
`dist/THIRD_PARTY_NOTICES` beside the example bundle). The build uses
Commander's existing Rolldown development dependency (MIT). The package calls
the host's Git executable as a separate process and does not distribute Git.

## Open in Window

Chris Sells, csells/bb-plugins, open-in-window/v0.1.0. MIT license: [license text](licenses/csells--bb-plugins/LICENSE).

## Inter (Ledger printed invoice, form 2)

- Source: <https://github.com/rsms/inter>, official release `v4.1`
  (<https://github.com/rsms/inter/releases/download/v4.1/Inter-4.1.zip>, sha256
  `9883fdd4a49d4fb66bd8177ba6625ef9a64aa45899767dde3d36aa425756b11e`), static TTF files, unmodified:
  - `extras/ttf/Inter-Regular.ttf` — sha256 `40d692fce188e4471e2b3cba937be967878f631ad3ebbbdcd587687c7ebe0c82`;
  - `extras/ttf/Inter-SemiBold.ttf` — sha256 `78a843fade9d4612a5567302fb595b56976eb5fcebf4fea5a5912d638bafcde3`;
  - `LICENSE.txt` — sha256 `262481e844521b326f5ecd053e59b98c8b2da78c8ee1bdbb6e8174305e54935a`.
- Paths: `plugins/ledger/assets/fonts/Inter-Regular.ttf`, `plugins/ledger/assets/fonts/Inter-SemiBold.ttf`, the license
  `plugins/ledger/assets/fonts/Inter-LICENSE.txt`, and the same bytes as base64 in
  `plugins/ledger/src/adapters/bb/billing/inter.ts` (generated by `plugins/ledger/tools/inter-module.mjs`). Printed
  invoices of form 2 embed a subset of their glyphs.
- License: SIL Open Font License, Version 1.1:

    Copyright (c) 2016 The Inter Project Authors (https://github.com/rsms/inter)

    This Font Software is licensed under the SIL Open Font License, Version 1.1.
    This license is copied below, and is also available with a FAQ at:
    http://scripts.sil.org/OFL

    -----------------------------------------------------------
    SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
    -----------------------------------------------------------

    PREAMBLE
    The goals of the Open Font License (OFL) are to stimulate worldwide
    development of collaborative font projects, to support the font creation
    efforts of academic and linguistic communities, and to provide a free and
    open framework in which fonts may be shared and improved in partnership
    with others.

    The OFL allows the licensed fonts to be used, studied, modified and
    redistributed freely as long as they are not sold by themselves. The
    fonts, including any derivative works, can be bundled, embedded,
    redistributed and/or sold with any software provided that any reserved
    names are not used by derivative works. The fonts and derivatives,
    however, cannot be released under any other type of license. The
    requirement for fonts to remain under this license does not apply
    to any document created using the fonts or their derivatives.

    DEFINITIONS
    "Font Software" refers to the set of files released by the Copyright
    Holder(s) under this license and clearly marked as such. This may
    include source files, build scripts and documentation.

    "Reserved Font Name" refers to any names specified as such after the
    copyright statement(s).

    "Original Version" refers to the collection of Font Software components as
    distributed by the Copyright Holder(s).

    "Modified Version" refers to any derivative made by adding to, deleting,
    or substituting -- in part or in whole -- any of the components of the
    Original Version, by changing formats or by porting the Font Software to a
    new environment.

    "Author" refers to any designer, engineer, programmer, technical
    writer or other person who contributed to the Font Software.

    PERMISSION AND CONDITIONS
    Permission is hereby granted, free of charge, to any person obtaining
    a copy of the Font Software, to use, study, copy, merge, embed, modify,
    redistribute, and sell modified and unmodified copies of the Font
    Software, subject to the following conditions:

    1) Neither the Font Software nor any of its individual components,
    in Original or Modified Versions, may be sold by itself.

    2) Original or Modified Versions of the Font Software may be bundled,
    redistributed and/or sold with any software, provided that each copy
    contains the above copyright notice and this license. These can be
    included either as stand-alone text files, human-readable headers or
    in the appropriate machine-readable metadata fields within text or
    binary files as long as those fields can be easily viewed by the user.

    3) No Modified Version of the Font Software may use the Reserved Font
    Name(s) unless explicit written permission is granted by the corresponding
    Copyright Holder. This restriction only applies to the primary font name as
    presented to the users.

    4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
    Software shall not be used to promote, endorse or advertise any
    Modified Version, except to acknowledge the contribution(s) of the
    Copyright Holder(s) and the Author(s) or with their explicit written
    permission.

    5) The Font Software, modified or unmodified, in part or in whole,
    must be distributed entirely under this license, and must not be
    distributed under any other license. The requirement for fonts to
    remain under this license does not apply to any document created
    using the Font Software.

    TERMINATION
    This license becomes null and void if any of the above conditions are
    not met.

    DISCLAIMER
    THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
    EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
    MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
    OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
    COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
    INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
    DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
    FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
    OTHER DEALINGS IN THE FONT SOFTWARE.

## DejaVu Sans (Ledger printed forms)

- Source: <https://github.com/dejavu-fonts/dejavu-fonts>, release `version_2_37`,
  `dejavu-fonts-ttf-2.37.zip`, file `ttf/DejaVuSans.ttf` (sha256
  `7da195a74c55bef988d0d48f9508bd5d849425c1770dba5d7bfc6ce9ed848954`), unmodified.
- Paths: `plugins/ledger/assets/fonts/DejaVuSans.ttf`, its license
  `plugins/ledger/assets/fonts/DejaVuSans-LICENSE.txt`, and the same bytes as base64 in
  `plugins/ledger/src/adapters/bb/billing/dejavu-sans.ts` (generated by
  `plugins/ledger/tools/font-module.mjs`). Printed PDFs embed a subset of its glyphs.
- License: Bitstream Vera Fonts license with DejaVu changes in the public domain;
  Arev Fonts license for the Arev additions:

    Fonts are (c) Bitstream (see below). DejaVu changes are in public domain.
    Glyphs imported from Arev fonts are (c) Tavmjong Bah (see below)


    Bitstream Vera Fonts Copyright
    ------------------------------

    Copyright (c) 2003 by Bitstream, Inc. All Rights Reserved. Bitstream Vera is
    a trademark of Bitstream, Inc.

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of the fonts accompanying this license ("Fonts") and associated
    documentation files (the "Font Software"), to reproduce and distribute the
    Font Software, including without limitation the rights to use, copy, merge,
    publish, distribute, and/or sell copies of the Font Software, and to permit
    persons to whom the Font Software is furnished to do so, subject to the
    following conditions:

    The above copyright and trademark notices and this permission notice shall
    be included in all copies of one or more of the Font Software typefaces.

    The Font Software may be modified, altered, or added to, and in particular
    the designs of glyphs or characters in the Fonts may be modified and
    additional glyphs or characters may be added to the Fonts, only if the fonts
    are renamed to names not containing either the words "Bitstream" or the word
    "Vera".

    This License becomes null and void to the extent applicable to Fonts or Font
    Software that has been modified and is distributed under the "Bitstream
    Vera" names.

    The Font Software may be sold as part of a larger software package but no
    copy of one or more of the Font Software typefaces may be sold by itself.

    THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
    OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF COPYRIGHT, PATENT,
    TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL BITSTREAM OR THE GNOME
    FOUNDATION BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, INCLUDING
    ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL DAMAGES,
    WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF
    THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM OTHER DEALINGS IN THE
    FONT SOFTWARE.

    Except as contained in this notice, the names of Gnome, the Gnome
    Foundation, and Bitstream Inc., shall not be used in advertising or
    otherwise to promote the sale, use or other dealings in this Font Software
    without prior written authorization from the Gnome Foundation or Bitstream
    Inc., respectively. For further information, contact: fonts at gnome dot
    org.

    Arev Fonts Copyright
    ------------------------------

    Copyright (c) 2006 by Tavmjong Bah. All Rights Reserved.

    Permission is hereby granted, free of charge, to any person obtaining
    a copy of the fonts accompanying this license ("Fonts") and
    associated documentation files (the "Font Software"), to reproduce
    and distribute the modifications to the Bitstream Vera Font Software,
    including without limitation the rights to use, copy, merge, publish,
    distribute, and/or sell copies of the Font Software, and to permit
    persons to whom the Font Software is furnished to do so, subject to
    the following conditions:

    The above copyright and trademark notices and this permission notice
    shall be included in all copies of one or more of the Font Software
    typefaces.

    The Font Software may be modified, altered, or added to, and in
    particular the designs of glyphs or characters in the Fonts may be
    modified and additional glyphs or characters may be added to the
    Fonts, only if the fonts are renamed to names not containing either
    the words "Tavmjong Bah" or the word "Arev".

    This License becomes null and void to the extent applicable to Fonts
    or Font Software that has been modified and is distributed under the 
    "Tavmjong Bah Arev" names.

    The Font Software may be sold as part of a larger software package but
    no copy of one or more of the Font Software typefaces may be sold by
    itself.

    THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
    EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
    MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
    OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL
    TAVMJONG BAH BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
    INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
    DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
    FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
    OTHER DEALINGS IN THE FONT SOFTWARE.

    Except as contained in this notice, the name of Tavmjong Bah shall not
    be used in advertising or otherwise to promote the sale, use or other
    dealings in this Font Software without prior written authorization
    from Tavmjong Bah. For further information, contact: tavmjong @ free
    . fr.

    TeX Gyre DJV Math
    -----------------
    Fonts are (c) Bitstream (see below). DejaVu changes are in public domain.

    Math extensions done by B. Jackowski, P. Strzelczyk and P. Pianowski
    (on behalf of TeX users groups) are in public domain.

    Letters imported from Euler Fraktur from AMSfonts are (c) American
    Mathematical Society (see below).
    Bitstream Vera Fonts Copyright
    Copyright (c) 2003 by Bitstream, Inc. All Rights Reserved. Bitstream Vera
    is a trademark of Bitstream, Inc.

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of the fonts accompanying this license (“Fonts”) and associated
    documentation
    files (the “Font Software”), to reproduce and distribute the Font Software,
    including without limitation the rights to use, copy, merge, publish,
    distribute,
    and/or sell copies of the Font Software, and to permit persons  to whom
    the Font Software is furnished to do so, subject to the following
    conditions:

    The above copyright and trademark notices and this permission notice
    shall be
    included in all copies of one or more of the Font Software typefaces.

    The Font Software may be modified, altered, or added to, and in particular
    the designs of glyphs or characters in the Fonts may be modified and
    additional
    glyphs or characters may be added to the Fonts, only if the fonts are
    renamed
    to names not containing either the words “Bitstream” or the word “Vera”.

    This License becomes null and void to the extent applicable to Fonts or
    Font Software
    that has been modified and is distributed under the “Bitstream Vera”
    names.

    The Font Software may be sold as part of a larger software package but
    no copy
    of one or more of the Font Software typefaces may be sold by itself.

    THE FONT SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS
    OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF COPYRIGHT, PATENT,
    TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL BITSTREAM OR THE GNOME
    FOUNDATION
    BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, INCLUDING ANY GENERAL,
    SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL DAMAGES, WHETHER IN AN
    ACTION
    OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF THE USE OR
    INABILITY TO USE
    THE FONT SOFTWARE OR FROM OTHER DEALINGS IN THE FONT SOFTWARE.
    Except as contained in this notice, the names of GNOME, the GNOME
    Foundation,
    and Bitstream Inc., shall not be used in advertising or otherwise to promote
    the sale, use or other dealings in this Font Software without prior written
    authorization from the GNOME Foundation or Bitstream Inc., respectively.
    For further information, contact: fonts at gnome dot org.

    AMSFonts (v. 2.2) copyright

    The PostScript Type 1 implementation of the AMSFonts produced by and
    previously distributed by Blue Sky Research and Y&Y, Inc. are now freely
    available for general use. This has been accomplished through the
    cooperation
    of a consortium of scientific publishers with Blue Sky Research and Y&Y.
    Members of this consortium include:

    Elsevier Science IBM Corporation Society for Industrial and Applied
    Mathematics (SIAM) Springer-Verlag American Mathematical Society (AMS)

    In order to assure the authenticity of these fonts, copyright will be
    held by
    the American Mathematical Society. This is not meant to restrict in any way
    the legitimate use of the fonts, such as (but not limited to) electronic
    distribution of documents containing these fonts, inclusion of these fonts
    into other public domain or commercial font collections or computer
    applications, use of the outline data to create derivative fonts and/or
    faces, etc. However, the AMS does require that the AMS copyright notice be
    removed from any derivative versions of the fonts which have been altered in
    any way. In addition, to ensure the fidelity of TeX documents using Computer
    Modern fonts, Professor Donald Knuth, creator of the Computer Modern faces,
    has requested that any alterations which yield different font metrics be
    given a different name.

    $Id$

## Agent Plugins and Read Aloud local updates

Agent Plugins integrates the 0.5.0 update from [patleeman/bb-plugins](https://github.com/patleeman/bb-plugins/tree/7c571582d2c94f557a99be391a5946e992ce546a/packages/bb-plugin-agent-plugins).
Read Aloud local ports the audio chunk validation, download and recovery code and the standalone TypeScript settings from [csells/bb-plugins](https://github.com/csells/bb-plugins/tree/908e99bb89b28ddd075797fdf2ec73a8204ff3a1/plugins/read-aloud). See [the local integration notes](plugins/read-aloud-local/LOCAL_FORK.md) and [the upstream license](licenses/csells--bb-plugins/LICENSE).

## Russian

- Source: <https://github.com/g94590/bb-plugin-russian>, revision `ca7f08af5457563211f6957dab65e36d0bf519c0`.
- Path: `plugins/russian/`.
- License: MIT, copyright (c) 2026 Vitalli Fotich. See [the retained license](plugins/russian/LICENSE).

## Lucide icons in the Makosh Composer visual stand

- Source: npm `lucide-static` (<https://lucide.dev>), 29 SVG files unchanged,
  copied from the Composer reference artboard.
- Path: `plugins/composer/stand/icons/`. Test stand only, not shipped in the
  plugin build.
- License: ISC, Copyright (c) 2026 Lucide Icons and Contributors (full text in
  `plugins/composer/stand/icons/LICENSE-lucide`).

## Answer speed in Makosh Composer

- Source: the answer-speed meter of Plan Progress, as adapted in Makosh Sidebar
  (see "Plan Progress in Makosh Sidebar" above; upstream
  <https://github.com/mrsu-smirnov/bb-plugin-plan-progress>).
- Adapted paths: `plugins/composer/src/core/speed.ts` and its test
  `plugins/composer/tests/speed.test.mjs`, copied from
  `plugins/sidebar/src/core/planning/speed.ts` (commit `135844da`); the reader in
  `plugins/composer/src/adapters/bb/speed.tsx` follows the same event-log logic.
  No imports or runtime calls to other plugins.
- License: MIT, Copyright (c) 2026 Yuri Smirnov. Full notice:
  `plugins/composer/licenses/plan-progress-MIT.txt`.

## Makosh Pepel

- Source: <https://github.com/Hazihell/bb-plugin-hotspot>, revision
  `2c1fc02cd0baab5495f36249972ff5509b0d7735`, through the historical Hotspot fork at
  `71a2e6e4e6a58fb0390488c67825dda8851ef28d`. Makosh Pepel continues that code
  as an owned package; it no longer tracks the upstream.
- Path: `plugins/pepel/` (everything outside `src/`).
- License: MIT, copyright (c) 2026 Roger Serra. See
  [the retained license](plugins/pepel/LICENSE).
- `plugins/pepel/lib/procs.ts`, `lib/kill.ts` and `lib/memory.ts` include code
  adapted from Ballast (<https://github.com/braedonsaunders/bb-plugin-ballast>),
  MIT, copyright (c) Braedon Saunders. See
  [the retained notice](plugins/pepel/NOTICE).
