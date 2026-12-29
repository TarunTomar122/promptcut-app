# Third-party notices

Promptcut is built on **OpenFilm** (https://github.com/openfilm/openfilm), MIT License, © OpenFilm contributors. A large part of
the code here comes from it, changed since; its copyright notice is in LICENSE. Promptcut is a separate project, not
made or endorsed by OpenFilm.

Studio's editor (`studio/ui/dist`) bundles:

- **Geist** by The Geist Project Authors (https://github.com/vercel/geist-font, the variable web font of release
  v1.9.2) and **Instrument Serif** by The Instrument Serif Project Authors
  (https://github.com/Instrument/instrument-serif): SIL Open Font License 1.1 (https://openfontlicense.org). Each
  font's license is beside it in `packages/promptcut/studio/ui/src/assets/fonts/`.
- **React** and **React DOM**: MIT License, © Meta Platforms, Inc. and affiliates.
- **Lucide** icons (`lucide-react`): ISC License, © Lucide Contributors.

The CLI depends on **playwright-core** (Apache License 2.0), which downloads a headless Chromium on first use.

The Mac app bundles [**whisper.cpp**](https://github.com/ggml-org/whisper.cpp) by the ggml authors under the MIT License.
Its license is included in the app at `Contents/Resources/runtime/whisper/LICENSE`.

The home page's pictures are photos from Unsplash, used under the Unsplash License (free for commercial use):
- `plugins/autocut/templates/explainer-poster.jpg` (Talking head explainer): unsplash.com/photos/B8FYNyMRpX0
- `plugins/autocut/templates/launch-poster.jpg` (Launch film, graded with film grain): unsplash.com/photos/LabLZOb4iTw
- `plugins/autocut/templates/start-video.jpg` (New video): unsplash.com/photos/R5O3KIf0kgI
- `plugins/autocut/templates/start-like.jpg` (Make it like that): unsplash.com/photos/wX19IfJwbag

The person in the README's screenshots (`docs/images/`) is from a Mixkit stock video (mixkit.co, clip 41272), used under
the Mixkit Stock Video Free License. The footage is not covered by this repository's license.
