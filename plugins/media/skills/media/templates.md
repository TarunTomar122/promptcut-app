# Existing B-roll templates

For these shots use `template` with project-relative `assets` or `fetch: [{verb, term, via?, selector?}]`. Measure any region as percentages of the full image from the top left. Inspect the final crop.

| Template | Supply |
| --- | --- |
| `tweet-highlight` | Post image, optional `label`, and `region: {x,y,w,h}` for the quoted words |
| `screenshot-zoom` | Screenshot, optional `label`, optional `region` and `zoom` between 1 and 2.5 |
| `app-icon-pop` | One to three image assets or App Store lookups, with one short word or name per item in `labels` |
| `gif-reaction` | A licensed or original MP4 loop and an optional `label` |
| `meme-cut` | A still or a silent visual clip, optional `label` |
| `sticker-title` | A short `label` or two short `labels` |
| `stat` | Observed numeric `value`, `label`, `source`, optional `suffix` |
| `versus` / `list` | Two versus labels or two to three list `labels` |
