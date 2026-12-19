#!/usr/bin/env python3
"""Bounded offline OCR worker. Reads local files only; never opens submitted URLs."""
import csv
from nowloading_previews import review_previews
import argparse
from collections import Counter
from contextvars import ContextVar
from difflib import SequenceMatcher
import io
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from PIL import Image, ImageOps
import numpy as np
from nowloading_badges import match_badges
from nowloading_desktop import match_desktop, result_layout, window_border
import nowloading_logos as logos
import nowloading_modes as modes
from nowloading_digits import read_time as rapid_time

os.environ['OMP_THREAD_LIMIT'] = '1'
_OCR_CACHE=ContextVar('nowloading_ocr_cache',default=None)
_DEADLINE=ContextVar('nowloading_ocr_deadline',default=None)

def cached_tesseract(image, file, language, psm, extra=()):
    # Cache exact processed pixels only, within one video. Geometry, timestamps,
    # independent source frames and conflicts are still evaluated separately.
    cache=_OCR_CACHE.get()
    key=(image.mode,image.size,hashlib.sha256(image.tobytes()).digest(),language,psm,tuple(extra)) if cache is not None else None
    if cache is not None and key in cache:return cache[key]
    image.save(file)
    value=run(['tesseract',str(file),'stdout','-l',language,'--psm',str(psm),*extra,'tsv'])
    if cache is not None and len(cache)<256:cache[key]=value
    return value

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
            data=cached_tesseract(crop,file,language,7 if title else 11)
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
            'width': (max(int(w['left'])+int(w['width']) for w in words)-min(int(w['left']) for w in words))/width,
            'height': (max(int(w['top'])+int(w['height']) for w in words)-min(int(w['top']) for w in words))/height,
        })
    return result

def normalized(value):
    return re.sub(r'[^a-z0-9가-힣]', '', value.lower())

def game_title(rows):
    for row in rows:
        text=normalized(row['text'])
        if 'finaltalesquest' in text:
            return True
        # A donation can obscure a few title letters; keep the version label and a near-complete title.
        if row['confidence'] < 65 or 'ver' not in text or row['x'] >= .5:
            continue
        prefix=text.split('ver',1)[0]
        if any(SequenceMatcher(None,'finaltalesquest',prefix[-size:]).ratio() >= .86 for size in range(12,18)):
            return True
    return False

def read_digits(image, file, *, psm=7):
    """Read a numeric crop without receiving the submitted time."""
    data=cached_tesseract(image,file,'eng',psm,('-c','tessedit_char_whitelist=0123456789:'))
    words=[row for row in csv.DictReader(io.StringIO(data),delimiter='\t',quoting=csv.QUOTE_NONE) if row.get('level')=='5' and row.get('text','').strip()]
    text=''.join(row['text'] for row in words)
    confidence=sum(float(row['conf']) for row in words)/max(1,len(words))
    match=re.fullmatch(r'(\d{1,3}):(\d{2}):(\d{2})',text)
    if not match or confidence<70: return None
    hours,minutes,seconds=map(int,match.groups())
    if minutes>=60 or seconds>=60 or not hours*3600+minutes*60+seconds: return None
    return {'seconds':hours*3600+minutes*60+seconds,'text':f'{hours}:{minutes:02}:{seconds:02}','confidence':round(confidence,1)}

