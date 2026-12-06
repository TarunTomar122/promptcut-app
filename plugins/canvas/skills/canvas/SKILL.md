---
name: canvas
description: The project's canvas in Promptcut, the board beside the edit. Read it when the person asks for the canvas or points at a canvas node, asks for a storyboard, shots, a character, or to lay out ideas, references and shots before they go into the film.
---

# The canvas

The canvas is a board beside the edit: notes and project files, wired into each other. Nothing on it is in the film until it is put on the timeline. A node is pointed at, by the
person and by you, with a link to its board's file and its id: `.promptcut/canvas.json#n7`. A project can have several
canvases; your steps go to the one the person has open.

`promptcut canvas` prints the board. `promptcut canvas apply '<steps>'` adds, changes, wires and removes nodes, all at
once, and the person sees it at once; `promptcut canvas --help` lists the steps. `promptcut canvas add <file…>` puts
files of the project on it in a row.

## Laying out what the person asks for

For a storyboard, group one note per shot and describe the framing, camera movement and action. Wire each note to existing project pictures or clips when they are available. Wire the clips into a `cut` in playback order. Its “Put on the timeline” action adds them to the film.
