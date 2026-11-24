"""Convert the 刘看山 GIFs to animated WebP (~5x smaller, visually identical) and make the favicons.

    python -I scripts/kanshan_webp.py

Output next to the GIFs in web/public/kanshan/ (GIFs stay as <picture> fallback),
plus web/public/favicon.png (64px) and web/public/apple-touch-icon.png (180px).
Settings chosen by eye on idle.gif: 320px kept (downscaling made files larger), q72.
"""
import os
from pathlib import Path

from PIL import Image, ImageSequence

ROOT = Path(__file__).resolve().parent.parent
KANSHAN = ROOT / 'web' / 'public' / 'kanshan'

for gif in sorted(KANSHAN.glob('*.gif')):
    im = Image.open(gif)
    frames = [f.convert('RGBA') for f in ImageSequence.Iterator(im)]
    out = gif.with_suffix('.webp')
    frames[0].save(
        out, save_all=True, append_images=frames[1:], duration=im.info.get('duration', 50), loop=0,
        quality=72, alpha_quality=70, method=6, minimize_size=True,
    )
    print(f'{gif.name:14} {os.path.getsize(gif) // 1024:5} KB -> {out.name:15} {os.path.getsize(out) // 1024:4} KB')


def icon(size: int, path: Path, background=None):
    frame = Image.open(KANSHAN / 'idle.gif').convert('RGBA')
    box = frame.getbbox()  # crop the transparent margin so the fox fills the icon
    fox = frame.crop(box)
    side = max(fox.size)
    square = Image.new('RGBA', (side, side), background or (0, 0, 0, 0))
    square.alpha_composite(fox, ((side - fox.width) // 2, (side - fox.height) // 2))
    pad = int(side * 0.08)
    canvas = Image.new('RGBA', (side + 2 * pad, side + 2 * pad), background or (0, 0, 0, 0))
    canvas.alpha_composite(square, (pad, pad))
    canvas.resize((size, size), Image.Resampling.LANCZOS).save(path)
    print(f'{path.name:22} {size}px')


icon(64, ROOT / 'web' / 'public' / 'favicon.png')
icon(180, ROOT / 'web' / 'public' / 'apple-touch-icon.png', background=(246, 242, 234, 255))  # iOS needs opaque