def numeric_time(image,label):
    """Read independently of the submitted time; require agreement between threshold passes."""
    with Image.open(image) as source:
        w,h=source.size
        height=max(1,round(label['height']*h))
        x=max(0,round(label['x']*w)-8)
        y=max(0,round(label['y']*h)+height+4)
        right=min(w,round((label['x']+label['width'])*w)+12)
        bottom=min(h,round(label['y']*h)+height*4+8)
        if right<=x or bottom<=y:
            return None
        region=source.crop((x,y,right,bottom)).convert('L')
    # Locate the next white text line before passing a tight crop with a white border to Tesseract.
    pixels=np.asarray(region)
    active=np.count_nonzero(pixels>150,axis=1)>=3
    bands=[];start=None
    for row,on in enumerate(list(active)+[False]):
        if on and start is None: start=row
        if not on and start is not None:
            if max(6,height*.45)<=row-start<=height*2: bands.append((start,row))
            start=None
    observations=[]
    with tempfile.TemporaryDirectory(prefix='nowloading-time-') as temporary:
        for top,bottom in bands[:2]:
            points=np.argwhere(pixels[top:bottom]>150)
            if not len(points): continue
            left,right=int(points[:,1].min()),int(points[:,1].max())+1
            if right-left < (bottom-top)*3: continue
            crop=region.crop((left,top,right,bottom))
            rapid=rapid_time(crop)
            if rapid and rapid.get('ambiguous'):return None
            if rapid:
                observations.append(rapid)
                continue
            scale=max(1,min(3,round(30/crop.height))) if crop.height<24 else 1
            votes=[]
            # Higher thresholds can erase thin white strokes in compressed video.
            # Retry incomplete consensus, without lowering confidence or frame requirements.
            for thresholds in ((150,175,200),(115,125)):
                for threshold in thresholds:
                    processed=crop.point(lambda value:0 if value>threshold else 255)
                    if scale>1: processed=processed.resize((processed.width*scale,processed.height*scale),Image.Resampling.NEAREST)
                    processed=ImageOps.expand(processed,border=12,fill=255)
                    vote=read_digits(processed,Path(temporary)/'digits.png')
                    if vote: votes.append(vote)
                counts=Counter(row['seconds'] for row in votes)
                if not counts: continue
                winner,count=counts.most_common(1)[0]
                best=max((row for row in votes if row['seconds']==winner),key=lambda row:row['confidence'])
                if best['confidence']<75: continue
                if count>=2 and (count>=3 or best['confidence']>=85):
                    observations.append({**best,'source':'preprocessed','passes':count})
                    break
                # Two lower-confidence binary reads can share a compression-induced 3/5 error.
                # Use the remaining thresholds first, then require the original shades
                # to agree before accepting a lower-confidence two-vote result.
                if thresholds==(115,125) and count==2:
                    original=ImageOps.invert(crop)
                    if scale>1: original=original.resize((original.width*scale,original.height*scale),Image.Resampling.NEAREST)
                    original=ImageOps.expand(original,border=12,fill=255)
                    check=read_digits(original,Path(temporary)/'original.png')
                    if check and check['seconds']==winner:
                        observations.append({**best,'source':'preprocessed','passes':count,'originalConfirmed':True})
            # Some pixel-font 1s become 7s under the normal line segmentation
            # (e.g. invalid 77 minutes). Retry raw-line segmentation only when
            # none of the original passes produced any valid time. Never replace
            # a valid but ambiguous reading or use the submitted time as a hint.
            if not votes:
                raw_votes=[]
                for threshold in (150,175,200):
                    processed=crop.point(lambda value:0 if value>threshold else 255)
                    if scale>1:processed=processed.resize((processed.width*scale,processed.height*scale),Image.Resampling.NEAREST)
                    processed=ImageOps.expand(processed,border=12,fill=255)
                    vote=read_digits(processed,Path(temporary)/'raw-line.png',psm=13)
                    if vote:raw_votes.append(vote)
                if raw_votes and len({row['seconds'] for row in raw_votes})==1:
                    best=max(raw_votes,key=lambda row:row['confidence'])
                    if len(raw_votes)>=2 and best['confidence']>=75 and (len(raw_votes)>=3 or best['confidence']>=85):
                        observations.append({**best,'source':'preprocessed','passes':len(raw_votes),'digitSegmentation':'raw-line'})
    if len(set(row['seconds'] for row in observations))!=1: return None
    return max(observations,key=lambda row:row['confidence'])

def confirm_time_label(image, label):
    """Retry a weak result label as one line; retain its original geometry."""
    box=(max(0,label['x']-.008),max(0,label['y']-.004),
        min(1,label['x']+label['width']+.008),min(1,label['y']+label['height']+.004))
    matches=[row for row in lines(image,box,'kor+eng',title=True)
        if '쓴시간' in normalized(row['text']) and row['confidence']>=70]
    if not matches:return None
    return {**label,'confidence':max(row['confidence'] for row in matches),
        'originalConfidence':label['confidence'],'labelSource':'tight-line'}

def game_anchor(image, context=None, *, allow_menu_logo=True, geometry_only=False):
    with Image.open(image) as source:
        preview=source.convert('RGB').resize((160,source.height))
        band=[]
        for y in range(int(source.height*.2)):
            blue=sum(1 for x in range(160) if (lambda p:p[2]>p[0]+40 and p[2]>p[1]+30 and p[2]>80)(preview.getpixel((x,y))))
            if blue>80: band.append(y)
            elif len(band)>6: break
            elif band: band=[]
        if len(band)<7: return False
        if context is not None:
            context['window']=(source.width,source.height,band[0],band[-1])
        # The top edge is blue before title glyphs and most overlays begin.
        pixels=np.asarray(preview,dtype=np.int16)[band[0]:band[0]+min(4,len(band))]
        blue=(pixels[:,:,2]>pixels[:,:,0]+40)&(pixels[:,:,2]>pixels[:,:,1]+30)&(pixels[:,:,2]>80)
        columns=np.flatnonzero(blue.mean(axis=0)>.5)
        spans=[]
        for column in columns:
            if not spans or column-spans[-1][1]>2: spans.append([int(column),int(column)])
            else: spans[-1][1]=int(column)
        full_box=(0,max(0,band[0]-2)/source.height,1,min(source.height,band[-1]+3)/source.height)
        box=full_box
        if spans:
            start,end=max(spans,key=lambda span:span[1]-span[0])
            if end-start>=80:
                box=(max(0,start/160-.003),full_box[1],min(1,(end+1)/160+.003),full_box[3])
                if context is not None:context['rightEdge']=end+1
        # Try the stable game title before changing overlays; retain the full-layout fallback.
        inset_box=(.06,max(0,band[0]-8)/source.height,.94,min(source.height,band[-1]+8)/source.height)
        clean_box=(box[0],box[1],min(box[2],box[0]+(box[2]-box[0])*.58),box[3])
        title_boxes=list(dict.fromkeys((clean_box,full_box,box,inset_box)))
    if geometry_only:return False
    for box in title_boxes:
        rows=lines(image,box,'eng',title=True)
        if context is not None:
            context.setdefault('titles',[]).extend(row['text'] for row in rows)
        if game_title(rows):
            if context is not None:context['verified']=True
            return True
    if not allow_menu_logo:return False
    preview=logos.preview(image)
    if window_border(preview) is not None:
        menu=logos.menu_logo(preview)
        if menu:
            if context is not None:context['menuAnchor']=menu
            return True
    return False

