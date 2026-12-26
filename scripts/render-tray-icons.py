#!/usr/bin/env python3
"""Render monochrome listening tray icons for light and dark themes.

Requires Pillow. An alpha threshold removes the source logo's bottom shadow.
"""

from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "src-tauri/icons/icon.png"
OUTPUT = ROOT / "src-tauri/icons/tray"
ALPHA_THRESHOLD = 224
THEME_COLORS = {"dark": (255, 255, 255), "light": (0, 0, 0)}


def render(color: tuple[int, int, int], destination: Path) -> None:
    source = Image.open(SOURCE).convert("RGBA")
    alpha = source.getchannel("A").point(
        lambda value: 255 if value >= ALPHA_THRESHOLD else 0
    )
    image = Image.new("RGBA", source.size, (*color, 0))
    image.putalpha(alpha)
    image.save(destination)


if __name__ == "__main__":
    OUTPUT.mkdir(parents=True, exist_ok=True)
    for theme, color in THEME_COLORS.items():
        render(color, OUTPUT / f"listening-{theme}.png")
