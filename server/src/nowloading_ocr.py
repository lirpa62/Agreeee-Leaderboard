#!/usr/bin/env python3
"""Bounded offline OCR worker. Reads local files only; never opens submitted URLs."""
import csv
import io
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from PIL import Image, ImageOps
from nowloading_badges import match_badges

os.environ['OMP_THREAD_LIMIT'] = '1'

def run(args, timeout=20):
    return subprocess.run(args, check=True, capture_output=True, text=True, timeout=timeout).stdout

def lines(image, box=(0,0,1,1), language='kor+eng', title=False):
    groups = {}
    with Image.open(image) as source:
        width, height = source.size
        left,top,right,bottom = [int(n * size) for n,size in zip(box,(width,height,width,height))]
        crop = source.crop((left,top,right,bottom))
        if title:
            crop=ImageOps.grayscale(crop).point(lambda value: 0 if value>175 else 255)
            crop=ImageOps.expand(crop,border=8,fill=255)
        with tempfile.TemporaryDirectory(prefix='nowloading-text-') as temporary:
            file = Path(temporary)/'text.png'
            crop.save(file)
            data = run(['tesseract', str(file), 'stdout', '-l', language, '--psm', '7' if title else '11', 'tsv'])
    for row in csv.DictReader(io.StringIO(data), delimiter='\t', quoting=csv.QUOTE_NONE):
        if row.get('level') != '5' or not row.get('text', '').strip():
            continue
        key = tuple(row[k] for k in ('page_num', 'block_num', 'par_num', 'line_num'))
        groups.setdefault(key, []).append(row)
    result = []
    for words in groups.values():
        result.append({
            'text': ' '.join(w['text'] for w in words),
            'confidence': sum(float(w['conf']) for w in words) / len(words),
            'x': (left + min(int(w['left']) for w in words)) / width,
            'y': (top + min(int(w['top']) for w in words)) / height,
        })
    return result

def normalized(value):
    return re.sub(r'[^a-z0-9가-힣]', '', value.lower())

def recognize(image, frame):
    with Image.open(image) as source:
        preview=source.convert('RGB').resize((160,source.height))
        band=[]
        for y in range(int(source.height*.2)):
            blue=sum(1 for x in range(160) if (lambda p:p[2]>p[0]+40 and p[2]>p[1]+30 and p[2]>80)(preview.getpixel((x,y))))
            if blue>80: band.append(y)
            elif len(band)>6: break
            elif band: band=[]
        if len(band)<7: return [],[],[]
        box=(0,max(0,band[0]-2)/source.height,1,min(source.height,band[-1]+3)/source.height)
    header = lines(image,box,'eng',title=True)
    anchor = any('finaltalesquest' in normalized(r['text']) for r in header)
    times, badges, loading_badges = [], [], []
    if not anchor:
        return times, badges, loading_badges
    visual=match_badges(image)
    if visual['loading']:
        loading_badges.append({'frame':frame,'text':'Loading 배지','source':'image','confidence':visual['loadingConfidence']})
    if visual['mainClear']:
        badges.append({'frame':frame,'text':'본편 클리어 배지','source':'image','confidence':visual['mainConfidence']})
    def fraction(box, bright):
        with Image.open(image) as source:
            w,h=source.size
            pixels=source.crop(tuple(int(n*s) for n,s in zip(box,(w,h,w,h)))).convert('RGB').resize((48,48)).getdata()
            return sum(all(c>215 for c in p) if bright else all(c<45 for c in p) for p in pixels)/(48*48)
    time_box=(.35,.48,.95,.98)
    badge_box=(.5,.1,.99,.46)
    time_rows=lines(image,time_box) if fraction(time_box,False)>.35 else []
    time_pattern=r'\s*\d{1,3}\s*[:：]\s*\d{2}\s*[:：]\s*\d{2}\s*'
    time_labels=[r for r in time_rows if '쓴시간' in normalized(r['text'])]
    paired_time=any(re.fullmatch(time_pattern,r['text']) and r['confidence']>=75
        and any(abs(r['x']-label['x'])<.15 and 0<=r['y']-label['y']<=.18 for label in time_labels) for r in time_rows)
    # Ending credits can scroll the result upward, outside the fast lower crop.
    if not paired_time and any('loading' in normalized(r['text']) or '쓴시간' in normalized(r['text']) or re.fullmatch(time_pattern,r['text']) for r in time_rows):
        time_rows.extend(lines(image,(.35,.18,.95,.98)))
    rows=list(time_rows)
    if not visual['mainClear'] and fraction(badge_box,True)>.015: rows.extend(lines(image,badge_box))
    has_label=any('쓴시간' in normalized(r['text']) for r in rows)
    has_time=any(re.fullmatch(r'\s*\d{1,3}\s*[:：]\s*\d{2}\s*[:：]\s*\d{2}\s*',r['text']) and r['confidence']>=75 for r in rows)
    has_badge_title=any('finaltalesques' in normalized(r['text']) for r in rows)
    has_clear=any('클리어' in normalized(r['text']) for r in rows)
    # Retry only promising frames with the full layout when sparse crops lose words.
    if (has_label and not has_time) or (has_badge_title and not has_clear):
        rows.extend(lines(image))
    # Sparse OCR may split the English title and Korean word into adjacent blocks.
    for prefix in list(rows):
        if 'finaltalesques' not in normalized(prefix['text']): continue
        for suffix in list(rows):
            if normalized(suffix['text'])=='클리어' and abs(suffix['y']-prefix['y'])<.025 and prefix['x']<=suffix['x']<=prefix['x']+.45:
                rows.append({**prefix,'text':'FINAL TALES QUEST 클리어','confidence':min(prefix['confidence'],suffix['confidence'])})
    labels = [r for r in rows if '쓴시간' in normalized(r['text']) or ('loading' in normalized(r['text']) and '시간' in r['text'])]
    for row in rows:
        value = normalized(row['text'])
        if 'finaltalesquest클리어' in value and row['confidence'] >= 70 and row['x'] > .4 and row['y'] < .45:
            badges.append({'frame': frame, 'text': row['text'], 'confidence': round(row['confidence'], 1)})
        match = re.fullmatch(r'\s*(\d{1,3})\s*[:：]\s*(\d{2})\s*[:：]\s*(\d{2})\s*', row['text'])
        if not match or row['confidence'] < 75:
            continue
        h, m, s = map(int, match.groups())
        if m >= 60 or s >= 60 or not (h * 3600 + m * 60 + s):
            continue
        if any(abs(row['x'] - label['x']) < .15 and 0 <= row['y'] - label['y'] <= .18 for label in labels):
            times.append({'frame': frame, 'seconds': h * 3600 + m * 60 + s, 'text': f'{h}:{m:02}:{s:02}', 'confidence': round(row['confidence'],1)})
    return times, badges, loading_badges

