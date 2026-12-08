"""Build brand favicons from the official Mallorca logo (no new mark)."""
from __future__ import annotations

import base64
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT.parent.parent / "attached_assets" / "mallorca_logo.webp"
PUBLIC = ROOT / "public"
BRAND = PUBLIC / "brand"


def make_square(src: Image.Image, size: int, pad_ratio: float = 0.12) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 255))
    w, h = src.size
    max_w = int(size * (1 - 2 * pad_ratio))
    max_h = int(size * (1 - 2 * pad_ratio))
    scale = min(max_w / w, max_h / h)
    nw, nh = max(1, int(w * scale)), max(1, int(h * scale))
    resized = src.resize((nw, nh), Image.Resampling.LANCZOS)
    x, y = (size - nw) // 2, (size - nh) // 2
    canvas.paste(resized, (x, y), resized)
    return canvas.convert("RGB")


def main() -> None:
    BRAND.mkdir(parents=True, exist_ok=True)
    src = Image.open(SRC).convert("RGBA")
    src.save(BRAND / "mallorca-logo.webp", "WEBP", quality=90)

    sizes = {
        "favicon-16x16.png": 16,
        "favicon-32x32.png": 32,
        "favicon-48x48.png": 48,
        "apple-touch-icon.png": 180,
        "android-chrome-192x192.png": 192,
        "android-chrome-512x512.png": 512,
    }
    for name, size in sizes.items():
        make_square(src, size).save(PUBLIC / name, "PNG", optimize=True)

    make_square(src, 32).save(PUBLIC / "favicon.ico", format="ICO", sizes=[(32, 32)])

    # SVG favicon embeds the 192 PNG so tabs never fall back to the old orange square.
    png_192 = (PUBLIC / "android-chrome-192x192.png").read_bytes()
    b64 = base64.b64encode(png_192).decode("ascii")
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192" width="192" height="192">'
        '<rect width="192" height="192" fill="#000000"/>'
        f'<image href="data:image/png;base64,{b64}" width="192" height="192"/>'
        "</svg>\n"
    )
    (PUBLIC / "favicon.svg").write_text(svg, encoding="utf-8")

    print("Favicons written to", PUBLIC)


if __name__ == "__main__":
    main()
