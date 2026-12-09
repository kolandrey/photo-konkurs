"""Собирает видеопрезентацию фотоконкурса (1080×1920, ~56 с).

    python video/make_video.py                    # с фоновой музыкой
    python video/make_video.py --voice voice.mp3  # + голос за кадром (музыка тише)

Нужны: Python 3 с Pillow и numpy, ffmpeg в PATH. Картинка рисуется кадр за кадром,
музыка синтезируется здесь же (никаких чужих треков и авторских прав).
"""
import argparse
import math
import subprocess
import sys
import wave
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / 'video'
W, H, FPS = 1080, 1920, 30
DUR = 60.0
# Адрес сайта в ролике не показываем (домен ещё может поменяться).
SITE = 'сайт фотоконкурса'
CTA = 'Подайте работу на сайте конкурса'

FONTS = Path('C:/Windows/Fonts')
SERIF_B = str(FONTS / 'georgiab.ttf')
SERIF = str(FONTS / 'georgia.ttf')
SANS = str(FONTS / 'arial.ttf')
SANS_B = str(FONTS / 'arialbd.ttf')

CREAM = (250, 245, 236)
INK = (52, 44, 30)
BROWN = (138, 90, 43)
GOLD = (196, 158, 86)
GREEN = (46, 110, 52)
SOFT = (122, 117, 109)
RED = (197, 48, 48)

# Сцены: (начало, конец)
# (сцены подогнаны под длину озвучки video/voice/*.mp3)
S = {'title': (0, 6.3), 'partners': (6, 15.3), 'noms': (15.0, 25.5), 'how': (25.2, 44.0),
     'rounds': (43.8, 55.2), 'cta': (54.9, DUR)}
FADE = 0.6


# ---------------------------------------------------------------- помощники
def clamp(x, a=0.0, b=1.0):
    return max(a, min(b, x))


def ease(t):
    t = clamp(t)
    return 1 - (1 - t) ** 3


def ease_io(t):
    t = clamp(t)
    return 3 * t * t - 2 * t * t * t


def prog(t, start, dur):
    return ease((t - start) / dur)


@lru_cache(None)
def font(path, size):
    return ImageFont.truetype(path, size)


@lru_cache(None)
def text_img(text, path, size, color, width=0, align='center', spacing=14):
    """Текст (с переносом по ширине) как RGBA-картинка."""
    f = font(path, size)
    lines = []
    for para in text.split('\n'):
        if not width:
            lines.append(para)
            continue
        cur = ''
        for word in para.split(' '):
            trial = (cur + ' ' + word).strip()
            if f.getlength(trial) <= width or not cur:
                cur = trial
            else:
                lines.append(cur)
                cur = word
        lines.append(cur)
    asc, desc = f.getmetrics()
    lh = asc + desc
    w = int(max(f.getlength(l) for l in lines)) + 8
    h = lh * len(lines) + spacing * (len(lines) - 1) + 8
    im = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    for i, l in enumerate(lines):
        lw = f.getlength(l)
        x = (w - lw) / 2 if align == 'center' else 4
        d.text((x, 4 + i * (lh + spacing)), l, font=f, fill=color)
    return im


def with_alpha(im, a):
    if a >= 0.999:
        return im
    im = im.copy()
    lut = [int(i * a) for i in range(256)]
    im.putalpha(im.getchannel('A').point(lut))
    return im


def put(canvas, im, cx, cy, a=1.0, scale=1.0):
    """Кладёт картинку центром в (cx, cy) с прозрачностью a и масштабом."""
    if a <= 0.003:
        return
    if abs(scale - 1) > 0.002:
        im = im.resize((max(1, int(im.width * scale)), max(1, int(im.height * scale))), Image.LANCZOS)
    im = with_alpha(im, a)
    canvas.alpha_composite(im, (int(cx - im.width / 2), int(cy - im.height / 2)))


def label(canvas, text, cx, cy, size, a=1.0, path=SANS, color=INK, width=0, dy=0):
    put(canvas, text_img(text, path, size, color, width), cx, cy + dy, a)


def rrect(size, radius, fill, outline=None, width=0, shadow=False):
    w, h = size
    pad = 40 if shadow else 0
    im = Image.new('RGBA', (w + 2 * pad, h + 2 * pad), (0, 0, 0, 0))
    if shadow:
        sh = Image.new('RGBA', im.size, (0, 0, 0, 0))
        ImageDraw.Draw(sh).rounded_rectangle((pad, pad + 10, pad + w, pad + h + 10), radius, fill=(80, 60, 30, 60))
        im = sh.filter(ImageFilter.GaussianBlur(18))
    ImageDraw.Draw(im).rounded_rectangle((pad, pad, pad + w, pad + h), radius, fill=fill, outline=outline, width=width)
    return im


def scene_alpha(t, name):
    a, b = S[name]
    if t < a or t > b:
        return 0.0
    fin = 1 if a == 0 else ease_io((t - a) / FADE)
    fout = 1 if b >= DUR else ease_io((b - t) / FADE)
    return min(fin, fout)


