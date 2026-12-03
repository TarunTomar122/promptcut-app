"""Regenerate the six display-referred Rec.709 looks and their Modules thumbnails.

Run with Python 3, NumPy and Pillow. The generator uses no external media or LUT.
"""

from dataclasses import dataclass
import json
from pathlib import Path

import numpy as np
from PIL import Image
from PIL.ImageFilter import Color3DLUT

SIZE = 33
LIBRARY = Path(__file__).resolve().parents[1] / "packages/promptcut/library"
LUMA = np.array([0.2126, 0.7152, 0.0722])


@dataclass(frozen=True)
class Print:
    contrast: float  # slope in log exposure odds
    exposure: float  # midtone offset in stops
    black: float
    white: float
    saturation: float
    green_mute: float
    shadow_teal: float
    cream: float
    skin_lift: float


LOOKS = {
    "warm-film": Print(1.28, .065, .015, .985, 1.16, .22, .006, .025, .065),
    "pastel-film": Print(.97, .13, .047, .969, .83, .19, .003, .007, .014),
    "clean-bright": Print(1.09, .20, .007, .989, 1.07, .05, 0, 0, .004),
    "teal-orange": Print(1.19, .00, .012, .985, 1.06, .14, .040, .006, .019),
    "moody": Print(1.22, -.29, .012, .955, .73, .16, .015, 0, .020),
    "mono": Print(1.23, .05, .009, .989, 0, 0, 0, 0, 0),
}


def grade(rgb, slug):
    look = LOOKS[slug]
    # Work on gamma-encoded display values. Keeping luma and chroma separate
    # avoids the hue rotation of three independent RGB contrast curves.
    y = rgb @ LUMA
    if slug == "mono":
        # A red-sensitive panchromatic response separates faces from dark clothes.
        y = (rgb ** 2.4 @ np.array([.33, .57, .10])) ** (1 / 2.4)
    chroma = rgb - y[..., None]
    r, g, b = rgb.T
    red, yellow = r - g, g - b
    skin = np.exp(-((red - .15) / .13)**2 - ((yellow - .09) / .115)**2)
    skin *= 1 - np.exp(-(red**2 + yellow**2) / .004)
    # Continuous S-curve in log(y/(1-y)), evaluated without singular endpoints.
    light = y**look.contrast * 2**look.exposure
    density = light / (light + (1 - y)**look.contrast)
    tone = look.black + (look.white - look.black) * density
    mid = 4 * y * (1 - y)
    tone += look.skin_lift * skin * mid
    if slug == "mono":
        return np.repeat(tone[:, None], 3, axis=1)

    green = 1 - np.exp(-(np.maximum(g - r, 0) / .12)**2)
    sat = look.saturation * (1 - look.green_mute * green)
    skin_saturation = 1.12 if slug == "warm-film" else .99
    sat += (skin_saturation - look.saturation) * skin * .75
    # Desaturate warm low-chroma walls more strongly as they approach white.
    neutral = np.exp(-np.sum(chroma**2, axis=1) / .012)
    wall = neutral * (1 - skin) * (1 - np.exp(-(y / .54)**4))
    sat *= 1 - (.87 if slug == "clean-bright" else .52) * wall
    # Amber light on walls has more green-minus-blue for the same red-minus-green
    # than most skin. A broad, soft key spares deep skin tones and bright primaries.
    amber = np.exp(-((red - .065) / .13)**2 - ((yellow - red - .025) / .19)**2)
    amber *= np.exp(-((y - .67) / .20)**2)
    sat *= 1 - (.64 if slug == "clean-bright" else .35) * amber
    chroma *= sat[:, None]
    shadow = 10 * y * (1 - y)**6 * (1 - skin)
    chroma += (shadow * look.shadow_teal)[:, None] * [-.95, .21, .67]
    chroma += (mid * look.cream)[:, None] * [.90, -.13, -.65]
    cast = 1 - np.exp(-np.sum(chroma**2, axis=1) / .002)
    chroma += (wall * cast)[:, None] * [.006, -.003, .002]
    if slug == "warm-film":
        chroma += wall[:, None] * [.003, .002, -.017]
    # The soft toe and shoulder approach each gamut face asymptotically.
    # Working on individual excursions avoids a kink in a bright channel when
    # a different channel crosses zero (e.g. a blue LED with almost no green).
    chroma -= (chroma @ LUMA)[:, None]
    value = tone[:, None] + chroma
    knee = .014
    return (.006 + knee * np.logaddexp(0, (value - .006) / knee)
            - knee * np.logaddexp(0, (value - .994) / knee))


