#!/usr/bin/env python3
"""Rebuild the Android launcher icons and splash screens from CopySpeech's icon.

Source: src-tauri/icons/icon.png (1024/512 px teal speaker mark, transparent
margins). Run from mobile/: python3 scripts/generate-icons.py
"""
from pathlib import Path

from PIL import Image, ImageDraw

MOBILE = Path(__file__).resolve().parent.parent
SOURCE = (MOBILE.parent / "src-tauri" / "icons" / "icon.png").resolve()
RES = MOBILE / "android" / "app" / "src" / "main" / "res"
LAUNCHER_BG = (247, 251, 250)  # CopySpeech light background, blends with the icon's white interior
SPLASH_BG = (247, 251, 250)

DENSITIES = {"mdpi": 1.0, "hdpi": 1.5, "xhdpi": 2.0, "xxhdpi": 3.0, "xxxhdpi": 4.0}


def load_icon() -> Image.Image:
    icon = Image.open(SOURCE).convert("RGBA")
    return icon.crop(icon.getbbox())


def fit_square(image: Image.Image, size: int) -> Image.Image:
    return image.resize((size, size), Image.Resampling.LANCZOS)


def make_round(icon: Image.Image, size: int) -> Image.Image:
    scale = 4
    canvas = Image.new("RGBA", (size * scale, size * scale), LAUNCHER_BG + (255,))
    mask = Image.new("L", (size * scale, size * scale), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, size * scale - 1, size * scale - 1), fill=255)
    inner = round(size * scale * 0.82)
    art = fit_square(icon, inner)
    offset = (size * scale - inner) // 2
    canvas.alpha_composite(art, (offset, offset))
    canvas.putalpha(mask)
    return canvas.resize((size, size), Image.Resampling.LANCZOS)


def make_adaptive_foreground(icon: Image.Image, size: int) -> Image.Image:
    # 108dp canvas, artwork kept inside the 66dp safe zone.
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    inner = round(size * (66 / 108))
    art = fit_square(icon, inner)
    offset = (size - inner) // 2
    canvas.alpha_composite(art, (offset, offset))
    return canvas


def make_splash(icon: Image.Image, width: int, height: int) -> Image.Image:
    canvas = Image.new("RGB", (width, height), SPLASH_BG)
    inner = round(min(width, height) * 0.34)
    art = fit_square(icon, inner)
    canvas.paste(art, ((width - inner) // 2, (height - inner) // 2), art)
    return canvas


def main() -> None:
    icon = load_icon()
    for name, factor in DENSITIES.items():
        folder = RES / f"mipmap-{name}"
        legacy = round(48 * factor)
        fit_square(icon, legacy).save(folder / "ic_launcher.png")
        make_round(icon, legacy).save(folder / "ic_launcher_round.png")
        make_adaptive_foreground(icon, round(108 * factor)).save(folder / "ic_launcher_foreground.png")

    for splash in sorted(RES.glob("drawable*/splash.png")):
        with Image.open(splash) as existing:
            width, height = existing.size
        make_splash(icon, width, height).save(splash)

    print(f"generated launcher icons and {len(list(RES.glob('drawable*/splash.png')))} splash images from {SOURCE}")


if __name__ == "__main__":
    main()
