"""The approved Gora app icon (variant C3): a wide golem bust holding a stone on a light rounded tile.
Hand-drawn grids: 32x32 (scaled by whole numbers for every size >= 32) and a 16x15 version drawn for 16px slots."""
from PIL import Image, ImageDraw, ImageChops
import sprites as S

LIGHT = '#ECECEA'
PAL = dict(S.PAL); PAL['G'] = None

def rgba(h, a=255): return tuple(int(h[i:i+2], 16) for i in (1, 3, 5)) + (a,)
def up(im, s): return im if s == 1 else im.resize((im.width * s, im.height * s), Image.NEAREST)
def tile(n, col=LIGHT, radius=0.225):
    k = 8; m = Image.new('L', (n*k, n*k), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, n*k-1, n*k-1), radius=int(n*k*radius), fill=255)
    m = m.resize((n, n), Image.LANCZOS)
    t = Image.new('RGBA', (n, n), rgba(col)); t.putalpha(m); return t, m
def img(rows):
    w = max(len(r) for r in rows)
    im = Image.new('RGBA', (w, len(rows)), (0, 0, 0, 0))
    for y, r in enumerate(rows):
        for x, ch in enumerate(r):
            if PAL[ch]: im.putpixel((x, y), rgba(PAL[ch]))
    return im
def canvas(w, h): return [['.']*w for _ in range(h)]
def stamp(c, rows, x0, y0):
    for y, r in enumerate(rows):
        for x, ch in enumerate(r):
            if ch != '.' and 0 <= y0+y < len(c) and 0 <= x0+x < len(c[0]): c[y0+y][x0+x] = ch
def rows(c): return [''.join(r) for r in c]

HEAD_FLAT = [   # the hero head, 2 forehead rows shorter and a flatter crown; face pixels unchanged
    "...KKKKKKKKKKKKKKKKK.....",
    "..KHHHLLLLLLLLLLLMMMKK...",
    ".KKHLLLLLBBBBBBLLLMMMMK..",
    ".KHLLLLLLLLLLLLLLLLMMSMK.",
    ".KHLLLLLBBBBBBBBLLLMMMSK.",
    ".KHLLLLLLLLLLLLLLLLMMSMK.",
    "KKHLLLLLLBBBBBBLLLLMMMMK.",
    "KHLLLLLLLLLLLLLLLLLLMMMMK",
    "KLLLLLoEELLLLLLoEELLMMMMK",
    "KLLLLLEEELLLLLLEEELLMMMMK",
    "KLLLLLEEELLLLLLEEELLMMMDK",
    "KHHLLLLLLLLLLLLLLLLLMMDDK",
    ".KLLLLLLLDLLLLDLLLLMMDDK.",
    ".KLLLLLLLLDDDDLLLLLMMDDK.",
    ".KMMMMMMMMMMMMMMMMMMMDDK.",
]
FIST = [
    ".KKKK.",
    "KHHMMK",
    "KLLMMK",
    "KLLMDK",
    "KMSMDK",
    ".KKKK.",
]
STONE = [
    "..KKKKKK..",
    ".KaaaaacK.",
    "KaabbbbccK",
    "KabbbbbccK",
    "KabbcbbccK",
    "KbbbbbcccK",
    "KbcccccccK",
    ".KKKKKKKK.",
]
def c3_grid():
    c = canvas(32, 32)
    # body: shoulders 30 wide, rows 20..31
    body = [
        "KKKKKKKKKKKKKKKKKKKKKKKKKKKKKK",
        "KHHHMSDDDDDDDDDDDDDDDDDDSHHMMK",
        "KHLLMSMMMMMMMMMMMMMMMMDDSLLMMK",
        "KHLLMSLLLLLLLLLLLLLLMMMMSLLMMK",
        "KLLLMSLSLLLLLLLLLLLLMMMMSLLMDK",
        "KLLLMSLLSLLLLLLLLLLLMMMMSLLMDK",
        "KLLMMSLLLSLLLLLLLLLLMMMMSLMMDK",
        "KLLMMSLLLLLLLLLLLLLLMMMMSLMMDK",
        "KMMMDSLLLLLLLLLLLLLLMMMMSMMDDK",
        "KMMMDSLLLLLLLLLLLLLLMMMMSMMDDK",
        "KMMMDSLLLLLLLLLLLLLLMMMMSMMDDK",
        "KMMMDSLLLLLLLLLLLLLLMMMMSMMDDK",
        "KMMMDSLLLLLLLLLLLLLLMMMMSMMDDK",
    ]
    stamp(c, body, 1, 19)
    stamp(c, HEAD_FLAT, 3, 4)
    stamp(c, ["KSSSSSSSSSSSSSSSSSSSSSSSK"], 3, 19)  # neck shadow under the chin
    stamp(c, FIST, 7, 24); stamp(c, FIST, 19, 24)
    stamp(c, STONE, 11, 22)
    return rows(c)
C3_16 = [
    "..KKKKKKKKKK...",
    ".KHLLBBBBLLMK..",
    ".KHLLLLLLLLMK..",
    "KHLLBBBBBBLMMK.",
    "KLLLLLLLLLLMMK.",
    "KLLLELLLLELMMK.",
    "KLLLELDDLELMDK.",
    ".KMMMMMMMMMDK..",
    "KKKSSKKKKKSKKKK",
    "KHLSKaaabcKSLMK",
    "KLKKKabbbcKKKMK",
    "KLKLKabbccKLKDK",
    "KMKKKKKKKKKKKDK",
    "KMMSLLLLLLMSDDK",
]
def art32(): return img(c3_grid())
def art16(): return img(C3_16)

def icon(n):
    """The finished tile at n px: n == 16 is the hand-drawn 16px grid, otherwise n must be a multiple of 32."""
    t, m = tile(n, LIGHT)
    if n == 16: art, pos = art16(), (0, 2)
    else: assert n % 32 == 0, n; art, pos = up(art32(), n // 32), (0, 0)
    layer = Image.new('RGBA', (n, n), (0, 0, 0, 0)); layer.paste(art, pos, art)
    layer.putalpha(ImageChops.darker(layer.getchannel('A'), m))
    t.alpha_composite(layer); return t

# Tray template: black silhouette of the bust, eyes/stripes/mouth knocked out.
def silhouette16():
    out = Image.new('RGBA', (16, 16), (0, 0, 0, 0))
    for y, r in enumerate(C3_16):
        for x, ch in enumerate(r):
            if ch in '.G' or ch in 'BE': continue
            if (x, y) in {(6, 6), (7, 6)} and ch == 'D': continue
            out.putpixel((x, y + 2 if y + 2 < 16 else y), (0, 0, 0, 255))
    return out
