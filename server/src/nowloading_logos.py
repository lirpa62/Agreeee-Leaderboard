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


MENU=Image.open(ROOT/'menu.png').convert('RGB')

def _menu_logo(image, *, fine=False):
    """Identify the large, complete menu wordmark, independently of badge icons."""
    width,height=image.size
    region=image.crop((int(width*.1),int(height*.15),int(width*.94),int(height*.62)))
    pixels=np.asarray(region,dtype=np.int16);h,w=pixels.shape[:2]
    # Require the logo's red, green and purple areas before doing any search.
    red,green,blue=pixels[:,:,0],pixels[:,:,1],pixels[:,:,2]
    colors=((red>140)&(red>green+50)&(red>blue+25),
        (green>100)&(green>red+40)&(green>blue+25),
        (red>100)&(blue>100)&(np.minimum(red,blue)>green+40))
    if any(np.count_nonzero(color)<80 for color in colors):return None
    ref_small=np.asarray(MENU,dtype=np.float32)/255
    # Letter colors and white outlines; sky/terrain alone cannot match the logo.
    mask=(ref_small.max(axis=2)-ref_small.min(axis=2)>.38)|(ref_small.min(axis=2)>.8)
    reference=ref_small[mask];centered=reference-reference.mean();norm=np.linalg.norm(centered)
    if fine:
        small=np.asarray(MENU.resize((87,20),Image.Resampling.BILINEAR),dtype=np.float32)/255
        small_mask=(small.max(axis=2)-small.min(axis=2)>.38)|(small.min(axis=2)>.8)
        small_reference=small[small_mask]
    points=[(y,x) for y in range(1,5) for x in range(1,17)]
    for size in range(276,min(529,w),2 if fine else 8):
        sh=round(size*MENU.height/MENU.width)
        if sh>=h:continue
        ref=np.asarray(MENU.resize((size,sh),Image.Resampling.BILINEAR),dtype=np.int16)
        score=np.zeros(((h-sh)//4+1,(w-size)//4+1),dtype=np.float32)
        for y,x in points:
            dy,dx=int((y+.5)*sh/6),int((x+.5)*size/18)
            score+=np.abs(pixels[dy:h-sh+dy+1:4,dx:w-size+dx+1:4]-ref[dy,dx]).mean(axis=2)
        score/=len(points)*255
        for flat in np.argpartition(score.ravel(),min(2,score.size-1))[:2]:
            cy,cx=np.unravel_index(flat,score.shape)
            if score[cy,cx]>(.22 if fine else .12):continue
            for dy in ((-2,-1,0,1,2) if fine else (-2,0,2)):
                for dx in ((-2,-1,0,1,2) if fine else (-2,0,2)):
                    x,y=int(cx*4+dx),int(cy*4+dy)
                    if x<0 or y<0 or x+size>w or y+sh>h:continue
                    if fine:
                        small_patch=np.asarray(region.crop((x,y,x+size,y+sh)).resize((87,20),Image.Resampling.BILINEAR),dtype=np.float32)[small_mask]/255
                        if float(np.abs(small_patch-small_reference).mean())>.12:continue
                    patch=np.asarray(region.crop((x,y,x+size,y+sh)).resize(MENU.size,Image.Resampling.BILINEAR),dtype=np.float32)[mask]/255
                    error=float(np.abs(patch-reference).mean());pc=patch-patch.mean()
                    correlation=float(np.sum(pc*centered)/(np.linalg.norm(pc)*norm+1e-9))
                    if error<=.095 and correlation>=.94:
                        return {'source':'menu-logo','confidence':round(correlation*100,1)}
    return None


def menu_logo(image):
    """Keep the fast search first; retry pixel/scale alignment with the same final gates."""
    hit=_menu_logo(image)
    if hit:return hit
    # The expensive retry is only for the bright sky menu, never black credits
    # or unrelated gameplay. The original full-image error/correlation checks remain.
    width,height=image.size
    pixels=np.asarray(image.crop((int(width*.1),int(height*.15),int(width*.94),int(height*.62))),dtype=np.int16)
    red,green,blue=pixels[:,:,0],pixels[:,:,1],pixels[:,:,2]
    sky=(blue>160)&(green>90)&(blue>green+10)&(green>red+25)
    if np.count_nonzero(sky)<sky.size*.08:return None
    return _menu_logo(image,fine=True)
