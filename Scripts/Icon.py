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
tx = SIZE / 2 - width * FOCUS_X * scale
ty = SIZE / 2 - height * FOCUS_Y * scale
tx = min(0.0, max(SIZE - width * scale, tx))
ty = min(0.0, max(SIZE - height * scale, ty))

left = -tx / scale
top = -ty / scale
side = SIZE / scale
icon = source.crop((round(left), round(top), round(left + side), round(top + side)))
icon = icon.resize((SIZE, SIZE), Image.Resampling.LANCZOS)

mask = Image.new("L", (SIZE * SUPERSAMPLE, SIZE * SUPERSAMPLE), 0)
ImageDraw.Draw(mask).ellipse(
    (0, 0, SIZE * SUPERSAMPLE - 1, SIZE * SUPERSAMPLE - 1), fill=255
)
mask = mask.resize((SIZE, SIZE), Image.Resampling.LANCZOS)

icon.putalpha(ImageChops.multiply(icon.getchannel("A"), mask))
icon.save(output, "WEBP", quality=92, method=4)
print(f"Built {output}")
