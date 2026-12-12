"""Bounded credit-logo detection. A logo identifies the game, never a clear badge."""
from pathlib import Path
from PIL import Image
import numpy as np

ROOT=Path(__file__).with_name('logo-templates')
COLOR=Image.open(ROOT/'color.png').convert('RGB')
REFERENCE=np.asarray(COLOR.resize((128,30),Image.Resampling.BILINEAR),dtype=np.float32)/255
MASK=REFERENCE.max(axis=2)>.28
CENTERED=REFERENCE[MASK]-REFERENCE[MASK].mean()
NORM=np.linalg.norm(CENTERED)

def preview(path):
    with Image.open(path) as source:
        return source.convert('RGB').resize((640,round(source.height*640/source.width)),Image.Resampling.BILINEAR)

def color_logo(image):
    """Sparse multiscale search followed by full foreground RGB/correlation checks."""
    width,height=image.size
    top=int(height*.18);bottom=int(height*.78)
    region=image.crop((int(width*.1),top,int(width*.92),bottom))
    pixels=np.asarray(region,dtype=np.int16);h,w=pixels.shape[:2]
    # All three primary colors must exist. Most result/credit text frames exit here.
    if any(np.count_nonzero((pixels[:,:,c]>110)&(pixels[:,:,c]>pixels[:,:,(c+1)%3]+45)&(pixels[:,:,c]>pixels[:,:,(c+2)%3]+30))<40 for c in range(3)):return None
    points=[(y,x) for y in range(1,5) for x in range(1,13)]
    best=None
    for size in range(168,min(529,w),12):
        sh=round(size*COLOR.height/COLOR.width)
        if sh>=h:continue
        ref=np.asarray(COLOR.resize((size,sh),Image.Resampling.BILINEAR),dtype=np.int16)
        score=np.zeros(((h-sh)//4+1,(w-size)//4+1),dtype=np.float32)
        for y,x in points:
            dy,dx=int((y+.5)*sh/6),int((x+.5)*size/14)
            score+=np.abs(pixels[dy:h-sh+dy+1:4,dx:w-size+dx+1:4]-ref[dy,dx]).mean(axis=2)
        score/=len(points)*255
        for flat in np.argpartition(score.ravel(),min(2,score.size-1))[:2]:
            cy,cx=np.unravel_index(flat,score.shape)
            if score[cy,cx]>.22:continue
            for dy in (-2,0,2):
                for dx in (-2,0,2):
                    x,y=int(cx*4+dx),int(cy*4+dy)
                    if x<0 or y<0 or x+size>w or y+sh>h:continue
                    patch=np.asarray(region.crop((x,y,x+size,y+sh)).resize((128,30),Image.Resampling.BILINEAR),dtype=np.float32)/255
                    error=float(np.abs(patch[MASK]-REFERENCE[MASK]).mean())
                    centered=patch[MASK]-patch[MASK].mean()
                    correlation=float(np.sum(centered*CENTERED)/(np.linalg.norm(centered)*NORM+1e-9))
                    if error<=.15 and correlation>=.88 and (best is None or error<best['error']):
                        best={'kind':'color','confidence':round(correlation*100,1),'error':error}
    return best

def wordmark_boxes(image):
    """Only narrow white text lines in the game body are sent to English OCR."""
    width,height=image.size
    left=int(width*.2);top=int(height*.2)
    pixels=np.asarray(image.crop((left,top,int(width*.8),int(height*.72))))
    white=np.all(pixels>175,axis=2)
    active=np.count_nonzero(white,axis=1)>=width*.035
    start=None;boxes=[]
    for y,on in enumerate(list(active)+[False]):
        if on and start is None:start=y
        if not on and start is not None:
            points=np.argwhere(white[start:y]);text_height=y-start
            x0=int(points[:,1].min());x1=int(points[:,1].max())+1
            if 6<=text_height<=height*.065 and width*.25<=x1-x0<=width*.58 and 9<=(x1-x0)/text_height<=22:
                boxes.append(((left+x0-5)/width,(top+start-4)/height,(left+x1+5)/width,(top+y+4)/height))
            start=None
    return boxes[:2]
