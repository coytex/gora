#!/usr/bin/env python3
"""Regenerates every Gora golem/app-icon asset in the repo from scripts/golem-art (needs Pillow; the .icns needs macOS iconutil).
  sprites.py   approved 48px poses + 16px sprite (palette, one char per pixel)
  c3.py        the approved app icon: light #ECECEA rounded tile, wide golem bust holding a stone (32 grid + hand-drawn 16)
  make_anim.py frame animations -> src/renderer/assets/golem/anim/*  (run separately: python3 make_anim.py ../../.. out)
Pixel art is only scaled by whole numbers with NEAREST. Usage: python3 scripts/golem-icons.py [repo_root]"""
import os, sys, io, base64, shutil, subprocess, tempfile, re
from PIL import Image
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(HERE)
sys.path.insert(0, os.path.join(HERE, 'golem-art'))
import sprites as SP
import c3
from c3 import LIGHT, up, rgba

def out(rel, im):
    p = os.path.join(ROOT, rel); os.makedirs(os.path.dirname(p), exist_ok=True); im.save(p); return im
def center(canvas, sp):
    canvas.alpha_composite(sp, ((canvas.width - sp.width) // 2, (canvas.height - sp.height) // 2)); return canvas
def blank(n, color=None): return Image.new('RGBA', (n, n), rgba(color) if color else (0, 0, 0, 0))
def on(n, k):
    """the icon at k x 32 px (or the 16px grid) centred on a transparent n x n canvas"""
    return center(blank(n), c3.icon(k))

# ---- poses: assets/golem/state + the onboarding character -------------------
def sprite(rows):
    im = Image.new('RGBA', (len(rows[0]), len(rows)), (0, 0, 0, 0))
    for y, r in enumerate(rows):
        for x, ch in enumerate(r):
            c = SP.PAL[ch]
            if c and ch != 'G': im.putpixel((x, y), rgba(c))
    return im
G = 'src/renderer/assets/golem'
for name, rows in (('idle', SP.HERO), ('working', SP.WORKING), ('question', SP.QUESTION), ('handoff', SP.HANDOFF), ('done', SP.DONE), ('undo', SP.UNDO)):
    for k in (1, 2, 3): out(f'{G}/state/{name}{"" if k == 1 else f"@{k}x"}.png', up(sprite(rows), k))
out('src/renderer/assets/onboarding/character.png', sprite(SP.HERO))

# ---- the app icon tile in the UI (sidebar brand): C3 at x1/x2/x3 ----------------
for k in (1, 2, 3): out(f'{G}/gora-c3-tile{"" if k == 1 else f"@{k}x"}.png', c3.icon(32 * k))

# ---- macOS: build/icon.icns, build/icon.png, build/icon-light.png ---------------
def mac(s):
    if s <= 64: return c3.icon(16 if s == 16 else s)
    k = {128: 3, 256: 6, 512: 13, 1024: 26}[s]       # ~80% plate: Apple's margin, whole-number scale
    return on(s, 32 * k)
mac_master = mac(1024)
out('build/icon-light.png', mac_master)
if shutil.which('iconutil'):
    d = tempfile.mkdtemp(); iset = os.path.join(d, 'icon.iconset'); os.makedirs(iset)
    for name, s in (('16x16', 16), ('16x16@2x', 32), ('32x32', 32), ('32x32@2x', 64), ('128x128', 128), ('128x128@2x', 256),
                    ('256x256', 256), ('256x256@2x', 512), ('512x512', 512), ('512x512@2x', 1024)):
        mac(s).save(os.path.join(iset, f'icon_{name}.png'))
    subprocess.run(['iconutil', '-c', 'icns', iset, '-o', os.path.join(ROOT, 'build/icon.icns')], check=True)
else: print('iconutil missing: build/icon.icns not regenerated')

# ---- Windows / Linux: no Apple margin (plate fills ~94%) ---------------------------
def desk(s):
    if s == 16: return c3.icon(16)
    if s == 24: return c3.icon(32).resize((24, 24), Image.LANCZOS)
    if s == 32 or s == 64: return c3.icon(s)
    if s == 48: return center(blank(48), c3.icon(32))
    return on(s, {128: 96, 256: 224, 512: 480, 1024: 960}[s])
sizes = [16, 24, 32, 48, 64, 128, 256]
ims = [desk(s) for s in sizes]
os.makedirs(os.path.join(ROOT, 'build'), exist_ok=True)
ims[-1].save(os.path.join(ROOT, 'build/icon.ico'), format='ICO', sizes=[(s, s) for s in sizes], append_images=ims[:-1], bitmap_format='png')
out('build/icon.png', desk(1024))

# ---- macOS tray template: black silhouette of the bust ---------------------------
t = c3.silhouette16()
out('build/trayTemplate.png', t); out('build/trayTemplate@2x.png', up(t, 2))

# ---- web / PWA -------------------------------------------------------------------
W = 'src/web/pwa/icons'
out(f'{W}/favicon-16.png', c3.icon(16)); out(f'{W}/favicon-32.png', c3.icon(32))
at = blank(180, LIGHT); at.alpha_composite(c3.icon(160), (10, 10)); out(f'{W}/apple-touch-icon.png', at.convert('RGB'))
out(f'{W}/icon-192.png', c3.icon(192)); out(f'{W}/icon-512.png', c3.icon(512))
mk = blank(512, LIGHT); mk.alpha_composite(c3.icon(320), (96, 96)); out(f'{W}/icon-maskable-512.png', mk.convert('RGB'))   # tile corners stay inside the 410px safe circle
out(f'{W}/login-logo.png', c3.icon(96))                                                                               # shown at 48 css px

# ---- auth-callback favicon (embedded in src/main/index.ts) ------------------------
buf = io.BytesIO(); c3.icon(32).save(buf, 'PNG'); b64 = base64.b64encode(buf.getvalue()).decode()
p = os.path.join(ROOT, 'src/main/index.ts'); s = open(p).read() if os.path.exists(p) else ''
s2 = re.sub(r'(const FAVICON_PNG = Buffer\.from\(")[A-Za-z0-9+/=]+(")', lambda m: m.group(1) + b64 + m.group(2), s)
if s2 != s: open(p, 'w').write(s2)
print('done')
