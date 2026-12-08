"""Build the editable B-roll library pages and register them. See kit/preview.mjs for previews."""
import json
import shutil
from pathlib import Path

HERE = Path(__file__).parent
KIT = HERE / 'kit'
INDEX = HERE.parent / 'index.json'


def text(name, at):
    return {'name': name, 'type': 'text', 'at': at}


def image(name, at):
    return {'name': name, 'type': 'image', 'kind': 'bg', 'at': at}


def var(name, key):
    return {'name': name, 'type': 'var', 'var': '--' + key, 'advanced': True}


LABEL = text('Sticker', '#label')
TIMING = [var('Entrance time (s)', 'enter'), var('Emphasis time (s)', 'accent-at')]
REGION = [var(name, key) for name, key in [('Left (%)', 'x'), ('Top (%)', 'y'), ('Width (%)', 'w'), ('Height (%)', 'h')]]
PAGES = [
    ('tweet-highlight', 'Post highlight', 5, 'A large post screenshot with an orange highlighter sweep on a quoted phrase.', 'tweet post social quote highlight',
     [image('Post screenshot', '#media1'), LABEL, *REGION]),
    ('screenshot-zoom', 'Screenshot punch-in', 5, 'A product or article screenshot zooms into a chosen detail with an arrow and orange outline.', 'website screenshot product zoom article photos',
     [image('Screenshot', '#media1'), LABEL, *REGION, var('Zoom', 'zoom')]),
    ('app-icon-pop', 'App icon pop', 4, 'One to three app icons with rotated sticker names and a hand-drawn arrow.', 'app icon iTunes logos comparison',
     [prop for i in range(1, 4) for prop in [image(f'Icon {i}', f'#media{i}'), text(f'Name {i}', f'#label{i}')]]),
    ('gif-reaction', 'Reaction box', 4, 'A bordered reaction animation on black, with a caption sticker.', 'GIF reaction loop meme video',
     [image('Still / poster', '#media1'), LABEL]),
    ('meme-cut', 'Full-frame meme', 4, 'A full-frame photo or silent clip with an optional caption sticker.', 'meme video photo cutaway',
     [image('Still / poster', '#media1'), LABEL]),
    ('sticker-title', 'Sticker words', 4, 'A short emphatic phrase lands on a yellow sticker with an optional second red sticker.', 'title words sticker emphasis',
     [LABEL, text('Second sticker', '#label2')]),
    ('stat', 'Sticker stat', 4, 'One sourced number counts up with a sticker caption and a source line.', 'stat number counter count data source percent',
     [LABEL, var('Value', 'value'), var('Suffix', 'suffix'), text('Source', '#source')]),
    ('versus', 'Versus', 4, 'Two chunky contrasting words sit either side of VS.', 'comparison versus contrast',
     [LABEL, text('Other side', '#label2')]),
    ('list', 'Sticker list', 5, 'Two or three plain spoken ideas land on staggered stickers.', 'list checklist takeaways',
     [LABEL, text('Second sticker', '#label2'), text('Third sticker', '#label3')]),
]