def analyze_images(images):
    result = {'times': [], 'clearBadgeFrames': [], 'loadingBadgeFrames': [], 'frameCount': len(images)}
    for frame, image in images:
        times, badges, loading_badges = recognize(image, frame)
        result['times'].extend(times)
        result['clearBadgeFrames'].extend(badges)
        result['loadingBadgeFrames'].extend(loading_badges)
    return result

def analyze_video(video):
    meta = json.loads(run(['ffprobe','-v','error','-protocol_whitelist','file,pipe','-f','mov','-show_entries','format=duration','-of','json',str(video)]))
    duration = float(meta['format']['duration'])
    if not 0 < duration <= 180:
        raise ValueError('Clip exceeds the automatic inspection duration limit')
    with tempfile.TemporaryDirectory(prefix='nowloading-frames-',dir=video.parent) as temporary:
        root = Path(temporary)
        common = ['ffmpeg','-nostdin','-hide_banner','-loglevel','error','-threads','1','-protocol_whitelist','file,pipe','-f','mov']
        run(common + ['-i',str(video),'-an','-vf','fps=1/2,scale=1600:-2','-frames:v','90',str(root/'main-%04d.png')], timeout=60)
        # Inspect the final seconds densely: badge tooltips can appear just before a clip ends.
        run(common + ['-sseof','-2','-i',str(video),'-an','-vf','fps=10,scale=1600:-2','-frames:v','20',str(root/'end-%04d.png')], timeout=30)
        images = [(file.name, file) for file in sorted(root.glob('*.png'))]
        result = analyze_images(images)
        result['duration'] = duration
        return result

if __name__ == '__main__':
    try:
        if sys.argv[1] == '--images':
            value = analyze_images([(str(i), Path(file)) for i,file in enumerate(sys.argv[2:])])
        else:
            value = analyze_video(Path(sys.argv[1]))
        print(json.dumps(value, ensure_ascii=False))
    except Exception as error:
        print(json.dumps({'error': type(error).__name__, 'times': [], 'clearBadgeFrames': [], 'loadingBadgeFrames': []}))
        sys.exit(1)
