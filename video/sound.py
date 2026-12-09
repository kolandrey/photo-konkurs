"""Музыка и звуки анимации для видеопрезентации.

    python video/sound.py   # пишет video/music_bed.wav и video/sfx.wav (их подхватывает make_video.py)

Музыка и часть эффектов берутся из библиотеки «Библейских историй»
(../BibleSeries/series/audio_lib, оплаченные треки ElevenLabs). Клики, щелчки клавиш
и «попы» синтезируются здесь же — кредиты не тратятся.
"""
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import make_video as mv  # noqa: E402  — берём тайминги сцен S и DUR

LIB = HERE.parent.parent / 'BibleSeries' / 'series' / 'audio_lib'
SR = 44100
DUR = mv.DUR
S = mv.S
MUSIC = ('m4_creed', 2.0)  # трек и с какой секунды берём


def load(path):
    x, sr = sf.read(str(path), always_2d=True)
    if sr != SR:
        idx = np.arange(0, len(x), sr / SR)
        x = np.stack([np.interp(idx, np.arange(len(x)), x[:, c]) for c in range(x.shape[1])], 1)
    if x.shape[1] == 1:
        x = np.repeat(x, 2, 1)
    return x[:, :2]


def env(n, attack, decay):
    t = np.arange(n) / SR
    return np.minimum(t / max(attack, 1e-4), 1) * np.exp(-t / decay)


def click():  # касание экрана: короткий «тык»
    n = int(0.06 * SR)
    t = np.arange(n) / SR
    noise = np.random.default_rng(1).standard_normal(n)
    noise = np.convolve(noise, np.ones(6) / 6, 'same')
    body = np.sin(2 * np.pi * 1800 * t) * 0.6 + np.sin(2 * np.pi * 900 * t) * 0.4
    return (noise * env(n, 0.0005, 0.004) * 0.7 + body * env(n, 0.001, 0.012)) * 0.8


def key(seed):  # щелчок экранной клавиатуры
    n = int(0.03 * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(seed)
    noise = rng.standard_normal(n)
    f = 2600 + rng.uniform(-300, 300)
    return (noise * 0.4 + np.sin(2 * np.pi * f * t)) * env(n, 0.0003, 0.005) * 0.35


def pop(f0=420, f1=980):  # появление карточки / фото
    n = int(0.12 * SR)
    t = np.arange(n) / SR
    f = f0 + (f1 - f0) * np.minimum(t / 0.06, 1)
    ph = 2 * np.pi * np.cumsum(f) / SR
    return np.sin(ph) * env(n, 0.002, 0.035) * 0.55


def ding():  # «работа принята»
    n = int(1.2 * SR)
    t = np.arange(n) / SR
    out = np.zeros(n)
    for k, (f, d) in enumerate([(1318.5, 0.0), (1975.5, 0.11)]):
        s = int(d * SR)
        tt = t[:n - s]
        out[s:] += (np.sin(2 * np.pi * f * tt) + 0.3 * np.sin(2 * np.pi * 2 * f * tt)) * env(n - s, 0.002, 0.35)
    return out * 0.35


def main():
    n = int(DUR * SR)
    # ---- музыка
    name, off = MUSIC
    m = load(LIB / 'music' / f'{name}.wav')[int(off * SR):][:n]
    if len(m) < n:
        m = np.vstack([m, np.zeros((n - len(m), 2))])
    fade_in, fade_out = int(0.8 * SR), int(3.0 * SR)
    m[:fade_in] *= np.linspace(0, 1, fade_in)[:, None]
    m[-fade_out:] *= np.linspace(1, 0, fade_out)[:, None]
    sf.write(str(HERE / 'music_bed.wav'), m, SR)

    # ---- эффекты
    fx = np.zeros((n, 2))

    def add(sig, at, gain=1.0, pan=0.0):
        if sig.ndim == 1:
            sig = np.stack([sig * (1 - max(pan, 0)), sig * (1 + min(pan, 0))], 1)
        s = int(at * SR)
        e = min(n, s + len(sig))
        if s < n:
            fx[s:e] += sig[:e - s] * gain

    whoosh = load(LIB / 'sfx' / 'whoosh.wav')
    shimmer = load(LIB / 'sfx' / 'shimmer.wav')

    add(shimmer, 0.2, 0.35)                                # заставка
    for name in ('partners', 'noms', 'how', 'rounds', 'cta'):
        add(whoosh, S[name][0] - 0.35, 0.28)               # переходы между сценами
    t0 = S['partners'][0]
    for i in range(3):                                     # логотипы
        add(pop(380, 820), t0 + 1.0 + i * 1.2, 0.8, -0.3 + 0.3 * i)
    add(shimmer, t0 + 1.2, 0.18)
    t0 = S['noms'][0]
    for i in range(2):                                     # номинации
        add(pop(), t0 + 0.6 + i * 0.5, 0.8, -0.3 + 0.6 * i)
    for i in range(5):                                     # возрастные группы
        add(pop(600, 1300), t0 + 2.6 + i * 0.45, 0.45)

    # как подать работу: тайминги как в scene_how
    t0, t1 = S['how']
    span = (t1 - t0 - 0.4) / 5
    for j in range(16):                                    # набирается адрес
        add(key(j), t0 + 0.25 + j * 0.13, 0.9)
    add(click(), t0 + span * (1 + 0.6), 1.0)               # «Подать работу»
    for i, v in enumerate(['Мария Иванова', '10 лет', 'Школьники 7–12 лет', 'Храмы']):
        st = t0 + span * (2 + i / 5)                       # поле i печатается за span/5
        cnt = min(len(v), 12)
        for j in range(cnt):
            add(key(100 + i * 20 + j), st + j * (span / 5) / cnt, 0.8)
    for i in range(2):                                     # фото прикрепляются
        add(pop(350, 700), t0 + span * (3 + 0.15 + i * 0.3), 0.9, -0.3 + 0.6 * i)
    add(click(), t0 + span * (4 + 0.2), 1.0)               # «Отправить работу»
    add(ding(), t0 + span * (4 + 0.37), 1.0)               # номер работы

    t0 = S['rounds'][0]
    for i in range(3):                                     # три тура
        add(pop(), t0 + 0.8 + i * 0.7, 0.7)
        add(key(300 + i), t0 + 1.2 + i * 0.7, 1.2)
    add(shimmer, t0 + 3.0, 0.2)

    add(shimmer, S['cta'][0] + 0.3, 0.35)                  # финал
    sf.write(str(HERE / 'sfx.wav'), np.clip(fx, -1, 1), SR)
    print('Готово: music_bed.wav, sfx.wav')


if __name__ == '__main__':
    main()