# ---------------------------------------------------------------- фон
def make_background():
    y = np.linspace(0, 1, H)[:, None]
    x = np.linspace(0, 1, W)[None, :]
    top = np.array([253, 248, 238]); bot = np.array([240, 228, 205])
    g = top * (1 - y[..., None]) + bot * y[..., None]
    g = np.broadcast_to(g, (H, W, 3)).copy()
    # лёгкая виньетка
    r = np.sqrt((x - 0.5) ** 2 + ((y - 0.45) * 0.6) ** 2)
    g *= (1 - 0.10 * np.clip(r * 1.6, 0, 1))[..., None]
    return Image.fromarray(g.astype(np.uint8)).convert('RGBA')


def make_glow(size, color, strength):
    s = size
    yy, xx = np.mgrid[0:s, 0:s]
    r = np.sqrt((xx - s / 2) ** 2 + (yy - s / 2) ** 2) / (s / 2)
    a = np.clip(1 - r, 0, 1) ** 2 * strength
    im = np.zeros((s, s, 4), np.uint8)
    im[..., :3] = color
    im[..., 3] = (a * 255).astype(np.uint8)
    return Image.fromarray(im, 'RGBA')


def draw_wreath(size, t):
    """Тонкий золотой венок из листиков (как в логотипе усадьбы)."""
    im = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    c = size / 2
    R = size * 0.44
    n = 46
    shown = int(n * clamp(t))
    for i in range(shown):
        ang = -math.pi / 2 + 2 * math.pi * i / n
        x, y = c + R * math.cos(ang), c + R * math.sin(ang)
        side = 1 if i % 2 else -1
        la = ang + math.pi / 2 + side * 0.6
        lx, ly = x + 22 * math.cos(la), y + 22 * math.sin(la)
        d.line((x, y, lx, ly), fill=GOLD + (200,), width=3)
        d.ellipse((lx - 9, ly - 5, lx + 9, ly + 5), fill=(120, 150, 70, 210))
    d.arc((c - R, c - R, c + R, c + R), -90, -90 + 360 * clamp(t), fill=GOLD + (230,), width=4)
    return im