def recognize(image, frame, *, inspect_badges=True, include_ending=False, skip_times=False, title_context=None, neighboring_titles=None, credit_logos=None):
    times, badges, loading_badges = [], [], []
    def fraction(box, bright):
        with Image.open(image) as source:
            w,h=source.size
            pixels=source.crop(tuple(int(n*s) for n,s in zip(box,(w,h,w,h)))).convert('RGB').resize((48,48)).getdata()
            return sum(all(c>215 for c in p) if bright else all(c<45 for c in p) for p in pixels)/(48*48)
    time_box=(.35,.12,.95,.98)
    time_screen=None
    prefetched_visual=None
    if title_context and title_context.get('timeProven') and not include_ending:
        with Image.open(image) as source:
            layout=np.asarray(source.convert('RGB').resize((1280,round(source.height*1280/source.width))))
        time_screen=fraction(time_box,False)>.35 and result_layout(layout)
        prefetched_visual=match_badges(image) if inspect_badges else {'loading':False,'mainClear':False}
        # Existing time proof cannot hide a later conflicting result: every
        # later label/number layout still goes through the complete recognition path.
        # Only context-only black credits with no badge/text candidate skip title OCR.
        if not time_screen and not prefetched_visual.get('loading') and not prefetched_visual.get('mainClear') and not (inspect_badges and fraction((.5,.1,.99,.46),True)>.015):
            return times,badges,loading_badges
    if not inspect_badges and not skip_times:
        time_screen=fraction(time_box,False)>.35
        if not time_screen:
            # A bright menu cannot yield time under the existing result-screen rule.
            # Keep title/window observations for bounded neighboring-title recovery,
            # but do not repeat image matching after this league's badge is proven.
            if not (neighboring_titles or credit_logos):
                game_anchor(image,title_context,allow_menu_logo=False)
            return times,badges,loading_badges
    visual=match_badges(image,include_ending=True) if inspect_badges and include_ending else {'loading':False,'mainClear':False}
    # Badge-only updates never need text from result/title screens. Reject a
    # missing triple before title OCR; a known triple plus blue window already
    # meets the existing portrait anchor rule. Keep the original title fallback.
    if skip_times and not visual.get('trueEnding'):return times,badges,loading_badges
    # Only the video analyzer supplies a bounded, independently verified title pair.
    # Recovery reads time only; it cannot establish badges from an obscured title.
    if credit_logos:
        inspect_badges=False
        visual={'loading':False,'mainClear':False}
    if neighboring_titles or credit_logos or (skip_times and visual.get('windowAnchor')):
        anchor=True
    else:
        anchor=game_anchor(image,title_context) if title_context is not None else game_anchor(image)
    desktop=None
    if not anchor and not (include_ending and visual.get('windowAnchor') and visual.get('trueEnding')):
        if skip_times:return times,badges,loading_badges
        desktop=match_desktop(image)
        if not desktop:
            desktop=match_desktop(image,palette=True)
            if desktop:
                for box,allowed in zip(desktop.pop('labelBoxes'),({'dajji','daiji'},{'help'})):
                    if not any(normalized(row['text']) in allowed and row['confidence']>=70 for row in lines(image,box,'eng',title=True)):
                        desktop=None;break
        if not desktop:return times,badges,loading_badges
        # Icons support time on the black result screen only. Badge proof still
        # uses the existing title/three-badge rules independently.
        inspect_badges=False
        visual={'loading':False,'mainClear':False}
    if inspect_badges and not include_ending:visual=prefetched_visual if prefetched_visual is not None else match_badges(image)
    if visual['loading']:
        loading_badges.append({'frame':frame,'text':'Loading 배지','source':'image','confidence':visual['loadingConfidence'], 'previewBox':visual.get('previewBox'), **({'partialMatch':visual['loadingPartial']} if visual.get('loadingPartial') else {})})
    if visual['mainClear']:
        badges.append({'frame':frame,'text':'본편 클리어 배지','source':'image','confidence':visual['mainConfidence'], 'previewBox':visual.get('previewBox'), **({'partialMatch':visual['mainPartial']} if visual.get('mainPartial') else {})})
    if visual.get('trueEnding'):badges.append({'frame':frame,'text':'진엔딩 배지 3개','source':'image','confidence':visual['endingConfidence'],'allThree':True,'kind':'true-ending','previewBox':visual.get('previewBox')})
    if skip_times:return times,badges,loading_badges
    badge_box=(.5,.1,.99,.46)
    time_screen=fraction(time_box,False)>.35 if time_screen is None else time_screen
    if time_screen:
        # Black gameplay/credit pages are common. Only a label/number layout can
        # yield a result time; the same geometry gate already protects icon/logo fallbacks.
        with Image.open(image) as source:
            layout=np.asarray(source.convert('RGB').resize((1280,round(source.height*1280/source.width))))
        time_screen=result_layout(layout)
    time_rows=lines(image,time_box) if time_screen else []
    rows=list(time_rows)
    if not (desktop or credit_logos) and not visual['mainClear'] and (inspect_badges or time_screen) and fraction(badge_box,True)>.015: rows.extend(lines(image,badge_box))
    has_label=any('쓴시간' in normalized(r['text']) for r in rows)
    has_time=any(re.fullmatch(r'\s*\d{1,3}\s*[:：]\s*\d{2}\s*[:：]\s*\d{2}\s*',r['text']) and r['confidence']>=75 for r in rows)
    has_badge_title=any('finaltalesques' in normalized(r['text']) for r in rows)
    has_clear=any('클리어' in normalized(r['text']) for r in rows)
    # Retry only promising frames with the full layout when sparse crops lose words.
    if not (desktop or credit_logos) and ((has_label and not has_time) or (time_screen and has_time and not has_label) or (inspect_badges and has_badge_title and not has_clear)):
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
        if inspect_badges and 'finaltalesquest클리어' in value and row['confidence'] >= 70 and row['x'] > .4 and row['y'] < .45:
            badges.append({'frame': frame, 'text': row['text'], 'confidence': round(row['confidence'], 1)})
    seen_labels=set();label_checks=0
    for label in labels:
        key=(round(label['x'],3),round(label['y'],3),normalized(label['text']))
        if key in seen_labels: continue
        seen_labels.add(key)
        if not time_screen or not .35<=label['x']<=.78: continue
        if desktop or credit_logos:
            if not time_screen or '쓴시간' not in normalized(label['text']):continue
            if label['confidence']<70:
                if label_checks>=2:continue
                label_checks+=1;label=confirm_time_label(image,label)
                if label is None:continue
        preview_box=(max(0,label['x']-.02),max(0,label['y']-.02),min(1,label['x']+label['width']+.04),min(1,label['y']+label['height']*4+.03))
        if title_context is not None:title_context['timePreview']=preview_box
        candidate=numeric_time(image,label)
        if candidate:
            if label.get('labelSource'):candidate={**candidate,'labelSource':label['labelSource'],'labelConfidence':round(label['confidence'],1),'labelOriginalConfidence':round(label['originalConfidence'],1)}
            if neighboring_titles:candidate={**candidate,'anchorSource':'neighboring-game-titles','anchorFrames':neighboring_titles}
            if desktop:candidate={**candidate,'anchorSource':'desktop-icons','anchorConfidence':desktop['confidence']}
            if credit_logos:candidate={**candidate,'anchorSource':'credits-logo','logoKind':credit_logos[0]['kind'],'anchorFrames':[row['frame'] for row in credit_logos]}
            times.append({'frame':frame,**candidate,'previewBox':preview_box})
    # Several OCR crops can see the same line. One frame is still only one observation.
    values={row['seconds'] for row in times}
    times=[max(times,key=lambda row:row['confidence'])] if len(values)==1 else []
    return times, badges, loading_badges

