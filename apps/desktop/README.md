# Promptcut for desktop

Studio, with a chat beside it for Claude Code, Codex and the other agents, as an Electron app.

## Run from source

```sh
npm start            # builds the window's page, then runs the app as "Promptcut Dev"
npm test
npm run typecheck
```

Run from source, the app is its own "Promptcut Dev": its own name, data folder, Studio home and port, so it never
shares anything with an installed Promptcut. Its renamed copy of Electron lives in `.dev/` (git-ignored).

Claude Code and Codex both work as the AI editor.

## Builds

`npm run release` builds the app into `.release/` (git-ignored). Without `PROMPTCUT_SIGN_IDENTITY` and `APPLE_TEAM_ID`
it is unsigned. Like a run from source, it never looks for updates: the feed comes from the `promptcut` package's
`product.json`, empty in the repository.