# Original artwork. These examples are visibly illustrative and are never used as fetched evidence.
POST = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1320 540">
<rect width="1320" height="540" fill="#fffdf7"/><circle cx="100" cy="103" r="47" fill="#ffd23f"/>
<path d="M78 106l15 14 28-34" fill="none" stroke="#181817" stroke-width="8" stroke-linecap="round"/>
<g fill="#171714" font-family="Arial,sans-serif"><text x="169" y="98" font-size="43" font-weight="700">Studio Notes</text>
<text x="171" y="138" font-size="29" fill="#62615c">Sample post</text>
<text x="58" y="255" font-size="48" font-weight="700">Make the useful thing obvious.</text>
<text x="58" y="328" font-size="39">One clear idea gives the viewer something to remember.</text>
<text x="58" y="470" font-size="29" fill="#62615c">An example from the Promptcut library</text></g></svg>'''
SCREEN = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1360 750">
<rect width="1360" height="750" fill="#f7f4ea"/><rect width="1360" height="63" fill="#d9d5cc"/>
<circle cx="29" cy="31" r="8" fill="#e8312a"/><circle cx="53" cy="31" r="8" fill="#ebaa2a"/><circle cx="77" cy="31" r="8" fill="#22a060"/>
<g font-family="Arial,sans-serif" fill="#232720"><text x="103" y="41" font-size="25">Example product page</text>
<text x="111" y="234" font-size="47" font-weight="bold">Your library</text><text x="113" y="288" font-size="26">One place for the clips you use again.</text></g>
<rect x="111" y="342" width="374" height="97" rx="14" fill="#155e46"/>
<text x="156" y="404" font-size="39" fill="white" font-family="Arial,sans-serif">Find a clip</text>
<rect x="758" y="145" width="464" height="476" rx="25" fill="#d2e4d7"/>
<path d="M822 468l92-155 87 139 61-89 102 126H822Z" fill="#348866"/><circle cx="1100" cy="249" r="34" fill="#ffbd4e"/>
</svg>'''
REACTION = '''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540">
<rect width="960" height="540" fill="#482fc0"/><path d="M0 25l346 149L486 0h91L472 177 960 83v116l-451 67 451 105v97L507 321l240 219H606L471 363 302 540H168l230-216L0 483V377l358-109L0 108z" fill="#7959fc"/>
<circle cx="480" cy="270" r="159" fill="#ffd23f" stroke="#201542" stroke-width="14"/>
<path d="M378 218l65-8m76 0 65 8" stroke="#201542" stroke-width="14" stroke-linecap="round"/>
<circle cx="418" cy="260" r="15" fill="#201542"/><circle cx="543" cy="260" r="15" fill="#201542"/><ellipse cx="480" cy="344" rx="34" ry="44" fill="#201542"/>
</svg>'''
ARROW = '''<svg class="arrow" viewBox="0 0 210 130" aria-hidden="true">
<g fill="none" stroke-linecap="round" stroke-linejoin="round">
<path class="shaft" d="M194 13 Q115 19 30 102" pathLength="1" stroke-dasharray="1" stroke="white" stroke-width="14"/>
<path class="shaft" d="M194 13 Q115 19 30 102" pathLength="1" stroke-dasharray="1" stroke="#161616" stroke-width="7"/>
<path class="head" d="M37 73 L25 108 L64 101" stroke="white" stroke-width="14"/>
<path class="head" d="M37 73 L25 108 L64 101" stroke="#161616" stroke-width="7"/>
</g></svg>'''


def sticker(id, words, color='yellow', step=0, accent=False):
    timing = ' data-accent' if accent else ''
    return f'<div class="sticker {color}" id="{id}" data-pop="{step}"{timing}>{words}</div>'


def body(id):
    if id == 'app-icon-pop':
        label = ('Cut', 'Compose', 'Publish')
        return '<div class="icons">' + ''.join(
            f'<div class="media icon" id="media{i}" data-pop="{i - 1}"><img alt="">{sticker(f"label{i}", name, color, i + 1)}</div>'
            for i, (name, color) in enumerate(zip(label, ['yellow', 'red', 'green']), 1)) + '</div>' + ARROW
    if id in ['tweet-highlight', 'screenshot-zoom', 'gif-reaction', 'meme-cut']:
        mark = {'tweet-highlight': '<i class="highlight"></i>', 'screenshot-zoom': '<i class="focus"></i>'}.get(id, '')
        movie = '<video preload="auto" muted playsinline></video>' if id in ['gif-reaction', 'meme-cut'] else ''
        box = f'<div id="media1" class="media shot" data-pop="0"><div class="plate"><img alt="">{movie}{mark}</div></div>'
        label = {'tweet-highlight': 'The point', 'screenshot-zoom': 'Look here', 'gif-reaction': 'Wait, what?', 'meme-cut': 'Plot twist'}[id]
        return box + (ARROW if id == 'screenshot-zoom' else '') + sticker('label', label, 'yellow', accent=True)
    if id == 'stat':
        return sticker('label', 'Example score', 'white') + '<div class="stat-value"></div><div class="source" id="source">Illustrative data</div>'
    if id == 'versus':
        return '<div class="versus-layout">' + sticker('label', 'The idea') + '<span class="versus-mark">vs</span>' + sticker('label2', 'The work', 'red', 2) + '</div>'
    if id == 'list':
        return sticker('label', 'Find the detail', 'yellow') + sticker('label2', 'Show the source', 'red', 1) + sticker('label3', 'Let it sit', 'green', 2)
    return sticker('label', 'Ideas are cheap') + sticker('label2', 'Execution matters', 'red', 2)


