"""Regenerate Promptcut's eight display-referred Rec.709 looks, their library entries and their previews.

Run with Python 3, NumPy and Pillow. The generator uses no external media or LUT: each look is one set of settings of a
small grading model (white balance in linear light; an S-curve in log-odds with black and white points; saturation by
brightness with skin kept; hue bands turned and muted; split toning that spares skin and fades out toward black), each
matched by eye against references for its style and checked on a talking head.
"""

from dataclasses import dataclass
import json
from pathlib import Path

import numpy as np
from PIL import Image
from PIL.ImageFilter import Color3DLUT

SIZE = 33
LIBRARY = Path(__file__).resolve().parents[1] / "packages/promptcut/library"
TAGS = {
    "clean-natural": ["neutral", "natural", "talking-head"],
    "golden-room": ["warm", "golden", "cozy", "film"],
    "teal-orange": ["cinematic", "teal", "warm"],
    "portra-film": ["film", "pastel", "portrait"],
    "moody-night": ["moody", "cool", "night", "dark"],
    "bright-airy": ["bright", "airy", "pastel", "lifestyle"],
    "seventies-faded": ["vintage", "faded", "retro", "70s"],
    "classic-chrome": ["muted", "documentary", "film"],
}


LUMA = np.array([0.2126, 0.7152, 0.0722])


@dataclass(frozen=True)
class Look:
    temp: float = 0.0        # + warmer (red up, blue down), in linear light
    tint: float = 0.0        # + magenta (green down)
    contrast: float = 1.0    # slope in log-odds
    exposure: float = 0.0    # midtone shift in stops
    black: float = 0.0       # black point lift (fade)
    white: float = 1.0       # white point
    saturation: float = 1.0
    sat_shadows: float = 0.0  # less colour in the shadows
    sat_highs: float = 0.0    # less colour in the highlights
    skin_keep: float = 0.7    # how much skin keeps its own saturation (0..1)
    skin_sat: float = 1.0     # skin's own saturation
    shadow_tint: tuple = (0.0, 0.0, 0.0)   # added to chroma in the shadows (RGB, luma removed)
    mid_tint: tuple = (0.0, 0.0, 0.0)
    high_tint: tuple = (0.0, 0.0, 0.0)
    hues: tuple = ()          # (centre degrees, width degrees, rotate degrees, saturation x)
    mono: bool = False


def _no_luma(v):
    v = np.asarray(v, float)
    return v - (v @ LUMA)


def skin_weight(rgb):
    """How much a colour is skin: a broad, smooth weight (a 33-point table that told skin from a warm wall by hue alone
    would band between them)."""
    red, yellow = rgb[..., 0] - rgb[..., 1], rgb[..., 1] - rgb[..., 2]
    skin = np.exp(-((red - .15) / .13) ** 2 - ((yellow - .09) / .115) ** 2)
    return skin * (1 - np.exp(-(red ** 2 + yellow ** 2) / .004))


