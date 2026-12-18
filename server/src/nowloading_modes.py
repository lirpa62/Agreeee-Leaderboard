"""Bounded Korean/Japanese casual-mode detection in the game's blue title bar."""
import csv
import hashlib
import io
import subprocess
import unicodedata
from pathlib import Path
from functools import lru_cache
from PIL import Image, ImageOps
import numpy as np

LANGUAGES='jpn+kor+eng'
MAX_LABELS=12

@lru_cache(maxsize=1)
def ensure_languages():
    result=subprocess.run(['tesseract','--list-langs'],check=True,capture_output=True,text=True,timeout=10)
    if not {'jpn','kor','eng'}.issubset(set(result.stdout.splitlines())):
        raise RuntimeError('Required mode OCR language data is unavailable')
    if not MODE_TEMPLATES:raise RuntimeError('Required mode UI templates are unavailable')

def compact_label(text):
    return ''.join(char for char in unicodedata.normalize('NFKC',text).lower() if char.isalnum())

def casual_label(text):
    value=''.join(char for char in unicodedata.normalize('NFKC',text).lower() if char.isalnum())
    return any(label in value for label in ('カジュアルモード','캐주얼모드','casualmode'))

def classic_label(text):
    return compact_label(text) in ('クラシックモード','클래식모드','classicmode')

def title_labels(path):
    """Color and frame geometry keep chat, subtitles and badge colors out of OCR."""
    with Image.open(path) as source:
        source=source.convert('RGB')
        width,height=source.size
        small=np.asarray(source.resize((160,height),Image.Resampling.BILINEAR),dtype=np.int16)
        blue=(small[:,:,2]>small[:,:,0]+40)&(small[:,:,2]>small[:,:,1]+30)&(small[:,:,2]>80)
        active=np.count_nonzero(blue,axis=1)>80
        bands=[];start=None
        for y,on in enumerate(list(active)+[False]):
            if on and start is None:start=y
            if not on and start is not None:
                if 6<=y-start<=min(120,width*.08):bands.append((start,y))
                start=None
        labels=[]
        for start,end in bands:
            border=np.asarray(source.crop((int(width*.05),end,int(width*.98),min(height,end+18))),dtype=np.int16)
            if not border.size:continue
            gray=(border.max(axis=2)-border.min(axis=2)<22)&(border.mean(axis=2)>70)&(border.mean(axis=2)<240)
            if np.count_nonzero(gray,axis=1).max()<width*.5:continue
            # A wide blue band identifies its own horizontal window bounds.
            # Yellow chat outside that window is not a mode label, even at the same height.
            columns=np.flatnonzero(blue[start:end].mean(axis=0)>.4)
            window_left=float(columns[0])*width/160 if len(columns) else 0
            window_right=float(columns[-1]+1)*width/160 if len(columns) else width
            top=max(0,start-2)
            pixels=np.asarray(source.crop((0,top,width,min(height,end+2))),dtype=np.int16)
            yellow=(pixels[:,:,0]>80)&(pixels[:,:,1]>75)&(pixels[:,:,0]>pixels[:,:,2]+35)&(pixels[:,:,1]>pixels[:,:,2]+35)
            ys,xs=np.where(yellow)
            if len(xs)<12:continue
            y0,y1=int(ys.min()),int(ys.max())+1
            text_height=y1-y0
            if text_height<6:continue
            groups=[]
            for x in np.unique(xs):
                if not groups or x-groups[-1][-1]>max(8,text_height*1.8):groups.append([])
                groups[-1].append(int(x))
            for columns in groups:
                x0,x1=columns[0],columns[-1]+1
                if x0<window_left-2 or x1>window_right+2:continue
                group_y=np.where(yellow[:,x0:x1])[0]
                group_top,group_bottom=int(group_y.min()),int(group_y.max())+1
                group_height=group_bottom-group_top
                # Badge stars/goal overlays can cross the bottom edge of the bar.
                # A complete title label stays inside the blue bar, including when
                # another yellow overlay is present elsewhere on the same row.
                if group_height<6 or top+group_top<start+2 or top+group_bottom>end-2:continue
                if x1-x0<max(28,group_height*3) or x1-x0>width*.7:continue
                mask=yellow[group_top:group_bottom,x0:x1]
                if not .04<=float(mask.mean())<=.8:continue
                crop=Image.fromarray(np.where(mask,0,255).astype(np.uint8))
                scale=max(1,min(4,round(32/crop.height)))
                if scale>1:crop=crop.resize((crop.width*scale,crop.height*scale),Image.Resampling.NEAREST)
                crop=ImageOps.expand(crop,border=10,fill=255)
                box=(max(0,(x0-6)/width),max(0,(top+group_top-6)/height),min(1,(x1+6)/width),min(1,(top+group_bottom+6)/height))
                labels.append((crop,box))
        return labels


