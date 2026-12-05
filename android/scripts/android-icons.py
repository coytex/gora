#!/usr/bin/env python3
"""Android launcher/notification/in-app Gora assets from the approved C3 app icon (golem bust holding a stone, light tile).
Usage: python3 scripts/android-icons.py <gora-repo>/scripts/golem-art [mobile_repo_root]   (needs Pillow)
adaptive foreground = art cropped and centred inside the 66dp safe zone of 108dp (whole-number scale), background #ECECEA,
monochrome = white silhouette (eyes/stripes knocked out), notification = white 16px-bust silhouette, in-app sprites = golem poses."""
import os, sys
from PIL import Image, ImageDraw
ART = os.path.abspath(sys.argv[1]); ROOT = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else os.getcwd()
sys.path.insert(0, ART)
import sprites as SP
import c3
from c3 import LIGHT, up, rgba
RES = os.path.join(ROOT, 'android/app/src/main/res')
def save(im, rel):
    p = os.path.join(RES if not rel.startswith('src/') else ROOT, rel); os.makedirs(os.path.dirname(p), exist_ok=True); im.save(p)
def canvas(n): return Image.new('RGBA', (n, n), (0, 0, 0, 0))
def center(cv, sp): cv.alpha_composite(sp, ((cv.width - sp.width) // 2, (cv.height - sp.height) // 2)); return cv

grid = c3.c3_grid()
def solid(white=True):
    im = Image.new('RGBA', (32, 32), (0, 0, 0, 0))
    for y, r in enumerate(grid):
        for x, ch in enumerate(r):
            if ch not in '.GEB': im.putpixel((x, y), (255, 255, 255, 255))
    return im
FG, MONO = c3.art32(), solid()
BOX = FG.getbbox(); FG, MONO = FG.crop(BOX), MONO.crop(BOX)

DENS = [('mdpi', 1, 2), ('hdpi', 1.5, 3), ('xhdpi', 2, 4), ('xxhdpi', 3, 6), ('xxxhdpi', 4, 8)]   # (name, factor, art scale)
for d, k, s in DENS:
    fg = int(108 * k)
    assert FG.width * s <= 66 * k, (d, FG.width * s)            # inside the 66dp safe zone
    save(center(canvas(fg), up(FG, s)), f'mipmap-{d}/ic_launcher_foreground.png')
    save(center(canvas(fg), up(MONO, s)), f'mipmap-{d}/ic_launcher_monochrome.png')
    L = int(48 * k); big = c3.icon(192)
    save(big.resize((L, L), Image.LANCZOS), f'mipmap-{d}/ic_launcher.png')
    disc = Image.new('RGBA', (L * 4, L * 4), (0, 0, 0, 0)); ImageDraw.Draw(disc).ellipse((0, 0, L * 4 - 1, L * 4 - 1), fill=rgba(LIGHT))
    inner = int(L * 0.72 * 4); art = FG.resize((int(FG.width * inner / 32), int(FG.height * inner / 32)), Image.NEAREST)
    disc.alpha_composite(art, ((L * 4 - art.width) // 2, (L * 4 - art.height) // 2))
    save(disc.resize((L, L), Image.LANCZOS), f'mipmap-{d}/ic_launcher_round.png')
    n = int(24 * k); ns = {24: 1, 36: 2, 48: 3, 72: 4, 96: 5}[n]
    sil = c3.silhouette16(); px = sil.load()
    for y in range(16):
        for x in range(16):
            if px[x, y][3]: px[x, y] = (255, 255, 255, 255)
    save(center(canvas(n), up(sil, ns)), f'drawable-{d}/ic_stat_gora.png')
os.makedirs(os.path.join(RES, 'values'), exist_ok=True)
open(os.path.join(RES, 'values/gora_launcher_colors.xml'), 'w').write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="gora_launcher_background">#ECECEA</color>\n</resources>\n')

# in-app: idle/working poses (smaller arms) and the C3 tile for small marks (16px hand grid at x1, 32 grid at x2, 16 grid x3)
def sprite(rows):
    im = Image.new('RGBA', (len(rows[0]), len(rows)), (0, 0, 0, 0))
    for y, r in enumerate(rows):
        for x, ch in enumerate(r):
            c = SP.PAL[ch]
            if c and ch != 'G': im.putpixel((x, y), rgba(c))
    return im
for name, rows in (('idle', SP.HERO), ('working', SP.WORKING)):
    for k in (1, 2, 3): save(up(sprite(rows), k), f'src/assets/golem/{name}{"" if k == 1 else f"@{k}x"}.png')
save(c3.icon(16), 'src/assets/golem/gora-tile-16.png'); save(c3.icon(32), 'src/assets/golem/gora-tile-16@2x.png'); save(up(c3.icon(16), 3), 'src/assets/golem/gora-tile-16@3x.png')
