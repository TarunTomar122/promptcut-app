# Studying a reference in Promptcut

The film skill can run `promptcut reference-shots "assets/inspiration/example.mp4"` on a local reference or pass the project-relative file returned by `promptcut reference-video`. Read the resulting VIDEO.md card, video/timeline.md and storyboard.jpg together. A number on the image identifies a sample, not a shot. The sample time is the requested lower bound. Estimates can miss brief flashes, moves and changes to text. Check nearby frames in the viewing copy. A downloaded copy may cover only the first part of a long reference.

The command stores derived files under the project's hidden cache. It leaves the film and source files untouched. The agent chooses how to adapt the reference to the new material. It can use a title, an animated page, an insert or a voice cut wherever appropriate.

## Optional local detector

The [rea-video](https://github.com/JuneYaooo/rea-video) detector runs in an isolated Python interpreter. Development testing used commit `79840bd201216ffa040a9ac93d4eaf1a0cda0266` with NumPy and OpenCV. To enable it, set `PROMPTCUT_REA_PYTHON` to the absolute path of a Python executable in a trusted environment with rea-video installed. A source checkout can also use a virtual environment at `.dev/rea-video`. The detector uses only the package's media and shot modules. It uses no model, key, or network call. This integration does not bundle third-party code or weights.

Without the optional environment, or when the thumbnail analysis would exceed 9,000 estimated frames, Promptcut uses its streaming FFmpeg scene detector. The card identifies the detector. A study accepts up to 20 minutes of footage. Preview frames and times are observations. The tool neither classifies people nor generates source code for a complete remake.