def analyze_images(images, kind='record', true_ending=False, title_contexts=None):
    true_ending=true_ending or kind=='ending'
    result = {'times': [], 'clearBadgeFrames': [], 'loadingBadgeFrames': [], 'frameCount': len(images)}
    if true_ending:result['trueEndingBadgeFrames']=[]
    for frame, image in images:
        if _DEADLINE.get() is not None and time.monotonic()>=_DEADLINE.get():
            result['incompleteScan']=True
            break
        required=result['trueEndingBadgeFrames' if true_ending else 'loadingBadgeFrames' if kind=='shortcut' else 'clearBadgeFrames']
        # Keep reading time in every sampled frame, even after the league's badge is proven.
        inspect_badges=len({row['frame'] for row in required}) < 2
        context={'timeProven':len({row['frame'] for row in result['times']})>=2}
        options={'title_context':context} if title_contexts is not None else {}
        times, badges, loading_badges = recognize(image, frame, inspect_badges=inspect_badges,include_ending=True,skip_times=kind=='ending',**options) if true_ending else recognize(image, frame, inspect_badges=inspect_badges,**options)
        if title_contexts is not None:title_contexts[frame]=context
        result['times'].extend(times)
        result['clearBadgeFrames'].extend(row for row in badges if row.get('kind')!='true-ending')
        if true_ending:result['trueEndingBadgeFrames'].extend(row for row in badges if row.get('kind')=='true-ending')
        result['loadingBadgeFrames'].extend(loading_badges)
        if kind=='ending' and len({row['frame'] for row in result['trueEndingBadgeFrames']})>=2:break
    return result

def title_identity(context, full=False):
    """A partial suffix alone never identifies the game; full neighbors are mandatory."""
    identities=set()
    for text in context.get('titles',[]):
        value=normalized(text)
        match=re.search(r'(?:finaltalesquest|(?:talesquest|alesquest|lesquest|esquest))ver(\d{3,6})(?!\d)',value)
        if match and (not full or context.get('verified')):identities.add(match[1])
    return next(iter(identities)) if len(identities)==1 else None

