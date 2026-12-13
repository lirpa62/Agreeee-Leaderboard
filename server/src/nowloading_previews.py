"""Small game-UI crops for private review alerts; never used as approval evidence."""
import base64
import io
import math
import re
from PIL import Image


def review_previews(root, result, kind='record', contexts=None):
    try:
        return _previews(root, result, kind, contexts or {})
    except Exception:
        # An optional notification image must never invalidate the OCR decision.
        return []


def _previews(root, result, kind, contexts):
    times=sorted(result.get('times',[]),key=lambda row:row.get('confidence',0),reverse=True)
    # Show conflicting readings before another frame of the same reading.
    distinct=[];seen=set()
    for row in times:
        if row.get('seconds') not in seen:distinct.append(row);seen.add(row.get('seconds'))
    time_rows=(distinct+[row for row in times if row not in distinct])[:2] if kind!='ending' else []
    selected=[('mode',row,True) for row in result.get('casualModeFrames',[])[:2]]+[('mode',row,False) for row in result.get('modeCandidateFrames',[])[:2]]+[('time',row,True) for row in time_rows]
    if not time_rows and kind!='ending':
        for frame,context in contexts.items():
            if context.get('timePreview'):
                selected.append(('time',{'frame':frame,'previewBox':context['timePreview']},False));break
    badge_rows=result.get('trueEndingBadgeFrames',[])+result.get('clearBadgeFrames',[])+result.get('loadingBadgeFrames',[])
    seen=set()
    for row in badge_rows:
        if row['frame'] in seen:continue
        selected.append(('badges',row,True));seen.add(row['frame'])
        if len(seen)>=2:break
    previews=[]
    for category,row,recognized in selected:
        frame=row.get('frame','')
        # Frame names come only from the bounded decoder, never arbitrary paths.
        if not re.fullmatch(r'(?:main|end|refine)-\d{4}\.png',frame):continue
        box=row.get('previewBox') or ((.35,.12,.95,.98) if category=='time' else (.58,.075,.99,.40))
        if len(box)!=4 or not all(isinstance(v,(int,float)) and math.isfinite(v) and 0<=v<=1 for v in box):continue
        if box[0]>=box[2] or box[1]>=box[3]:continue
        try:
            with Image.open(root/frame) as source:
                image=source.convert('RGB').crop(tuple(round(v*s) for v,s in zip(box,(source.width,source.height,source.width,source.height))))
                if category=='mode':
                    scale=min(4,960/image.width,180/image.height)
                    if scale>1:image=image.resize((round(image.width*scale),round(image.height*scale)),Image.Resampling.NEAREST)
                image.thumbnail((960,540),Image.Resampling.LANCZOS)
                output=io.BytesIO();image.save(output,format='JPEG',quality=85)
            data=output.getvalue()
            if len(data)>160*1024:continue
            previews.append({'kind':category,'frame':frame,'recognized':recognized,'data':base64.b64encode(data).decode('ascii')})
        except (OSError,ValueError):continue
    return previews[:4]