def grade(rgb, look: Look):
    rgb = np.clip(rgb, 0, 1)
    # skin is told from the colour as it came, before anything here moves it
    skin = skin_weight(rgb)
    # 1. white balance, in linear light, keeping brightness; skin keeps its own (a warm look warms the room, not the face)
    if look.temp or look.tint:
        lin = rgb ** 2.2
        keep = (1 - .85 * skin)[..., None]
        gain = np.array([2 ** look.temp, 2 ** -look.tint, 2 ** -look.temp]) ** keep
        y0 = lin @ LUMA
        lin = lin * gain
        lin *= (y0 / np.maximum(lin @ LUMA, 1e-6))[..., None]
        rgb = np.clip(lin, 0, None) ** (1 / 2.2)
    y = rgb @ LUMA
    if look.mono:
        y = (np.clip(rgb, 0, None) ** 2.4 @ np.array([.33, .57, .10])) ** (1 / 2.4)
    chroma = rgb - y[..., None]
    # 2. tone: an S-curve in log-odds, a midtone shift, black and white points
    yc = np.clip(y, 1e-5, 1 - 1e-5)
    light = yc ** look.contrast * 2 ** look.exposure
    density = light / (light + (1 - yc) ** look.contrast)
    tone = look.black + (look.white - look.black) * density
    if look.mono:
        out = np.repeat(tone[..., None], 3, axis=-1)
        return _soft(out)
    # 3. colour: saturation by brightness, skin kept, hue bands moved
    sat = look.saturation * (1 - look.sat_shadows * (1 - tone) ** 3) * (1 - look.sat_highs * tone ** 4)
    # skin keeps (nearly) its own colourfulness: never more than 8% more
    sat = sat + (min(look.skin_sat, 1.08) - sat) * skin * look.skin_keep
    sat = np.minimum(sat, 1 + (sat - 1) * np.clip(tone / .25, 0, 1))
    chroma = chroma * sat[..., None]
    if look.hues:
        cb, cr = chroma[..., 2], chroma[..., 0]
        hue = np.degrees(np.arctan2(cr, cb))
        size = np.sqrt(cb ** 2 + cr ** 2)
        weight = 1 - np.exp(-(size / .05) ** 2)
        angle = np.zeros_like(hue)
        scale = np.ones_like(hue)
        for centre, width, rotate, s in look.hues:
            d = (hue - centre + 180) % 360 - 180
            w = np.exp(-(d / width) ** 2) * weight * (1 - skin * .8)
            angle += rotate * w
            scale *= 1 + (s - 1) * w
        a = np.radians(angle)
        cb2 = (cb * np.cos(a) - cr * np.sin(a)) * scale
        cr2 = (cb * np.sin(a) + cr * np.cos(a)) * scale
        rr, bb = cr2, cb2
        gg = -(LUMA[0] * rr + LUMA[2] * bb) / LUMA[1]
        chroma = np.stack([rr, gg, bb], axis=-1)
    # 4. split toning
    # shadows peak in the low-mids (a tint at pure black reads as a cast on hair and dark clothes), and skin is spared
    spare = 1 - .95 * skin
    # and fade out toward black: the same tint on a near-black is a colour of its own
    dark = np.clip((tone - .04) / .3, 0, 1) ** 2 * (3 - 2 * np.clip((tone - .04) / .3, 0, 1))
    shadow = 6.75 * tone * (1 - tone) ** 2 * spare * dark
    high = tone ** 2.2 * spare
    mid = 4 * tone * (1 - tone) * spare * dark
    chroma = chroma + shadow[..., None] * _no_luma(look.shadow_tint) + mid[..., None] * _no_luma(look.mid_tint) + high[..., None] * _no_luma(look.high_tint)
    chroma = chroma - (chroma @ LUMA)[..., None]
    return _soft(tone[..., None] + chroma)


def _soft(value):
    knee = .014
    return (.006 + knee * np.logaddexp(0, (value - .006) / knee) - knee * np.logaddexp(0, (value - .994) / knee))