def neighboring_title_pair(frame, contexts):
    """Require the same game/version and window before AND after a short occlusion."""
    match=re.fullmatch(r'main-(\d{4})\.png',frame)
    context=contexts.get(frame,{})
    identity=title_identity(context)
    window=context.get('window')
    edge=context.get('rightEdge')
    if not match or not identity or not window or edge is None or context.get('verified'):return None
    index=int(match[1]);before=[];after=[]
    for name,other in contexts.items():
        number=re.fullmatch(r'main-(\d{4})\.png',name)
        if not number or title_identity(other,full=True)!=identity:continue
        layout=other.get('window')
        if not layout or layout[:2]!=window[:2] or any(abs(a-b)>4 for a,b in zip(layout[2:],window[2:])):continue
        if other.get('rightEdge') is None or abs(other['rightEdge']-edge)>1:continue
        offset=int(number[1])-index
        # Coarse samples are two seconds apart. No cross-clip or distant title reuse.
        if -6<=offset<0:before.append((offset,name))
        if 0<offset<=6:after.append((offset,name))
    return [max(before)[1],min(after)[1]] if before and after else None

def recover_obscured_times(images, contexts, result):
    if len({row['seconds'] for row in result['times']})>1 or len({row['frame'] for row in result['times']})>=2:return
    inspected=0
    for frame,image in images:
        if budget_exhausted(result):return
        pair=neighboring_title_pair(frame,contexts)
        if not pair:continue
        times,_,_=recognize(image,frame,inspect_badges=False,neighboring_titles=pair)
        inspected+=1
        result['times'].extend(times)
        # Keep later disagreements visible within the bounded recovery pass.
        if inspected>=6:break
    if inspected:
        result['frameCount']+=inspected
        result['timeAnchorRecovery']={'inspectedFrames':inspected,'source':'neighboring-game-titles'}

def coarse_index(frame):
    match=re.fullmatch(r'main-(\d{4})\.png',frame)
    return int(match[1]) if match else None

def same_window(first, second):
    a,b=first.get('window'),second.get('window')
    return bool(a and b and a[:2]==b[:2] and all(abs(x-y)<=4 for x,y in zip(a[2:],b[2:]))
        and first.get('rightEdge') is not None and second.get('rightEdge') is not None
        and abs(first['rightEdge']-second['rightEdge'])<=1)

def connected_credit_window(index, target, contexts):
    # Every coarse frame along the path must retain the same game window.
    if abs(index-target)>15:return False
    reference=contexts.get(f'main-{target:04}.png',{})
    return all(same_window(reference,contexts.get(f'main-{i:04}.png',{})) for i in range(min(index,target),max(index,target)+1))

def detect_credit_logo(image, budget, kind=None):
    preview=logos.preview(image)
    if kind!='wordmark' and budget['color']<(28 if kind=='color' else 24):
        budget['color']+=1
        hit=logos.color_logo(preview)
        if hit:return {key:value for key,value in hit.items() if key!='error'}
    if kind!='color':
        for box in logos.wordmark_boxes(preview):
            if budget['ocr']>=(16 if kind=='wordmark' else 12):return None
            budget['ocr']+=1
            rows=lines(image,box,'eng',title=True)
            if any(normalized(row['text'])=='finaltalesquest' and row['confidence']>=85 for row in rows):
                return {'kind':'wordmark','confidence':round(max(row['confidence'] for row in rows if normalized(row['text'])=='finaltalesquest'),1)}
    return None

def recover_credit_times(images, contexts, result, refiner=None):
    # A fallback only: successful records and conflicts incur no logo work.
    if len({row['seconds'] for row in result['times']})>1 or len({row['frame'] for row in result['times']})>=2:return
    candidates=[]
    for frame,image in images:
        if budget_exhausted(result):return
        index=coarse_index(frame)
        if index is None or not contexts.get(frame,{}).get('window'):continue
        pixels=np.asarray(logos.preview(image))
        area=pixels[int(len(pixels)*.12):int(len(pixels)*.98),int(pixels.shape[1]*.35):int(pixels.shape[1]*.95)]
        # result_layout uses a minimum six-pixel text height at width 1280.
        with Image.open(image) as source:
            result_pixels=np.asarray(source.convert('RGB').resize((1280,round(source.height*1280/source.width))))
        if np.all(area<45,axis=2).mean()>.35 and result_layout(result_pixels):candidates.append((frame,image,index))
    # Do not inspect a partial set that could hide a later contradictory time.
    if not candidates or len(candidates)>12:return
    budget={'ocr':0,'color':0};found=[];seen=set()
    for frame,image in images:
        if budget_exhausted(result):return
        index=coarse_index(frame)
        if index is None or not any(connected_credit_window(index,target,contexts) for _,_,target in candidates):continue
        hit=detect_credit_logo(image,budget)
        if not hit:continue
        signature=frame_signature(image)
        if signature is None or signature in seen:continue
        seen.add(signature);found.append({**hit,'frame':frame,'index':index,'signature':signature})
    # A brief credit card can fall between two coarse samples. Confirm it with
    # original decoded neighbors, never duplicated fps output or the submitted time.
    if refiner:
        for hit in list(found):
            if budget_exhausted(result):return
            if any(other['kind']==hit['kind'] and other is not hit for other in found):continue
            for frame,image in refiner(hit):
                signature=frame_signature(image)
                if signature is None or signature in seen:continue
                detected=detect_credit_logo(image,budget,hit['kind'])
                if not detected:continue
                context={};game_anchor(image,context)
                if not same_window(context,contexts[hit['frame']]):continue
                seen.add(signature);found.append({**detected,'frame':frame,'index':hit['index'],'signature':signature})
                break
    inspected=0;existing={(row['frame'],row['seconds']) for row in result['times']}
    for frame,image,target in candidates:
        pair=None
        for kind in ('wordmark','color'):
            matches=[hit for hit in found if hit['kind']==kind and connected_credit_window(hit['index'],target,contexts)]
            if len(matches)>=2:pair=matches[:2];break
        if not pair:continue
        times,_,_=recognize(image,frame,inspect_badges=False,credit_logos=pair)
        inspected+=1
        for row in times:
            if (row['frame'],row['seconds']) not in existing:
                result['times'].append(row);existing.add((row['frame'],row['seconds']))
    if found:
        result['creditLogoFrames']=[{key:value for key,value in hit.items() if key not in ('signature','index')} for hit in found]
        result['creditLogoRecovery']={'inspectedFrames':inspected,'wordmarkReads':budget['ocr'],'colorSearches':budget['color']}
        result['frameCount']+=inspected

