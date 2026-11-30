"""Shrinks the raw screenshots so the repository stays light: desktop shots to 1600 px wide, phone shots to 750 px wide,
element crops are left as captured. Removes exploration leftovers. Run: python scripts/social/optimize-shots.py"""
import os
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.path.normpath(os.path.join(HERE, '..', '..', 'brand', 'social', 'shots'))

saved = 0
for name in sorted(os.listdir(SHOTS)):
    path = os.path.join(SHOTS, name)
    if not name.endswith('.png'):
        continue
    if name.startswith('probe'):
        os.remove(path)
        continue
    before = os.path.getsize(path)
    im = Image.open(path).convert('RGB')
    target = 1600 if name.startswith('d-') else 750 if name.startswith('m-') else None
    if target and im.width > target:
        im = im.resize((target, round(im.height * target / im.width)), Image.LANCZOS)
    im.save(path, optimize=True)
    saved += before - os.path.getsize(path)
print('saved', round(saved / 1e6, 1), 'MB')
