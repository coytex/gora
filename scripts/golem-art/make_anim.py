#!/usr/bin/env python3
"""Gora golem frame animations, built from the approved sprites (../final/sprites.py) by moving
existing pixels only (no redesign). Output: per-animation frames, horizontal sprite sheets
(@1x/@2x/@3x, NEAREST), anim.json (frame durations), anim.css (step-end keyframes), preview GIFs.
Usage: python3 make_anim.py [sprites_dir] [out_dir] [preview_dir]   (needs Pillow)"""
import os, sys, json
from PIL import Image
HERE = os.path.dirname(os.path.abspath(__file__))
SRC = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, '..', 'final')
OUT = sys.argv[2] if len(sys.argv) > 2 else HERE
PREV = sys.argv[3] if len(sys.argv) > 3 else os.path.join(OUT, 'preview')
sys.path.insert(0, SRC)
import sprites as SP
PAL = dict(SP.PAL)
PAL['G'] = None            # ground line dropped: sprites sit on any surface, transparent
PAL['q'] = '#6F86E6'       # resting stripe for the head "working" loop (brand blue mixed into stone)

def grid(rows): return [list(r) for r in rows]
def blank(w, h): return [['.'] * w for _ in range(h)]
def put(g, x, y, s):
    for i, ch in enumerate(s):
        if ch != ' ': g[y][x + i] = ch
def img(g):
    im = Image.new('RGBA', (len(g[0]), len(g)), (0, 0, 0, 0))
    for y, r in enumerate(g):
        for x, ch in enumerate(r):
            c = PAL[ch]
            if c: im.putpixel((x, y), tuple(int(c[i:i + 2], 16) for i in (1, 3, 5)) + (255,))
    return im
def up(im, s): return im.resize((im.width * s, im.height * s), Image.NEAREST)

def eyes(g):
    """Eye boxes: list of (x0, y0, w, h) found from the highlight pixel 'o' (top-left of each eye)."""
    out = []
    for y, r in enumerate(g):
        for x, ch in enumerate(r):
            if ch == 'o':
                w = 1
                while g[y][x + w] == 'E': w += 1
                h = 1
                while g[y + h][x] == 'E': h += 1
                out.append((x, y, w, h))
    return out
def blink(g, stage):
    """stage 1 = lid half down (highlight gone, top row is stone), 2 = closed (bottom row line only)."""
    g = [r[:] for r in g]
    for x, y, w, h in eyes(g):
        for j in range(h):
            closed_row = (j < 1) if stage == 1 else (j < h - 1)
            for i in range(w): g[y + j][x + i] = 'L' if closed_row else 'E'
    return g
def sink(g, top, bottom):
    """Rows top..bottom move down 1px; the row under them is overwritten (legs get 1px shorter)."""
    g2 = [r[:] for r in g]
    for y in range(bottom, top - 1, -1): g2[y + 1] = g[y][:]
    g2[top] = ['.'] * len(g[0])
    return g2

# ---------------------------------------------------------------- IDLE (48x48)
def idle():
    base = grid(SP.HERO)
    def flag(g, wave):
        if not wave: return g
        g = [r[:] for r in g]
        # tail of the flag (cols 44..45) drops 1px: a slow ripple, pole and hoist stay
        col = {x: [g[y][x] for y in range(9, 14)] for x in (44, 45)}
        for x in (44, 45):
            g[9][x] = '.'
            for y in range(10, 14): g[y][x] = col[x][y - 10]
        return g
    def f(down=False, eye=0, wave=False):
        g = flag(base, wave)
        if eye: g = blink(g, eye)
        if down: g = sink(g, 0, 41)     # head+torso+arms+flag sink, legs compress 1px, feet planted
        return g
    frames = {'up': f(), 'up-flag': f(wave=True), 'up-half': f(eye=1), 'up-closed': f(eye=2),
              'down': f(down=True), 'down-flag': f(down=True, wave=True)}
    seq = [('up', 900), ('up-flag', 500), ('up', 400), ('up-half', 70), ('up-closed', 110), ('up-half', 70),
           ('up', 350), ('down', 600), ('down-flag', 500), ('down', 500)]
    return frames, seq