def time_refinement_window(result, duration):
    """Only inspect a narrow neighborhood after one independently recognized result."""
    observations = result['times']
    if len({row['frame'] for row in observations}) != 1 or len({row['seconds'] for row in observations}) != 1:
        return None
    match = re.fullmatch(r'main-(\d+)\.png', observations[0]['frame'])
    if not match or not 1 <= int(match[1]) <= 90:
        return None
    # The 1/2-fps pass represents two-second buckets, centered approximately here.
    center = (int(match[1]) - .5) * 2
    start = max(0, center - .75)
    length = min(1.5, duration - start)
    return (start, length) if length > 0 else None

def frame_signature(file):
    """Identical decoded pixels cannot provide a second independent observation."""
    try:
        with Image.open(file) as image:
            pixels=image.convert('RGB')
            return hashlib.sha256(str(pixels.size).encode()+pixels.tobytes()).digest()
    except (OSError, ValueError):
        return None

def refine_time(video, root, common, result, duration):
    window = time_refinement_window(result, duration)
    if not window:
        return
    start, length = window
    try:
        # Select original decoded frames. Unlike fps, select never duplicates a low-fps source.
        run(common + ['-ss', str(start), '-i', str(video), '-t', str(length), '-an',
            '-vf', "select='isnan(prev_selected_t)+gte(t-prev_selected_t,0.125)',scale=1600:-2",
            '-fps_mode', 'vfr', '-frames:v', '12', str(root/'refine-%04d.png')], timeout=30)
        observations = []
        inspected = 0
        coarse_signature=frame_signature(root/result['times'][0]['frame'])
        seen={coarse_signature} if coarse_signature else set()
        confirmed=False
        for file in sorted(root.glob('refine-*.png'))[:12]:
            if budget_exhausted(result):return
            times, _, _ = recognize(file, file.name,inspect_badges=False)
            inspected += 1
            signature=frame_signature(file) if times else None
            conflict=any(row['seconds'] != result['times'][0]['seconds'] for row in times)
            if coarse_signature and signature:
                if signature not in seen:
                    observations.extend(times)
                    seen.add(signature)
                    confirmed=True
                elif conflict:
                    # Even an inconsistent read of identical pixels must keep review.
                    observations.extend(times)
                if confirmed or conflict: break
            else:
                observations.extend(times)
                if len({row['frame'] for row in observations}) >= 2: break
        result['frameCount'] += inspected
        result['timeRefinement'] = {'start': start, 'duration': length, 'inspectedFrames': inspected}
        # A different filename alone is insufficient: compare decoded pixels with the
        # coarse frame. If unavailable, retain the two-original-refinement-frame rule.
        if confirmed or (not coarse_signature and len({row['frame'] for row in observations}) >= 2):
            result['times'].extend(observations)
        elif any(row['seconds'] != result['times'][0]['seconds'] for row in observations):
            # A disagreement must remain visible and keep the record in manual review.
            result['times'].extend(observations)
    except (OSError, subprocess.SubprocessError, ValueError):
        # Optional refinement must not erase the original OCR report on a decoder timeout.
        result['timeRefinement'] = {'error': 'unavailable'}

def refine_credit_logo(video, root, common, hit):
    start=max(0,(hit['index']-1)*2-.4)
    pattern=f"credit-{hit['index']:04}-"
    try:
        run(common+['-ss',str(start),'-i',str(video),'-t','0.8','-an','-vf',
            "select='isnan(prev_selected_t)+gte(t-prev_selected_t,0.2)',scale=1600:-2",
            '-fps_mode','vfr','-frames:v','4',str(root/(pattern+'%04d.png'))],timeout=20)
        return [(file.name,file) for file in sorted(root.glob(pattern+'*.png'))]
    except (OSError,subprocess.SubprocessError,ValueError):return []