# ---------------------------------------------------------------- значки
def icon_camera(s):
    im = Image.new('RGBA', (s, s), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    d.rounded_rectangle((s * .08, s * .28, s * .92, s * .84), s * .1, fill=BROWN)
    d.rounded_rectangle((s * .32, s * .16, s * .62, s * .32), s * .05, fill=BROWN)
    d.ellipse((s * .3, s * .37, s * .7, s * .77), fill=CREAM)
    d.ellipse((s * .38, s * .45, s * .62, s * .69), fill=(90, 60, 30))
    d.ellipse((s * .74, s * .36, s * .84, s * .44), fill=GOLD)
    return im


def icon_house(s):
    im = Image.new('RGBA', (s, s), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    d.polygon([(s * .1, s * .5), (s * .5, s * .14), (s * .9, s * .5)], fill=(176, 72, 52))
    d.rectangle((s * .2, s * .48, s * .8, s * .88), fill=(232, 200, 140))
    d.rectangle((s * .43, s * .62, s * .57, s * .88), fill=BROWN)
    d.rectangle((s * .26, s * .56, s * .38, s * .68), fill=(150, 200, 230))
    d.rectangle((s * .62, s * .56, s * .74, s * .68), fill=(150, 200, 230))
    d.rectangle((s * .02, s * .88, s * .98, s * .92), fill=(110, 160, 70))
    return im


def icon_church(s):
    im = Image.new('RGBA', (s, s), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    d.rectangle((s * .25, s * .5, s * .75, s * .9), fill=(245, 240, 228), outline=GREEN, width=3)
    d.ellipse((s * .33, s * .3, s * .67, s * .58), fill=(250, 246, 235), outline=GREEN, width=3)
    d.rectangle((s * .33, s * .45, s * .67, s * .52), fill=(250, 246, 235))
    d.line((s * .5, s * .08, s * .5, s * .3), fill=GOLD, width=5)
    d.line((s * .42, s * .15, s * .58, s * .15), fill=GOLD, width=5)
    d.line((s * .44, s * .23, s * .56, s * .21), fill=GOLD, width=4)
    d.rectangle((s * .44, s * .7, s * .56, s * .9), fill=GREEN)
    d.rectangle((s * .05, s * .9, s * .95, s * .94), fill=(110, 160, 70))
    return im


def photo_tile(w, h, kind):
    """Картинка-«фотография»: закат над полем или храм."""
    y = np.linspace(0, 1, h)[:, None, None]
    if kind == 0:
        sky = np.array([255, 196, 120]) * (1 - y) + np.array([250, 230, 190]) * y
    else:
        sky = np.array([140, 190, 235]) * (1 - y) + np.array([220, 236, 248]) * y
    arr = np.broadcast_to(sky, (h, w, 3)).astype(np.uint8)
    im = Image.fromarray(arr).convert('RGBA'); d = ImageDraw.Draw(im)
    d.polygon([(0, h * .72), (w * .35, h * .6), (w * .7, h * .7), (w, h * .62), (w, h), (0, h)], fill=(96, 150, 70))
    if kind == 0:
        d.ellipse((w * .6, h * .25, w * .8, h * .45), fill=(255, 240, 190))
        d.rectangle((w * .15, h * .55, w * .3, h * .72), fill=(200, 150, 100))
        d.polygon([(w * .12, h * .56), (w * .225, h * .46), (w * .33, h * .56)], fill=(150, 70, 50))
    else:
        church = icon_church(int(h * .6))
        im.alpha_composite(church, (int(w * .5 - church.width / 2), int(h * .2)))
    m = Image.new('L', (w, h), 0); ImageDraw.Draw(m).rounded_rectangle((0, 0, w - 1, h - 1), 18, fill=255)
    im.putalpha(m)
    return im


# ---------------------------------------------------------------- телефон
PW, PH = 640, 1240


def phone_frame():
    im = Image.new('RGBA', (PW + 80, PH + 80), (0, 0, 0, 0))
    sh = Image.new('RGBA', im.size, (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle((40, 54, 40 + PW, 54 + PH), 70, fill=(60, 40, 20, 90))
    im = sh.filter(ImageFilter.GaussianBlur(22))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((40, 40, 40 + PW, 40 + PH), 70, fill=(34, 30, 28))
    d.rounded_rectangle((58, 58, 22 + PW, 22 + PH), 56, fill=CREAM)
    d.rounded_rectangle((40 + PW / 2 - 70, 70, 40 + PW / 2 + 70, 96), 13, fill=(34, 30, 28))
    return im


PHONE = None
PHOTOS = None


def phone_screen(step, p, t):
    """Содержимое экрана телефона для шага 0..4 (p — прогресс шага 0..1)."""
    sw, sh = PW - 36, PH - 36
    im = Image.new('RGBA', (sw, sh), CREAM + (255,))
    d = ImageDraw.Draw(im)
    # адресная строка
    d.rounded_rectangle((24, 60, sw - 24, 120), 30, fill=(255, 255, 255), outline=(225, 215, 200), width=2)
    url = SITE
    if step == 0:
        url = SITE[:int(len(SITE) * clamp(p * 1.6))]
    im.alpha_composite(text_img('🔒 ' if False else url, SANS, 26, INK), (50, 74))
    if step == 0 and p < 0.62 and int(t * 3) % 2 == 0:
        x = 54 + font(SANS, 26).getlength(url)
        d.line((x, 78, x, 108), fill=INK, width=2)
    # шапка сайта
    d.text((32, 150), 'Фотоконкурс', font=font(SERIF_B, 44), fill=INK)
    y = 230
    if step <= 1:
        d.text((32, y), 'Город и село · Храмы', font=font(SANS, 28), fill=SOFT)
        bp = ease(p * 2) if step == 0 else 1
        pulse = 1 + (0.06 * math.sin(t * 8) if step == 1 and p < 0.7 else 0)
        btn = rrect((int(420 * pulse), int(96 * pulse)), 24, BROWN + (255,))
        put(im, btn, sw / 2, 380, bp)
        put(im, text_img('📤 Подать работу'.replace('📤 ', ''), SANS_B, 36, (255, 255, 255)), sw / 2, 380, bp)
        put(im, rrect((420, 96), 24, (255, 255, 255, 255), outline=BROWN, width=3), sw / 2, 500, bp)
        put(im, text_img('Ход голосования', SANS_B, 32, BROWN), sw / 2, 500, bp)
        # мини-галерея
        for i in range(4):
            px, py = 40 + (i % 2) * (sw - 80) / 2 + 8, 600 + (i // 2) * 250
            tile = PHOTOS[i % 2].resize((int((sw - 80) / 2 - 16), 220))
            im.alpha_composite(with_alpha(tile, bp), (int(px), int(py)))
        if step == 1:  # палец нажимает
            fp = clamp((p - 0.35) / 0.3)
            put_finger(im, sw / 2 + 70, 380, clamp((p - 0.3) / 0.15) * (1 - clamp((p - 0.85) / 0.15)),
                       clamp((p - 0.6) / 0.25))
        return im
    # форма подачи
    d.text((32, y), 'Подать работу', font=font(SERIF_B, 36), fill=BROWN)
    fields = [('Автор', 'Мария Иванова'), ('Возраст', '10 лет'), ('Возрастная группа', 'Школьники 7–12 лет'),
              ('Номинация', 'Храмы')]
    fy = 300
    for i, (k, v) in enumerate(fields):
        d.text((36, fy), k, font=font(SANS, 24), fill=SOFT)
        d.rounded_rectangle((32, fy + 34, sw - 32, fy + 96), 14, fill=(255, 255, 255), outline=(225, 215, 200), width=2)
        if step == 2:
            fp = clamp(p * 5 - i * 1.0)
            txt = v[:int(len(v) * fp)]
        else:
            txt = v
        if txt:
            d.text((50, fy + 48), txt, font=font(SANS, 28), fill=INK)
        fy += 122
    # фото
    d.text((36, fy), 'Фотографии', font=font(SANS, 24), fill=SOFT)
    bx = [32, sw / 2 + 8]
    for i in range(2):
        box = (bx[i], fy + 36, bx[i] + sw / 2 - 40, fy + 236)
        d.rounded_rectangle(box, 18, fill=(255, 255, 255), outline=(210, 195, 170), width=3)
        d.text((box[0] + 60, fy + 120), f'📷 Фото {i + 1}'.replace('📷 ', ''), font=font(SANS, 26), fill=SOFT)
        if step >= 3:
            fp = 1 if step > 3 else clamp((p - 0.15 - i * 0.3) / 0.3)
            if fp > 0:
                tile = PHOTOS[i].resize((int(sw / 2 - 40), 200))
                im.alpha_composite(with_alpha(tile, ease(fp)), (int(box[0]), int(box[1])))
    fy += 270
    # кнопка отправки
    btn = rrect((sw - 64, 92), 22, (GREEN if step == 4 and p > 0.3 else BROWN) + (255,))
    put(im, btn, sw / 2, fy + 46)
    put(im, text_img('Отправить работу', SANS_B, 34, (255, 255, 255)), sw / 2, fy + 46)
    if step == 4:
        fp = clamp(p / 0.25)
        put_finger(im, sw / 2 + 80, fy + 46, clamp((p - 0.05) / 0.1) * (1 - clamp((p - 0.4) / 0.1)),
                   clamp((p - 0.2) / 0.2))
        if p > 0.35:  # окно «работа принята»
            a = ease((p - 0.35) / 0.2)
            veil = Image.new('RGBA', (sw, sh), (40, 30, 20, int(110 * a)))
            im.alpha_composite(veil)
            card = rrect((sw - 80, 420), 30, (255, 255, 255, 255))
            cd = ImageDraw.Draw(card)
            cd.ellipse(((sw - 80) / 2 - 60, 40, (sw - 80) / 2 + 60, 160), fill=GREEN)
            cd.line(((sw - 80) / 2 - 30, 100, (sw - 80) / 2 - 8, 125, (sw - 80) / 2 + 35, 75), fill=(255, 255, 255), width=12)
            card.alpha_composite(text_img('Работа принята!', SERIF_B, 40, INK), (int((sw - 80) / 2 - text_img('Работа принята!', SERIF_B, 40, INK).width / 2), 190))
            num = text_img('Номер работы: 27', SANS_B, 38, BROWN)
            card.alpha_composite(num, (int((sw - 80) / 2 - num.width / 2), 270))
            sv = text_img('сохраните его', SANS, 28, SOFT)
            card.alpha_composite(sv, (int((sw - 80) / 2 - sv.width / 2), 330))
            put(im, card, sw / 2, sh / 2, a, 0.85 + 0.15 * a)
    return im


FINGER_TIP = (118, 14)  # кончик указательного пальца на картинке finger()


@lru_cache(None)
def finger():
    """Рука с вытянутым указательным пальцем: ноготь, складки, тени."""
    K = 3  # рисуем крупно и уменьшаем — края получаются гладкими
    w, h = 260 * K, 420 * K
    skin, dark, light = (238, 196, 160), (196, 142, 108), (250, 222, 196)
    hand = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(hand)
    s = lambda *v: tuple(x * K for x in v)
    ol = 3 * K
    # ладонь и кулак
    d.rounded_rectangle(s(70, 190, 250, 410), 70 * K, fill=skin, outline=dark, width=ol)
    # большой палец, прижатый сбоку
    d.rounded_rectangle(s(40, 235, 150, 300), 32 * K, fill=skin, outline=dark, width=ol)
    d.arc(s(108, 250, 140, 290), 270, 90, fill=dark, width=2 * K)
    # согнутые пальцы
    for k, y in enumerate((200, 248, 296)):
        d.rounded_rectangle(s(150 + k * 4, y, 248, y + 54), 26 * K, fill=skin, outline=dark, width=ol)
        d.arc(s(205, y + 10, 240, y + 44), 300, 60, fill=dark, width=2 * K)
    # указательный палец
    d.rounded_rectangle(s(88, 4, 148, 250), 30 * K, fill=skin, outline=dark, width=ol)
    # объём: светлая полоса посередине
    mask = Image.new('L', (w, h), 0)  # маска размываем отдельно, иначе по краям появляется серый
    ImageDraw.Draw(mask).rounded_rectangle(s(100, 24, 120, 228), 10 * K, fill=150)
    hl = Image.new('RGBA', (w, h), light + (0,))
    hl.putalpha(mask.filter(ImageFilter.GaussianBlur(7 * K)))
    hand.alpha_composite(hl)
    edge = Image.new('L', (w, h), 0)  # тень по правому краю пальца
    ImageDraw.Draw(edge).rounded_rectangle(s(132, 30, 146, 240), 7 * K, fill=110)
    sh_r = Image.new('RGBA', (w, h), dark + (0,))
    sh_r.putalpha(edge.filter(ImageFilter.GaussianBlur(5 * K)))
    hand.alpha_composite(sh_r)
    d = ImageDraw.Draw(hand)
    # ноготь
    d.rounded_rectangle(s(99, 14, 137, 66), 17 * K, fill=(247, 214, 200), outline=(214, 160, 140), width=2 * K)
    d.rounded_rectangle(s(103, 16, 133, 28), 8 * K, fill=(255, 244, 236))
    # складки на суставах
    for y in (112, 118, 178, 184):
        d.arc(s(96, y - 8, 140, y + 8), 20, 160, fill=dark, width=2 * K)
    hand = hand.resize((260, 420), Image.LANCZOS)
    # мягкая тень
    out = Image.new('RGBA', (300, 460), (0, 0, 0, 0))
    sh = Image.new('RGBA', out.size, (0, 0, 0, 0))
    sh.paste((60, 40, 25, 90), (14, 22), hand)
    out = sh.filter(ImageFilter.GaussianBlur(10))
    out.alpha_composite(hand, (0, 0))
    return out


def put_finger(im, tx, ty, a, press=0.0):
    """Точка касания, как на сенсорном экране: полупрозрачный кружок, при нажатии темнеет и расходится волной."""
    if a <= 0.01:
        return
    s = 200
    dot = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(dot)
    c = s / 2
    r = 34 * (1 - 0.12 * press)
    if press > 0:  # волна от касания
        rr = r + 60 * press
        d.ellipse((c - rr, c - rr, c + rr, c + rr), outline=(255, 255, 255, int(200 * (1 - press))), width=5)
    d.ellipse((c - r - 3, c - r - 3, c + r + 3, c + r + 3), fill=(40, 30, 20, int(60 + 60 * press)))
    d.ellipse((c - r, c - r, c + r, c + r), fill=(255, 255, 255, int(150 + 60 * press)))
    put(im, dot, tx, ty, a)


# ---------------------------------------------------------------- сцены
LOGO_P = LOGO_T = LOGO_D = None


def scene_title(c, t, a):
    put(c, draw_wreath(760, prog(t, 0.2, 2.2)), W / 2, 760, a)
    put(c, icon_camera(260), W / 2, 700, a * prog(t, 0.6, 0.8), 0.7 + 0.3 * prog(t, 0.6, 0.8))
    label(c, 'ФОТОКОНКУРС', W / 2, 1230, 108, a * prog(t, 1.0, 0.9), SERIF_B, INK, dy=40 * (1 - prog(t, 1.0, 0.9)))
    label(c, '«Город и село» · «Храмы»', W / 2, 1360, 58, a * prog(t, 1.6, 0.9), SERIF, BROWN, dy=30 * (1 - prog(t, 1.6, 0.9)))
    label(c, 'Покажите красоту родного края!', W / 2, 1480, 46, a * prog(t, 2.4, 0.9), SANS, SOFT)


def scene_partners(c, t, a):
    t0 = S['partners'][0]
    label(c, 'Проект создан', W / 2, 270, 74, a * prog(t, t0 + 0.2, 0.7), SERIF_B, INK)
    label(c, 'при поддержке', W / 2, 365, 74, a * prog(t, t0 + 0.4, 0.7), SERIF_B, INK)
    line = Image.new('RGBA', (600, 6), (0, 0, 0, 0))
    lp = prog(t, t0 + 0.6, 1.0)
    ImageDraw.Draw(line).rectangle((300 - 300 * lp, 0, 300 + 300 * lp, 5), fill=GOLD + (255,))
    put(c, line, W / 2, 440, a)
    for i, (logo, name, sub) in enumerate([(LOGO_P, 'Усадьба Плетнёво', 'фермерское хозяйство'),
                                           (LOGO_T, 'Троицкий храм', 'в селе Троица'),
                                           (LOGO_D, 'Троицкий Дом культуры', 'в селе Троица')]):
        st = t0 + 1.0 + i * 1.2
        p = prog(t, st, 1.0)
        cy = 700 + i * 470
        card = rrect((900, 420), 40, (255, 255, 255, 235), shadow=True)
        put(c, card, W / 2, cy + 10, a * p)
        bob = 5 * math.sin((t - st) * 1.6) if p > 0.99 else 0
        put(c, logo, W / 2 - 220, cy + bob, a * p, 0.5 + 0.35 * p)
        label(c, name, W / 2 + 175, cy - 45, 48, a * prog(t, st + 0.3, 0.7), SERIF_B, INK, width=400)
        label(c, sub, W / 2 + 175, cy + 95, 36, a * prog(t, st + 0.5, 0.7), SANS, SOFT, width=380)


def scene_noms(c, t, a):
    t0 = S['noms'][0]
    label(c, 'Две номинации', W / 2, 300, 76, a * prog(t, t0 + 0.2, 0.7), SERIF_B, INK)
    for i, (ic, name) in enumerate([(icon_house(220), 'Город и село'), (icon_church(220), 'Храмы')]):
        p = prog(t, t0 + 0.6 + i * 0.5, 0.8)
        cx = W / 2 + (i * 2 - 1) * 235
        put(c, rrect((430, 430), 36, (255, 255, 255, 240), shadow=True), cx, 640, a * p)
        put(c, ic, cx, 590, a * p, 0.7 + 0.3 * p)
        label(c, name, cx, 760, 46, a * p, SERIF_B, BROWN)
    label(c, 'Возрастные группы', W / 2, 1000, 60, a * prog(t, t0 + 2.0, 0.7), SERIF_B, INK)
    groups = ['Дошкольники (до 7 лет)', 'Школьники 7–12 лет', 'Школьники 13–17 лет',
              'Взрослые (18 лет и старше)', 'Семейная работа']
    for i, g in enumerate(groups):
        p = prog(t, t0 + 2.6 + i * 0.45, 0.6)
        y = 1120 + i * 125
        chip = rrect((760, 100), 50, (255, 255, 255, 245), outline=GOLD + (255,), width=3)
        put(c, chip, W / 2 + 60 * (1 - p), y, a * p)
        label(c, g, W / 2 + 60 * (1 - p), y, 44, a * p, SANS, INK)


def scene_how(c, t, a):
    t0, t1 = S['how']
    steps = ['Откройте сайт конкурса', 'Нажмите «Подать работу»', 'Укажите имя, возраст,\nгруппу и номинацию',
             'Прикрепите 1–2 фото', 'Отправьте — и получите\nномер работы']
    span = (t1 - t0 - 0.4) / len(steps)
    k = int(clamp((t - t0) / span, 0, len(steps) - 0.001))
    p = clamp((t - t0 - k * span) / span)
    label(c, 'Как принять участие', W / 2, 170, 70, a * prog(t, t0 + 0.1, 0.6), SERIF_B, INK)
    # номер шага и подпись
    ta = a * ease(p * 4) * (1 if k == len(steps) - 1 else 1 - ease((p - 0.88) / 0.12))
    badge = Image.new('RGBA', (110, 110), (0, 0, 0, 0))
    ImageDraw.Draw(badge).ellipse((0, 0, 109, 109), fill=BROWN)
    put(c, badge, 140, 330, ta)
    put(c, text_img(str(k + 1), SANS_B, 60, (255, 255, 255)), 140, 326, ta)
    put(c, text_img(steps[k], SANS_B, 50, INK, 0, 'left'), 230 + text_img(steps[k], SANS_B, 50, INK, 0, 'left').width / 2, 330, ta)
    # прогресс шагов
    for i in range(len(steps)):
        col = BROWN if i <= k else (215, 200, 175)
        dot = Image.new('RGBA', (30, 30), (0, 0, 0, 0)); ImageDraw.Draw(dot).ellipse((0, 0, 29, 29), fill=col)
        put(c, dot, W / 2 + (i - 2) * 60, 1855, a)
    # телефон
    pa = a * prog(t, t0 + 0.2, 0.8)
    scr = phone_screen(k, p, t)
    ph = PHONE.copy()
    ph.alpha_composite(scr, (58, 58))
    m = Image.new('L', ph.size, 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, ph.width, ph.height), 70, fill=255)
    put(c, ph, W / 2, 1110 + 80 * (1 - pa), pa, 0.95)


def scene_rounds(c, t, a):
    t0 = S['rounds'][0]
    label(c, 'Жюри оценивает', W / 2, 300, 72, a * prog(t, t0 + 0.1, 0.6), SERIF_B, INK)
    label(c, 'работы в три тура', W / 2, 390, 72, a * prog(t, t0 + 0.3, 0.6), SERIF_B, INK)
    names = [('1 тур', 'проходит /\nне проходит'), ('2 тур', 'лучшие\nиз лучших'), ('Финал', 'победители')]
    for i, (n, sub) in enumerate(names):
        p = prog(t, t0 + 0.8 + i * 0.7, 0.7)
        cx = W / 2 + (i - 1) * 330
        r = 130
        circ = Image.new('RGBA', (2 * r + 10, 2 * r + 10), (0, 0, 0, 0))
        ImageDraw.Draw(circ).ellipse((5, 5, 2 * r + 5, 2 * r + 5), fill=(GOLD if i == 2 else BROWN) + (255,))
        put(c, circ, cx, 650, a * p, 0.6 + 0.4 * p)
        put(c, text_img(n, SERIF_B, 52, (255, 255, 255)), cx, 640, a * p)
        label(c, sub, cx, 860, 36, a * p, SANS, SOFT)
        if i < 2:
            ap = prog(t, t0 + 1.2 + i * 0.7, 0.5)
            arr = Image.new('RGBA', (80, 40), (0, 0, 0, 0))
            ImageDraw.Draw(arr).polygon([(0, 12), (55, 12), (55, 0), (80, 20), (55, 40), (55, 28), (0, 28)], fill=GOLD + (255,))
            put(c, arr, cx + 165, 650, a * ap)
    # «ход голосования онлайн» — живая диаграмма
    lp = prog(t, t0 + 3.0, 0.8)
    put(c, rrect((900, 640), 40, (255, 255, 255, 240), shadow=True), W / 2, 1370, a * lp)
    dot = Image.new('RGBA', (30, 30), (0, 0, 0, 0)); ImageDraw.Draw(dot).ellipse((0, 0, 29, 29), fill=RED)
    put(c, dot, W / 2 - 330, 1130, a * lp * (0.55 + 0.45 * math.sin(t * 6)))
    label(c, 'Ход голосования онлайн', W / 2 + 20, 1128, 46, a * lp, SANS_B, INK)
    vals = [0.9, 0.65, 0.8, 0.35, 0.55]
    for i, v in enumerate(vals):
        bp = prog(t, t0 + 3.5 + i * 0.25, 1.2)
        h = int(380 * v * bp)
        bar = Image.new('RGBA', (110, 400), (0, 0, 0, 0))
        out = v < 0.5
        ImageDraw.Draw(bar).rounded_rectangle((0, 400 - max(h, 2), 109, 399), 14, fill=((200, 190, 175) if out else GREEN) + (255,))
        put(c, bar, W / 2 - 320 + i * 160, 1410, a * lp)
        if out and bp > 0.95:
            label(c, 'выбыла', W / 2 - 320 + i * 160, 1640, 28, a * lp, SANS, SOFT)


def scene_cta(c, t, a):
    t0 = S['cta'][0]
    put(c, draw_wreath(700, 1), W / 2, 640, a * prog(t, t0 + 0.1, 0.8))
    put(c, icon_camera(220), W / 2, 600, a * prog(t, t0 + 0.2, 0.8))
    label(c, 'Ждём ваши', W / 2, 1060, 92, a * prog(t, t0 + 0.3, 0.7), SERIF_B, INK)
    label(c, 'фотографии!', W / 2, 1170, 92, a * prog(t, t0 + 0.5, 0.7), SERIF_B, BROWN)
    p = prog(t, t0 + 1.0, 0.8)
    put(c, rrect((960, 120), 60, BROWN + (255,), shadow=True), W / 2, 1340, a * p, 0.9 + 0.1 * p)
    put(c, text_img(CTA, SANS_B, 44, (255, 255, 255)), W / 2, 1340, a * p, 0.9 + 0.1 * p)
    lp = prog(t, t0 + 1.6, 0.8)
    label(c, 'При поддержке', W / 2, 1530, 36, a * lp, SANS, SOFT)
    put(c, LOGO_P, W / 2 - 270, 1700, a * lp, 0.45)
    put(c, LOGO_T, W / 2, 1700, a * lp, 0.5)
    put(c, LOGO_D, W / 2 + 270, 1700, a * lp, 0.5)


SCENES = [('title', scene_title), ('partners', scene_partners), ('noms', scene_noms), ('how', scene_how),
          ('rounds', scene_rounds), ('cta', scene_cta)]


# ---------------------------------------------------------------- музыка
def synth_music(path, dur):
    """Спокойная фоновая музыка: аккорды D–Bm–G–A + колокольчики."""
    sr = 44100
    n = int(sr * dur)
    tt = np.arange(n) / sr
    out = np.zeros(n)
    hz = lambda m: 440 * 2 ** ((m - 69) / 12)
    chords = [[50, 57, 62, 66, 69], [47, 54, 59, 62, 66], [43, 50, 55, 59, 62], [45, 52, 57, 61, 64]]
    bar = 3.5
    nb = int(math.ceil(dur / bar))
    for b in range(nb):
        ch = chords[b % 4]
        st = b * bar
        i0, i1 = int(st * sr), min(n, int((st + bar + 1.2) * sr))
        seg = tt[i0:i1] - st
        env = np.clip(seg / 0.9, 0, 1) * np.clip((bar + 1.2 - seg) / 1.2, 0, 1)
        for m in ch:
            f = hz(m)
            w = (np.sin(2 * np.pi * f * seg) + 0.35 * np.sin(2 * np.pi * 2 * f * seg + 0.3)
                 + 0.12 * np.sin(2 * np.pi * 3 * f * seg)) * (0.6 + 0.4 * np.sin(2 * np.pi * 0.25 * seg + m))
            out[i0:i1] += w * env * (0.11 if m < 55 else 0.07)
        # колокольчики: арпеджио
        arp = [ch[2] + 12, ch[3] + 12, ch[4] + 12, ch[3] + 12, ch[2] + 24, ch[4] + 12, ch[3] + 12]
        step = bar / 8
        for j, m in enumerate(arp):
            if (b + j) % 3 == 2:
                continue
            s0 = int((st + j * step) * sr)
            L = min(int(1.8 * sr), n - s0)
            if L <= 0:
                continue
            s = np.arange(L) / sr
            f = hz(m)
            bell = (np.sin(2 * np.pi * f * s) + 0.25 * np.sin(2 * np.pi * 2.01 * f * s)) * np.exp(-s * 3.2)
            out[s0:s0 + L] += bell * 0.05
    # эхо
    for dl, g in [(0.33, 0.32), (0.66, 0.16)]:
        k = int(dl * sr)
        out[k:] += out[:-k] * g
    fade = np.clip(tt / 1.5, 0, 1) * np.clip((dur - tt) / 2.5, 0, 1)
    out *= fade
    out /= np.max(np.abs(out)) + 1e-9
    out *= 0.6
    st = np.stack([out, np.roll(out, 300) * 0.96], 1)
    with wave.open(str(path), 'wb') as wv:
        wv.setnchannels(2); wv.setsampwidth(2); wv.setframerate(sr)
        wv.writeframes((st * 32767).astype(np.int16).tobytes())


# ---------------------------------------------------------------- сборка
MUSIC_VOL = 0.45  # громкость музыки из библиотеки (до приглушения под голосом)
SFX_VOL = 0.6  # эффекты: ~ −5 dB (KIT K4.1)


def main():
    global PHONE, PHOTOS, LOGO_P, LOGO_T, LOGO_D
    ap = argparse.ArgumentParser()
    ap.add_argument('--voice', help='файл с голосом за кадром (mp3/wav)')
    ap.add_argument('--preview', type=float, nargs='*', help='только кадры в указанные секунды (png)')
    args = ap.parse_args()

    bg = make_background()
    glow = make_glow(900, (255, 226, 160), 0.55)
    PHONE = phone_frame()
    PHOTOS = [photo_tile(300, 220, 0), photo_tile(300, 220, 1)]
    LOGO_P = Image.open(ROOT / 'img' / 'pletnevo.webp').convert('RGBA')
    LOGO_P.thumbnail((360, 400), Image.LANCZOS)
    LOGO_T = Image.open(ROOT / 'img' / 'troitsa.webp').convert('RGBA')
    LOGO_T.thumbnail((380, 380), Image.LANCZOS)
    LOGO_D = Image.open(ROOT / 'img' / 'dk.webp').convert('RGBA')
    LOGO_D.thumbnail((380, 380), Image.LANCZOS)

    def frame(t):
        c = bg.copy()
        c.alpha_composite(glow, (int(W / 2 - 450 + 220 * math.sin(t * 0.21)), int(300 + 260 * math.sin(t * 0.13 + 1))))
        for name, fn in SCENES:
            a = scene_alpha(t, name)
            if a > 0:
                fn(c, t, a)
        return c

    if args.preview is not None:
        for s in args.preview:
            frame(s).convert('RGB').save(OUT_DIR / f'preview_{s:05.1f}.jpg', quality=85)
        return

    # музыка из библиотеки «Библейских историй» и звуки анимации (video/sound.py), иначе синтезированная музыка
    bed, sfx = OUT_DIR / 'music_bed.wav', OUT_DIR / 'sfx.wav'
    music = OUT_DIR / 'music.wav'
    if bed.exists():
        music = bed
    else:
        synth_music(music, DUR)
    silent = OUT_DIR / '_silent.mp4'
    cmd = ['ffmpeg', '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS),
           '-i', '-', '-c:v', 'libx264', '-preset', 'medium', '-crf', '21', '-pix_fmt', 'yuv420p', str(silent)]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    total = int(DUR * FPS)
    for i in range(total):
        img = frame(i / FPS).convert('RGB')
        proc.stdin.write(img.tobytes())
        if i == int(16 * FPS):
            img.save(OUT_DIR / 'poster.jpg', quality=85)
        if i % 150 == 0:
            print(f'{i}/{total}', file=sys.stderr, flush=True)
    proc.stdin.close(); proc.wait()

    final = OUT_DIR / 'presentation.mp4'
    if args.voice:
        # голос уже разложен по сценам (video/voice.py); музыка тише и приглушается под речью (KIT K4.1)
        mvol = MUSIC_VOL if music == bed else 0.42
        filt = (f'[1:a]volume={mvol}[m];[2:a]highpass=f=70,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=44100,asplit=3[v1][v2][v3];'
                '[m][v1]sidechaincompress=threshold=0.02:ratio=6:attack=30:release=500[d];')
        extra = []
        if sfx.exists():
            extra = ['-i', str(sfx)]
            filt += (f'[3:a]volume={SFX_VOL}[f0];[f0][v3]sidechaincompress=threshold=0.03:ratio=2:release=250[f];'
                     '[d][v2][f]amix=inputs=3:duration=first:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=44100,alimiter=limit=0.8:level=0[a]')
        else:
            filt += '[v3]anullsink;[d][v2]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.89:level=0[a]'
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', str(silent), '-i', str(music), '-i', args.voice,
                        *extra, '-filter_complex', filt, '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k',
                        '-movflags', '+faststart', '-shortest', str(final)], check=True)
    else:
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', str(silent), '-i', str(music), '-c:v', 'copy',
                        '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-shortest', str(final)], check=True)
    silent.unlink()
    if music != bed:
        music.unlink()
    print('Готово:', final)


if __name__ == '__main__':
    main()
