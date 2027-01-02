#!/usr/bin/env python3
"""Render the tray icons for the light and dark themes.

Idle and Listening take the theme's ink (``--foreground`` in
``src/routes/+layout.css``): near-black in the light theme, near-white in the
dark theme. Listening is a flat silhouette (alpha thresholded to drop the
source logo's bottom shadow); Idle keeps the artwork's shading, with lightness
scaled from the badge face to the ink and hue/chroma taken from the ink. The
maths mirrors ``tint_badge`` in ``src-tauri/src/tray.rs``, whose test checks the
committed PNGs against the CSS values, so the two cannot drift.

Requires Pillow.
"""

import math
import re
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "src-tauri/icons/icon.png"
OUTPUT = ROOT / "src-tauri/icons/tray"
LAYOUT_CSS = ROOT / "src/routes/+layout.css"
ALPHA_THRESHOLD = 224
# Main face colour of the source artwork (icons/icon.png), the shading reference.
BADGE_FACE_RGB = (59.0, 165.0, 140.0)


def linear_to_srgb(channel: float) -> float:
    c = min(max(channel, 0.0), 1.0)
    encoded = 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055
    return encoded * 255.0


def srgb_to_linear(channel: float) -> float:
    c = channel / 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def oklab_from_srgb(rgb: tuple[float, float, float]) -> tuple[float, float, float]:
    r, g, b = (srgb_to_linear(channel) for channel in rgb)
    l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b) ** (1 / 3)
    m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b) ** (1 / 3)
    s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b) ** (1 / 3)
    return (
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    )


def srgb_from_oklab(lab: tuple[float, float, float]) -> tuple[float, float, float]:
    l, a, b = lab
    l_ = l + 0.3963377774 * a + 0.2158037573 * b
    m_ = l - 0.1055613458 * a - 0.0638541728 * b
    s_ = l - 0.0894841775 * a - 1.2914855480 * b
    l3, m3, s3 = l_**3, m_**3, s_**3
    return tuple(
        linear_to_srgb(channel)
        for channel in (
            4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
            -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
            -0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3,
        )
    )


def oklch_to_rgb(lch: tuple[float, float, float]) -> tuple[int, int, int]:
    return tuple(round(channel) for channel in srgb_from_oklab(_lch_to_lab(lch)))


def _lch_to_lab(lch: tuple[float, float, float]) -> tuple[float, float, float]:
    l, c, hue = lch
    h = math.radians(hue)
    return l, c * math.cos(h), c * math.sin(h)


def tint_badge(rgb: tuple[float, float, float], ink: tuple[float, float, float]) -> tuple[int, int, int]:
    l = oklab_from_srgb(rgb)[0]
    face_l = oklab_from_srgb(BADGE_FACE_RGB)[0]
    ink_l, chroma, hue = ink
    h = math.radians(hue)
    lab = (l * ink_l / face_l, chroma * math.cos(h), chroma * math.sin(h))
    return tuple(round(channel) for channel in srgb_from_oklab(lab))


def css_foreground(block: str) -> tuple[float, float, float]:
    match = re.search(r"--foreground:\s*oklch\(([^)]+)\)", block)
    if match is None:
        raise SystemExit("--foreground not found in layout CSS")
    l, c, hue = (float(value) for value in match.group(1).split())
    return l, c, hue


def theme_inks() -> dict[str, tuple[float, float, float]]:
    css = LAYOUT_CSS.read_text(encoding="utf-8")
    light, _, dark = css.partition("\n.dark {")
    return {"light": css_foreground(light), "dark": css_foreground(dark)}


def render_listening(ink: tuple[float, float, float], destination: Path) -> None:
    source = Image.open(SOURCE).convert("RGBA")
    alpha = source.getchannel("A").point(lambda value: 255 if value >= ALPHA_THRESHOLD else 0)
    image = Image.new("RGBA", source.size, (*oklch_to_rgb(ink), 0))
    image.putalpha(alpha)
    image.save(destination)


def render_idle(ink: tuple[float, float, float], destination: Path) -> None:
    source = Image.open(SOURCE).convert("RGBA")
    pixels = list(source.getdata())
    out = Image.new("RGBA", source.size)
    out.putdata(
        [
            (*(tint_badge((r, g, b), ink) if a else (0, 0, 0)), a)
            for r, g, b, a in pixels
        ]
    )
    out.save(destination)


if __name__ == "__main__":
    OUTPUT.mkdir(parents=True, exist_ok=True)
    for theme, ink in theme_inks().items():
        render_idle(ink, OUTPUT / f"idle-{theme}.png")
        render_listening(ink, OUTPUT / f"listening-{theme}.png")
        print(f"{theme}: ink {oklch_to_rgb(ink)}")