def recover_video_times(video, root, common, images, contexts, result, duration):
    """Try a small independent time neighborhood before optional credit-logo recovery."""
    if budget_exhausted(result):return
    recover_obscured_times(images, contexts, result)
    if budget_exhausted(result):return
    refine_time(video, root, common, result, duration)
    if budget_exhausted(result):return
    recover_credit_times(images, contexts, result, refiner=lambda hit:refine_credit_logo(video,root,common,hit))
    # Credit logos may establish the first time observation. Refine that new
    # candidate, but never repeat a completed/failed refinement of the same one.
    if 'timeRefinement' not in result and not budget_exhausted(result):
        refine_time(video, root, common, result, duration)

def budget_exhausted(result):
    if _DEADLINE.get() is not None and time.monotonic()>=_DEADLINE.get():
        result['incompleteScan']=True
        return True
    return False

def frame_hints(image):
    """Cheap gates mirror the numeric-layout and badge-color/text gates below."""
    with Image.open(image) as source:
        source=source.convert('RGB');width,height=source.size
        def fraction(box,bright):
            patch=source.crop(tuple(int(n*s) for n,s in zip(box,(width,height,width,height)))).resize((48,48))
            pixels=np.asarray(patch)
            return float(np.all(pixels>215 if bright else pixels<45,axis=2).mean())
        resized=source.resize((1280,round(height*1280/width)))
        pixels=np.asarray(resized,dtype=np.int16);h,w=pixels.shape[:2]
        time_candidate=fraction((.35,.12,.95,.98),False)>.35 and result_layout(pixels)
        badge_pixels=np.asarray(source.resize(resized.size,Image.Resampling.BILINEAR),dtype=np.int16)
        strip=badge_pixels[int(h*.075):int(h*.29),int(w*.62):int(w*.97)]
        red,green,blue=strip[:,:,0],strip[:,:,1],strip[:,:,2]
        badge_color=np.count_nonzero((red>160)&(green>145)&(blue<120))>=8 and np.count_nonzero((blue>100)&(blue>red+40)&(blue>green+20))>=20
        badge_text=fraction((.5,.1,.99,.46),True)>.015
        body=pixels[int(h*.15):int(h*.62),int(w*.1):int(w*.94)]
        r,g,b=body[:,:,0],body[:,:,1],body[:,:,2]
        sky=float(((b>160)&(g>90)&(b>g+10)&(g>r+25)).mean())
    return {'time':bool(time_candidate),'badges':bool(time_candidate or badge_color or badge_text),'menuPriority':sky}

def hydrate_neighbor_titles(images,contexts,result):
    """Read adjacent titles lazily only when the original occlusion fallback needs them."""
    if len({row['seconds'] for row in result['times']})>1 or len({row['frame'] for row in result['times']})>=2:return
    files=dict(images);reads=0
    for frame,context in list(contexts.items()):
        index=coarse_index(frame)
        if index is None or context.get('verified') or not title_identity(context):continue
        if neighboring_title_pair(frame,contexts):continue
        for distance in range(1,7):
            for offset in (-distance,distance):
                name=f'main-{index+offset:04}.png';other=contexts.get(name)
                if name not in files or not other or other.get('titles') or not same_window(context,other):continue
                if budget_exhausted(result):return
                game_anchor(files[name],other,allow_menu_logo=False);reads+=1
                if reads>=12:return
            if neighboring_title_pair(frame,contexts):break

def analyze_evidence(video,root,common,images,kind,duration):
    """Read all possible result times before prioritized, positive-only badge proof."""
    result={'times':[],'clearBadgeFrames':[],'loadingBadgeFrames':[],'frameCount':len(images)}
    contexts={};hints={}
    stats={'sourceFrames':len(images),'timeCandidates':0,'badgeCandidates':0,'timeFramesRead':0,'badgeFramesRead':0}
    result['scanStats']=stats
    for frame,image in images:
        if budget_exhausted(result):return result,contexts
        hints[frame]=frame_hints(image)
        context={};game_anchor(image,context,geometry_only=True);contexts[frame]=context
    time_images=[(frame,image) for frame,image in images if hints[frame]['time']]
    badge_images=[(frame,image) for frame,image in images if hints[frame]['badges']]
    stats['timeCandidates']=len(time_images);stats['badgeCandidates']=len(badge_images)
    def merge(key,rows):
        for row in rows:
            same=next((old for old in result[key] if old['frame']==row['frame'] and (key!='times' or old['seconds']==row['seconds'])),None)
            if same is None:result[key].append(row)
            elif row.get('confidence',0)>same.get('confidence',0):same.update(row)
    for frame,image in time_images:
        if budget_exhausted(result):return result,contexts
        times,_,_=recognize(image,frame,inspect_badges=False,title_context=contexts[frame])
        merge('times',times);stats['timeFramesRead']+=1
    if not budget_exhausted(result):
        hydrate_neighbor_titles(images,contexts,result)
        if not result.get('incompleteScan'):recover_video_times(video,root,common,images,contexts,result,duration)
    if result.get('incompleteScan'):return result,contexts
    # A negative badge observation cannot invalidate an already proven badge;
    # time conflicts and casual mode have already been checked across all candidates.
    badge_images.sort(key=lambda item:hints[item[0]]['menuPriority'],reverse=True)
    required='loadingBadgeFrames' if kind=='shortcut' else 'clearBadgeFrames'
    for frame,image in badge_images:
        if len({row['frame'] for row in result[required]})>=2:break
        if budget_exhausted(result):return result,contexts
        context=contexts[frame];context['timeProven']=len({row['frame'] for row in result['times']})>=2
        times,badges,loading=recognize(image,frame,inspect_badges=True,title_context=context)
        merge('times',times);merge('clearBadgeFrames',badges);merge('loadingBadgeFrames',loading)
        stats['badgeFramesRead']+=1
    return result,contexts

