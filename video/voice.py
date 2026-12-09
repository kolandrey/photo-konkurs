"""Озвучка видеопрезентации голосом ElevenLabs и сборка дорожки голоса по сценам.

    python video/voice.py          # создаёт video/voice/*.mp3 (если их ещё нет) и video/voice.wav

Ключ: переменная ELEVENLABS_API_KEY или файл ../BibleSeries/.env. Уже готовые куски
повторно не генерируются (экономим кредиты).
"""
import json
import os
import subprocess
import sys
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / 'voice'
VOICE_ID = 'nPczCjzI2devNBz1zQrb'  # Brian — рассказчик «Библейских историй» (BibleSeries/series/voices.json)
MODEL = 'eleven_multilingual_v2'
SETTINGS = {'stability': 0.5, 'similarity_boost': 0.75, 'style': 0.2, 'use_speaker_boost': True}  # как у рассказчика сериала

# (начало сцены в секундах, конец, текст) — совпадает со сценарием СЦЕНАРИЙ.md
LINES = [
    (0.5, 6.0, 'Фотоконкурс «Город и село», а также «Храмы». Покажите красоту родного края!'),
    (6.1, 15.0, 'Проект создан при поддержке фермерского хозяйства «Усадьба Плетнёво», Троицкого храма в селе Троица и Троицкого Дома культуры.'),
    (15.2, 25.3, 'Две номинации: «Город и село», а также «Храмы». Участвовать могут все — от дошкольников до взрослых, а ещё целыми семьями.'),
    (25.5, 43.8, 'Участвовать просто. Откройте сайт конкурса и нажмите «Подать работу». Укажите имя, возраст, группу и номинацию. '
                 'Прикрепите одну или две фотографии и нажмите «Отправить». На экране появится номер вашей работы — сохраните его.'),
    (44.1, 54.9, 'Жюри оценивает работы в три тура. Лучшие проходят дальше, а в финале определяются победители. '
                 'Следить за голосованием можно онлайн, на странице «Ход голосования».'),
    (55.2, 60.0, 'Ждём ваши фотографии! Подайте работу на сайте конкурса.'),
]


def api_key():
    k = os.environ.get('ELEVENLABS_API_KEY')
    env = HERE.parent.parent / 'BibleSeries' / '.env'
    if not k and env.exists():
        for ln in env.read_text(encoding='utf-8').splitlines():
            if ln.strip().startswith('ELEVENLABS_API_KEY='):
                k = ln.split('=', 1)[1].strip().strip('"')
    if not k:
        sys.exit('Нет ELEVENLABS_API_KEY')
    return k


def tts(text, path, prev=None, nxt=None):
    body = {'text': text, 'model_id': MODEL, 'language_code': 'ru', 'voice_settings': SETTINGS}
    if prev:
        body['previous_text'] = prev
    if nxt:
        body['next_text'] = nxt
    req = urllib.request.Request(
        f'https://api.elevenlabs.io/v1/text-to-speech/{VOICE_ID}?output_format=mp3_44100_128',
        data=json.dumps(body).encode(), headers={'xi-api-key': api_key(), 'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=120) as r:
        path.write_bytes(r.read())


def duration(path):
    return float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration',
                                          '-of', 'default=nw=1:nk=1', str(path)]).decode().strip())


def main():
    OUT.mkdir(exist_ok=True)
    parts = []
    for i, (st, end, text) in enumerate(LINES):
        p = OUT / f'{i + 1:02d}.mp3'
        if not p.exists():
            prev = LINES[i - 1][2] if i else None
            nxt = LINES[i + 1][2] if i + 1 < len(LINES) else None
            print('ElevenLabs:', p.name, len(text), 'симв.')
            tts(text, p, prev, nxt)
        d = duration(p)
        room = end - st
        tempo = 1.0  # голос не ускоряем: если не влезает, удлиняем сцену в make_video.py
        if d > room:
            print(f'  ВНИМАНИЕ: {p.name} длиннее сцены на {d - room:.2f} c — поправьте S в make_video.py')
        print(f'{p.name}: {d:.2f} c, место {room:.2f} c, темп {tempo:.2f}')
        parts.append((st, p, tempo))
    # дорожка голоса: каждый кусок ставим на начало своей сцены
    inputs, filt, labels = [], [], []
    for k, (st, p, tempo) in enumerate(parts):
        inputs += ['-i', str(p)]
        ms = int(st * 1000)
        chain = f'[{k}:a]aresample=44100,'
        if tempo > 1.001:
            chain += f'rubberband=tempo={tempo:.3f},'
        chain += f'adelay={ms}|{ms}[a{k}]'
        filt.append(chain)
        labels.append(f'[a{k}]')
    filt.append(''.join(labels) + f'amix=inputs={len(parts)}:normalize=0,apad=whole_dur=60[v]')
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', *inputs, '-filter_complex', ';'.join(filt),
                    '-map', '[v]', '-ac', '2', '-t', '60', str(HERE / 'voice.wav')], check=True)
    print('Готово:', HERE / 'voice.wav')


if __name__ == '__main__':
    main()