def assets(id, out):
    samples = {
        'tweet-highlight': (POST, '--x:4%;--y:39%;--w:58%;--h:10%'),
        'screenshot-zoom': (SCREEN, '--x:7.8%;--y:45%;--w:28%;--h:14%'),
        'gif-reaction': (REACTION, ''),
        'meme-cut': (REACTION, ''),
    }
    if id in samples:
        art, style = samples[id]
        (out / 'demo.svg').write_text(art)
        return f'.media {{ background-image:url("demo.svg") }} :root {{ {style} }}'
    if id == 'app-icon-pop':
        glyphs = [('ffd23f', 'M83 71l154 178m0-178L83 249', 'none'), ('e8312a', 'M92 88h135v144H92z', 'none'),
                  ('22c55e', 'M98 64l145 96-145 96z', '#112617')]
        for i, (color, path, fill) in enumerate(glyphs, 1):
            (out / f'demo-{i}.svg').write_text(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 320"><rect width="320" height="320" rx="68" fill="#{color}"/><path d="{path}" fill="{fill}" stroke="#151515" stroke-width="20" stroke-linecap="round" stroke-linejoin="round"/></svg>')
        return ' '.join(f'#media{i} {{ background-image:url("demo-{i}.svg") }}' for i in range(1, 4))
    return ':root { --value: 92; --suffix: % }' if id == 'stat' else ''


def main():
    index = json.loads(INDEX.read_text())
    superseded = {'broll/post-card', 'broll/big-stat', 'broll/web-stack'}
    replacing = superseded | {f'broll/{page[0]}' for page in PAGES}
    keep = [item for item in index['items'] if item['id'] not in replacing]
    for id, name, seconds, about, tags, props in PAGES:
        folder = HERE / id
        out = folder / 'files'
        out.mkdir(parents=True, exist_ok=True)
        for filename in ['kit.css', 'LilitaOne-Regular.ttf', 'OFL.txt', 'Caveat.ttf', 'OFL-Caveat.txt', 'ArchivoBlack-Regular.ttf', 'OFL-ArchivoBlack.txt']:
            shutil.copyfile(KIT / filename, out / filename)
        shutil.copyfile(HERE.parent.parent / 'src' / 'still-media.mjs', out / 'still-media.mjs')
        shutil.copyfile(KIT / 'kit.js', out / 'frames.js')
        # Give the revised page a new name so projects with the old bundle can take it too.
        src = f'{id}-shot.html'
        layout = ' asset-layout' if id in {'tweet-highlight', 'screenshot-zoom', 'gif-reaction', 'meme-cut'} else ''
        (out / src).write_text(f'''<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>{name}</title>
<link rel="stylesheet" href="kit.css"><style>{assets(id, out)}</style>
</head><body><main class="{id}{layout}" data-duration="{seconds}">
{body(id)}
</main><script type="module" src="frames.js"></script></body></html>
''')
        saved = {'version': 2, 'kind': 'clip', 'clip': {'src': src, 'time': [0, seconds], 'attrs': {'data-props': json.dumps(props + TIMING)}}, 'durationMs': seconds * 1000}
        (folder / 'saved.json').write_text(json.dumps(saved, indent=2) + '\n')
        keep.append({'id': f'broll/{id}', 'cat': 'broll', 'group': 'motion', 'name': {'en': name}, 'kind': 'page',
                     'durationMs': seconds * 1000, 'src': src, 'w': 1920, 'h': 1080, 'about': about, 'tags': tags.split(),
                     'license': 'CC0-1.0'})
    index['items'] = keep
    INDEX.write_text(json.dumps(index, indent=2, ensure_ascii=False) + '\n')


if __name__ == '__main__':
    main()