def reference():
    """Original studio-light chart with porcelain, skin-tone and foliage swatches."""
    y, x = np.mgrid[0:270, 0:480] / 270
    wall = .82 - .075 * x - .06 * y
    ground = .47 + .20 * (1 - y)
    base = np.where(y < .62, wall, ground)
    rgb = base[..., None] * np.array([1.015, 1, .985])
    balls = [(.28, .59, .19, [.30, .40, .35]), (.68, .55, .25, [.64, .41, .31]),
             (1.10, .57, .20, [.89, .87, .83]), (1.46, .63, .15, [.33, .21, .17])]
    for cx, cy, radius, _ in balls:
        shadow = np.exp(-((x-cx-.04)/(radius*1.1))**2 - ((y-cy-radius)/.028)**2)
        rgb *= (1 - .35 * shadow)[..., None]
    for cx, cy, radius, pigment in balls:
        nx, ny = (x - cx) / radius, (y - cy) / radius
        z2 = 1 - nx*nx - ny*ny
        nz = np.sqrt(np.maximum(0, z2))
        diffuse = np.maximum(0, -.50*nx - .62*ny + .60*nz)
        gloss = np.maximum(0, -.28*nx - .35*ny + .893*nz)**24
        surface = (.47 + .62*diffuse)[..., None] * pigment + .09*gloss[..., None]
        rgb = np.where((z2 > 0)[..., None], surface, rgb)
    return rgb


def main():
    axis = np.linspace(0, 1, SIZE)
    blue, green, red = np.meshgrid(axis, axis, axis, indexing="ij")
    grid = np.stack([red, green, blue], axis=-1).reshape(-1, 3)
    scene = reference()
    (LIBRARY / "luts/previews").mkdir(exist_ok=True)
    entries = json.loads((LIBRARY / "index.json").read_text())["items"]
    for slug in LOOKS:
        entry = next(item for item in entries if item["id"] == f"luts/{slug}")
        table = grade(grid, slug)
        # Validate the delivered lattice before writing. The curvature bound
        # catches narrow hue keys that make bands between neighboring cells.
        assert np.all((0 < table) & (table < 1)), slug
        lattice = table.reshape(SIZE, SIZE, SIZE, 3)
        diagonal = np.arange(SIZE)
        assert np.all(np.diff(lattice[diagonal, diagonal, diagonal], axis=0) > 0), slug
        for axis1 in range(3):
            delta = np.diff(lattice, axis=axis1)
            for axis2 in range(axis1, 3):
                assert np.max(np.abs(np.diff(delta, axis=axis2))) < .04, slug
        header = f'TITLE "{entry["name"]["en"]}"\nLUT_3D_SIZE {SIZE}\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 1'
        np.savetxt(LIBRARY / entry["lut"], table, fmt="%.7f", header=header, comments="")
        # Sample the generated table through Pillow's 3D LUT interpolator.
        strength = entry["strength"] / 100
        transform = Color3DLUT(SIZE, (grid + strength * (table-grid)).ravel())
        image = Image.fromarray(np.rint(255 * scene).astype("uint8")).filter(transform)
        image.save(LIBRARY / entry["sample"], quality=94, subsampling=0)


if __name__ == "__main__":
    main()