LOOKS = {
    # 1. the basic grade: firmer contrast, true skin, a little more colour, clean neutral white
    'clean-natural': ('Clean Natural', 'Balanced exposure, true skin and gentle contrast: your video, just right.', 90,
        Look(temp=.03, contrast=1.2, exposure=.06, black=.004, white=.995, saturation=1.14, sat_shadows=.1, skin_sat=1.06, skin_keep=.6)),
    # 2. golden room: warm amber, lifted soft blacks, golden highlights, cosy
    'golden-room': ('Golden Room', 'Warm amber light, soft lifted blacks and golden highlights: the builder-in-his-room look.', 85,
        Look(temp=.14, tint=.03, contrast=1.26, exposure=-.1, black=.03, white=.965, saturation=1.18, sat_shadows=.15, skin_sat=1.06, skin_keep=.7, shadow_tint=(.03, .01, -.03), mid_tint=(.025, .01, -.035), high_tint=(.05, .02, -.06), hues=((-135, 35, -18, .8),))),
    # 3. teal & orange: skin warm, shadows and cool colours teal, punchy
    'teal-orange': ('Teal & Orange', 'Warm skin against teal shadows: the punchy cinematic split.', 80,
        Look(temp=.06, contrast=1.28, exposure=-.04, black=.01, white=.985, saturation=1.18, sat_shadows=.05, skin_sat=1.25, skin_keep=.85, shadow_tint=(-.08, .012, .07), mid_tint=(-.06, .01, .055), high_tint=(.02, .004, -.02), hues=((-120, 45, 22, 1.0), (160, 50, -18, 1.2)))),
    # 4. portra: soft pastel warmth, creamy skin, gentle highlight roll-off
    'portra-film': ('Portra Film', 'Soft pastel warmth, creamy skin and a gentle roll-off in the highlights, like Portra 400.', 85,
        Look(temp=.12, tint=.04, contrast=.88, exposure=.14, black=.07, white=.955, saturation=.9, sat_highs=.45, skin_sat=1.05, shadow_tint=(-.03, .014, .035), mid_tint=(.02, .006, -.022), high_tint=(.03, .014, -.03), hues=((-135, 35, 16, .8), (175, 40, 0, .88)))),
    # 5. moody night: deep shadows, cool blue-green, desaturated
    'moody-night': ('Moody Night', 'Deep shadows and cool blue-green tones: late-night and reflective.', 80,
        Look(temp=-.3, tint=-.02, contrast=1.32, exposure=-.6, black=.01, white=.9, saturation=.7, sat_highs=.2, skin_sat=1.0, skin_keep=.9, shadow_tint=(-.08, .012, .09), mid_tint=(-.04, .01, .045), high_tint=(-.01, .006, .008))),
    # 6. bright & airy: high key, lifted shadows, creamy whites, light pastel colour
    'bright-airy': ('Bright & Airy', 'High-key and soft: lifted shadows, creamy whites, light pastel colour.', 85,
        Look(temp=.04, contrast=.82, exposure=.52, black=.09, white=1.0, saturation=.86, sat_shadows=.2, skin_sat=1.02, skin_keep=.8, shadow_tint=(.004, .002, -.002), high_tint=(.008, .005, -.008))),
    # 7. 70s faded: low contrast, milky blacks, yellow-green cast, faded reds
    'seventies-faded': ('70s Faded', 'Washed-out vintage: milky blacks, a yellow-green cast and faded reds.', 85,
        Look(temp=.15, tint=-.01, contrast=.8, exposure=.04, black=.11, white=.92, saturation=.8, sat_shadows=.3, skin_sat=.92, skin_keep=.5, shadow_tint=(.0, .01, -.02), mid_tint=(.035, .014, -.05), high_tint=(.055, .025, -.07), hues=((105, 30, 0, .78), (-135, 35, -20, .85)))),
    # 8. classic chrome: muted, firm contrast, cool greens, neutral-warm skin
    'classic-chrome': ('Classic Chrome', 'Muted colour, firm contrast, cool greens and honest skin: quiet and documentary.', 85,
        Look(temp=-.06, contrast=1.3, exposure=-.06, black=.014, white=.975, saturation=.7, sat_highs=.3, skin_keep=.85, skin_sat=.96, shadow_tint=(-.022, .008, .024), high_tint=(.014, .006, -.012), hues=((-135, 40, 22, .72), (175, 40, 0, .8), (105, 30, 0, .85)))),
}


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
    index = json.loads((LIBRARY / "index.json").read_text())
    items = index["items"]
    first = next(i for i, item in enumerate(items) if item["id"].startswith("luts/"))
    items = [item for item in items if not item["id"].startswith("luts/")]
    entries = []
    for slug, (name, about, strength, look) in LOOKS.items():
        table = grade(grid, look)
        # Validate the delivered lattice before writing: inside the cube, rising along the grey axis, and no sharp
        # bends between neighbouring cells (they show as bands).
        assert np.all((0 < table) & (table < 1)), slug
        lattice = table.reshape(SIZE, SIZE, SIZE, 3)
        diagonal = np.arange(SIZE)
        assert np.all(np.diff(lattice[diagonal, diagonal, diagonal], axis=0) > 0), slug
        for axis1 in range(3):
            delta = np.diff(lattice, axis=axis1)
            for axis2 in range(axis1, 3):
                bend = np.max(np.abs(np.diff(delta, axis=axis2)))
                assert bend < .05, (slug, bend)
        entry = {"id": f"luts/{slug}", "cat": "filter", "group": "promptcut-looks", "kind": "look", "name": {"en": name},
                 "about": about, "tags": TAGS[slug], "lut": f"luts/{slug}.cube", "strength": strength,
                 "sample": f"luts/previews/{slug}.jpg", "license": "CC0-1.0"}
        entries.append(entry)
        header = f'TITLE "{name}"\nLUT_3D_SIZE {SIZE}\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 1'
        np.savetxt(LIBRARY / entry["lut"], table, fmt="%.7f", header=header, comments="")
        # Sample the generated table through Pillow's 3D LUT interpolator.
        transform = Color3DLUT(SIZE, (grid + strength / 100 * (table - grid)).ravel())
        image = Image.fromarray(np.rint(255 * scene).astype("uint8")).filter(transform)
        image.save(LIBRARY / entry["sample"], quality=94, subsampling=0)
    index["items"] = items[:first] + entries + items[first:]
    (LIBRARY / "index.json").write_text(json.dumps(index, indent=2, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