def analyze_video(video, kind='record', true_ending=False, previews=False):
    token=_OCR_CACHE.set({});deadline=_DEADLINE.set(time.monotonic()+195)
    try:return _analyze_video(video,kind,true_ending,previews)
    finally:
        _OCR_CACHE.reset(token);_DEADLINE.reset(deadline)

def _analyze_video(video, kind='record', true_ending=False, previews=False):
    meta = json.loads(run(['ffprobe','-v','error','-protocol_whitelist','file,pipe','-f','mov','-show_entries','format=duration','-of','json',str(video)]))
    duration = float(meta['format']['duration'])
    if not 0 < duration <= 180:
        raise ValueError('Clip exceeds the automatic inspection duration limit')
    with tempfile.TemporaryDirectory(prefix='nowloading-frames-',dir=video.parent) as temporary:
        root = Path(temporary)
        common = ['ffmpeg','-nostdin','-hide_banner','-loglevel','error','-threads','1','-protocol_whitelist','file,pipe','-f','mov']
        if kind=='ending':
            # Select original source frames, never fps-generated duplicates. Very short
            # clips get a smaller interval; inspect the final menu first.
            interval=min(2,duration/3)
            run(common+['-i',str(video),'-an','-vf',f"select='isnan(prev_selected_t)+gte(t-prev_selected_t,{interval})',scale=1600:-2",
                '-fps_mode','vfr','-frames:v','90',str(root/'main-%04d.png')],timeout=60)
            images=[(file.name,file) for file in sorted(root.glob('main-*.png'),reverse=True)]
            result=analyze_images(images,kind,True);result['duration']=duration
            if previews:result['previews']=review_previews(root,result,kind)
            return result
        run(common + ['-i',str(video),'-an','-vf','fps=1/2,scale=1600:-2','-frames:v','90',str(root/'main-%04d.png')], timeout=60)
        # Inspect the final seconds densely: badge tooltips can appear just before a clip ends.
        run(common + ['-sseof','-2','-i',str(video),'-an','-vf','fps=10,scale=1600:-2','-frames:v','20',str(root/'end-%04d.png')], timeout=30)
        # Coarse frames find the result time and menu first. Dense tail frames
        # remain evidence, but an obscured last-second badge cannot monopolize the scan.
        ordered=[*sorted(root.glob('main-*.png')),*sorted(root.glob('end-*.png'))]
        images=[(file.name,file) for file in ordered]
        mode_result=modes.scan_modes(images,root)
        if mode_result['modeCheck']['status']!='complete':
            result={'times':[],'clearBadgeFrames':[],'loadingBadgeFrames':[],'frameCount':len(images),'duration':duration,**mode_result}
            if previews:result['previews']=review_previews(root,result,kind)
            return result
        if true_ending:
            contexts={};result=analyze_images(images,kind,True,title_contexts=contexts)
            if not result.get('incompleteScan'):recover_video_times(video,root,common,images,contexts,result,duration)
        else:
            result,contexts=analyze_evidence(video,root,common,images,kind,duration)
        result.update(mode_result)
        result['duration'] = duration
        if previews:result['previews']=review_previews(root,result,kind,contexts)
        return result

if __name__ == '__main__':
    try:
        parser=argparse.ArgumentParser()
        parser.add_argument('--kind',choices=('record','shortcut','ending'),default='record')
        parser.add_argument('--images',action='store_true')
        parser.add_argument('--previews',action='store_true')
        parser.add_argument('--true-ending',action='store_true')
        parser.add_argument('files',nargs='+')
        args=parser.parse_args()
        if args.images:
            images=[(f'main-{i+1:04}.png',Path(file)) for i,file in enumerate(args.files)]
            with tempfile.TemporaryDirectory(prefix='nowloading-mode-') as temporary:
                mode_result=modes.scan_modes(images,Path(temporary)) if args.kind!='ending' else {}
                blocked=mode_result.get('modeCheck',{}).get('status') in ('casual','incomplete')
                value={'times':[],'clearBadgeFrames':[],'loadingBadgeFrames':[],'frameCount':len(images)} if blocked else analyze_images(images,args.kind,args.true_ending)
                value.update(mode_result)
        else:
            if len(args.files)!=1: raise ValueError('One local video is required')
            value = analyze_video(Path(args.files[0]),args.kind,args.true_ending,args.previews)
        print(json.dumps(value, ensure_ascii=False))
    except Exception as error:
        print(json.dumps({'error': type(error).__name__, 'times': [], 'clearBadgeFrames': [], 'loadingBadgeFrames': []}))
        sys.exit(1)
