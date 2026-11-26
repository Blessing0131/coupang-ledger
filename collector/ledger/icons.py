"""트레이 아이콘 그림. 남색 바탕의 영수증 + 오른쪽 아래 상태 색 점."""

from __future__ import annotations

from PIL import Image, ImageDraw

COLORS = {
    "green": "#13805A",
    "blue": "#2948C4",
    "yellow": "#E0A100",
    "red": "#C8342D",
    "gray": "#8A93A3",
}
NAVY = "#17233B"


def make_icon(level: str, size: int = 64) -> Image.Image:
    s = size / 64
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=int(14 * s), fill=NAVY)
    # 영수증(아래가 톱니)
    left, right, top, bottom = 15 * s, 43 * s, 11 * s, 47 * s
    teeth = [(left, top), (right, top), (right, bottom)]
    step = (right - left) / 6
    for i in range(6, 0, -1):
        x = left + step * (i - 0.5)
        teeth += [(x, bottom - 4 * s), (left + step * (i - 1), bottom)]
    d.polygon(teeth, fill="white")
    for y in (20, 27, 34):
        d.line([(20 * s, y * s), ((38 if y < 34 else 31) * s, y * s)], fill=NAVY, width=max(1, int(3 * s)))
    # 상태 점
    r = 13 * s
    cx, cy = size - r - 2 * s, size - r - 2 * s
    d.ellipse([cx - r - 3 * s, cy - r - 3 * s, cx + r + 3 * s, cy + r + 3 * s], fill=NAVY)
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=COLORS.get(level, COLORS["gray"]))
    return img


def write_ico(path: str, level: str = "green") -> None:
    """실행 파일 아이콘(.ico). 여러 크기를 한 파일에 담는다."""
    make_icon(level, 256).save(path, sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