def template_data(image):
    box=ImageOps.invert(image.convert('L')).getbbox()
    if not box:return None
    crop=image.crop(box).convert('L')
    return crop.width/crop.height,1-np.asarray(crop.resize((192,24),Image.Resampling.BILINEAR),dtype=np.float32)/255

# Full, fixed game-UI labels only; no suffix-only or fuzzy text recognition.
MODE_TEMPLATES=[]
for file in sorted(Path(__file__).with_name('mode-templates').glob('casual-jpn-*.png')):
    with Image.open(file) as image:MODE_TEMPLATES.append(template_data(image))

def image_label(image):
    candidate=template_data(image)
    if candidate is None:return None
    aspect,pixels=candidate;centered=pixels-pixels.mean()
    for ref_aspect,reference in MODE_TEMPLATES:
        if abs(aspect/ref_aspect-1)>.08:continue
        ref_centered=reference-reference.mean()
        correlation=float(np.sum(centered*ref_centered)/(np.linalg.norm(centered)*np.linalg.norm(ref_centered)+1e-9))
        dice=float(2*np.minimum(pixels,reference).sum()/(pixels.sum()+reference.sum()+1e-9))
        error=float(np.abs(pixels-reference).mean())
        if correlation>=.9 and dice>=.9 and error<=.08:
            return {'text':'カジュアルモード','confidence':round(min(correlation,dice)*100,1),'method':'image-template'}
    return None


def read_label(image, root):
    matched=image_label(image)
    if matched:return matched
    file=root/'mode-label.png';image.save(file)
    for psm in (7,13):
        result=subprocess.run(['tesseract',str(file),'stdout','-l',LANGUAGES,'--psm',str(psm),'tsv'],check=True,capture_output=True,text=True,timeout=15)
        words=[row for row in csv.DictReader(io.StringIO(result.stdout),delimiter='\t',quoting=csv.QUOTE_NONE) if row.get('level')=='5' and row.get('text','').strip()]
        text=' '.join(row['text'] for row in words)
        confidence=sum(float(row['conf']) for row in words)/max(1,len(words))
        if confidence>=70 and (casual_label(text) or classic_label(text)):return {'text':text,'confidence':round(confidence,1),'mode':'casual' if casual_label(text) else 'classic'}
    return None

def scan_modes(images, root):
    ensure_languages()
    result={'casualModeFrames':[],'modeCandidateFrames':[],'modeCheck':{'version':1,'status':'complete','checkedFrames':0,'labelReads':0}}
    seen=set()
    for frame,path in images:
        result['modeCheck']['checkedFrames']+=1
        for image,box in title_labels(path):
            signature=hashlib.sha256(str(image.size).encode()+image.tobytes()).digest()
            if signature in seen:continue
            if result['modeCheck']['labelReads']>=MAX_LABELS:
                if len(result['modeCandidateFrames'])<2:result['modeCandidateFrames'].append({'frame':frame,'source':'title-bar','previewBox':box})
                result['modeCheck']['status']='incomplete';return result
            seen.add(signature);result['modeCheck']['labelReads']+=1
            observation=read_label(image,root)
            if observation and observation.get('mode')=='classic':continue
            if observation:
                result['casualModeFrames'].append({'frame':frame,**observation,'source':'title-bar','previewBox':box})
                result['modeCheck']['status']='casual';return result
            if len(result['modeCandidateFrames'])<2:result['modeCandidateFrames'].append({'frame':frame,'source':'title-bar','previewBox':box})
    if result['modeCandidateFrames']:result['modeCheck']['status']='incomplete'
    return result
