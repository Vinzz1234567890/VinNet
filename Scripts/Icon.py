import sys
from PIL import Image, ImageChops, ImageDraw

if len(sys.argv) != 3:
    sys.exit("usage: Icon.py <source> <output>")

FOCUS_X, FOCUS_Y = 0.45, 0.38
SIZE = 192
SUPERSAMPLE = 4

with Image.open(sys.argv[1]) as handle:
    source = handle.convert("RGBA")
output = sys.argv[2]
width, height = source.size

scale = max(SIZE / width, SIZE / height)
tx = min(0.0, max(SIZE - width * scale, SIZE / 2 - width * FOCUS_X * scale))
ty = min(0.0, max(SIZE - height * scale, SIZE / 2 - height * FOCUS_Y * scale))
left, top, side = -tx / scale, -ty / scale, SIZE / scale
icon = source.crop(
    (round(left), round(top), round(left + side), round(top + side))
).resize((SIZE, SIZE), Image.Resampling.LANCZOS)

mask_size = SIZE * SUPERSAMPLE
mask = Image.new("L", (mask_size, mask_size), 0)
ImageDraw.Draw(mask).ellipse((0, 0, mask_size - 1, mask_size - 1), fill=255)
mask = mask.resize((SIZE, SIZE), Image.Resampling.LANCZOS)

icon.putalpha(ImageChops.multiply(icon.getchannel("A"), mask))
icon.save(output, "WEBP", quality=92, method=4)
print(f"Built {output}")