# ---------------------------------------------------------------- WORKING (48x48)
def working():
    src = grid(SP.WORKING)
    upper = blank(48, 48)
    for y in range(0, 41): upper[y] = src[y][:]
    LEG_L, FOOT_L = 'KLLLLLMMK', ['KLLLLLLMMK', 'KMMMMMMDDK', 'KKKKKKKKKK']   # leg at x=10, foot at x=9
    LEG_R, FOOT_R = 'KLLLLLMMK', ['KLLLLLLMMK', 'KMMMMMMDDK', 'KKKKKKKKKK']   # leg at x=23, foot at x=23
    FOOT_R_UP = ['KLLLLLLMKK', 'KMMMMMMDDK', 'KKKKKKKKKK']                    # approved raised foot
    def f(low, lift_l=0, lift_r=0):
        g = sink(upper, 0, 41) if low else [r[:] for r in upper]
        top = 42 if low else 41
        for (lx, fx, leg, foot, lift, right) in ((10, 9, LEG_L, FOOT_L, lift_l, False), (23, 23, LEG_R, FOOT_R, lift_r, True)):
            fy = 43 - lift                                 # foot occupies fy..fy+2
            for y in range(top, fy): put(g, lx, y, leg)
            ft = FOOT_R_UP if (right and lift == 2) else foot
            for j, s in enumerate(ft): put(g, fx, fy + j, s)
        return g
    frames = {'step': f(True), 'r1': f(False, lift_r=1), 'r2': f(False, lift_r=2),
              'l1': f(False, lift_l=1), 'l2': f(False, lift_l=2)}
    seq = [('step', 130), ('r1', 100), ('r2', 170), ('r1', 100), ('step', 130), ('l1', 100), ('l2', 170), ('l1', 100)]
    return frames, seq

# ---------------------------------------------------------------- HEAD 16x16
def head():
    base = grid(SP.ICON16)
    frames = {'open': base, 'closed': blink(base, 2)}
    seq = [('open', 2600), ('closed', 120), ('open', 1100), ('closed', 110), ('open', 130), ('closed', 110), ('open', 830)]
    return frames, seq
def head_working():
    base = grid(SP.ICON16)
    stripes = [2, 4, 6]
    def f(lit):
        g = [r[:] for r in base]
        for i, y in enumerate(stripes):
            if i != lit: g[y] = ['q' if ch == 'B' else ch for ch in g[y]]
        return g
    frames = {'s1': f(0), 's2': f(1), 's3': f(2), 'rest': f(-1)}
    seq = [('s1', 180), ('s2', 180), ('s3', 180), ('rest', 360)]
    return frames, seq

BG = {'light': '#F4F4F2', 'dark': '#1B1C1F', 'blue': '#0034FF'}
def export(name, frames, seq, note, bgs=('light', 'dark')):
    d = os.path.join(OUT, name); os.makedirs(os.path.join(d, 'frames'), exist_ok=True)
    names = list(frames); ims = [img(frames[n]) for n in names]
    w, h = ims[0].size
    for i, (n, im) in enumerate(zip(names, ims)): im.save(os.path.join(d, 'frames', f'{i:02d}-{n}.png'))
    for s in (1, 2, 3):
        sh = Image.new('RGBA', (w * len(ims) * s, h * s), (0, 0, 0, 0))
        for i, im in enumerate(ims): sh.alpha_composite(up(im, s), (i * w * s, 0))
        sh.save(os.path.join(d, f'{name}@{s}x.png'))
    total = sum(ms for _, ms in seq)
    meta = {'name': name, 'note': note, 'frameWidth': w, 'frameHeight': h, 'frameCount': len(ims),
            'sheets': {f'{s}x': f'{name}@{s}x.png' for s in (1, 2, 3)},
            'frames': [{'index': i, 'name': n, 'file': f'frames/{i:02d}-{n}.png', 'x': i * w} for i, n in enumerate(names)],
            'sequence': [{'frame': names.index(n), 'name': n, 'durationMs': ms} for n, ms in seq],
            'totalMs': total, 'loop': True, 'reducedMotionFrame': 0}
    json.dump(meta, open(os.path.join(d, 'anim.json'), 'w'), indent=1)
    # CSS: one element, background sheet, step-end keyframes on background-position (uneven durations OK)
    kf, t = [], 0
    for n, ms in seq:
        kf.append(f'  {t / total * 100:.3f}% {{ background-position-x: calc(var(--golem-w) * -{names.index(n)}); }}'); t += ms
    css = (f'/* {name}: {len(ims)} frames {w}x{h}, loop {total}ms. --golem-scale must be a whole number. */\n'
           f'.golem-{name} {{\n  --golem-scale: 1; --golem-w: calc({w}px * var(--golem-scale));\n'
           f'  width: var(--golem-w); height: calc({h}px * var(--golem-scale));\n'
           f'  background: url("{name}@1x.png") 0 0 / calc(var(--golem-w) * {len(ims)}) 100% no-repeat;\n'
           f'  image-rendering: pixelated;\n  animation: golem-{name} {total}ms step-end infinite;\n}}\n'
           f'@keyframes golem-{name} {{\n' + '\n'.join(kf) + '\n}\n'
           f'@media (prefers-reduced-motion: reduce) {{ .golem-{name} {{ animation: none; background-position-x: 0; }} }}\n')
    open(os.path.join(d, 'anim.css'), 'w').write(css)
    os.makedirs(PREV, exist_ok=True)
    k = 6
    for bg in bgs:
        gf = []
        cols = [BG[bg]] + [c for c in PAL.values() if c]            # one shared palette: exact colours
        pal = Image.new('P', (1, 1)); flat = [int(c[i:i + 2], 16) for c in cols for i in (1, 3, 5)]
        pal.putpalette(flat + flat[:3] * (256 - len(cols)))
        for n, ms in seq:
            c = Image.new('RGBA', (w * k + 2 * k * 4, h * k + 2 * k * 4), BG[bg])
            c.alpha_composite(up(ims[names.index(n)], k), (k * 4, k * 4)); gf.append(c.convert('RGB').quantize(palette=pal, dither=Image.NONE))
        gf[0].save(os.path.join(PREV, f'{name}-{bg}.gif'), save_all=True, append_images=gf[1:],
                   duration=[ms for _, ms in seq], loop=0, disposal=1)
    # contact strip of unique frames (x6) for review
    for bg in bgs:
        c = Image.new('RGBA', ((w + 4) * k * len(ims), (h + 4) * k), BG[bg])
        for i, im in enumerate(ims): c.alpha_composite(up(im, k), (i * (w + 4) * k + 2 * k, 2 * k))
        c.save(os.path.join(PREV, f'{name}-frames-{bg}.png'))
    return meta

if __name__ == '__main__':
    for name, fn, note in (
        ('idle', idle, 'Hero idle: 1px breathe (body sinks, feet planted), one blink, slow flag ripple.'),
        ('working', working, 'Working: marches in place carrying the boulder; body dips 1px on each step.'),
        ('head', head, '16px head for inline use: blink, then a double blink.'),
        ('head-working', head_working, '16px head, busy: forehead stripes light one by one (brand blue vs resting blue).')):
        fr, seq = fn(); m = export(name, fr, seq, note, bgs=('light', 'dark', 'blue') if name.startswith('head') else ('light', 'dark'))
        print(name, m['frameCount'], 'frames', m['totalMs'], 'ms')
