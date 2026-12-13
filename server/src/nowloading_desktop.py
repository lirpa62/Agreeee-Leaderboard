"""Game desktop fallback: known folder/help images, their layout and the window frame."""
from pathlib import Path
from PIL import Image
import numpy as np
from nowloading_badges import candidates

ROOT=Path(__file__).with_name('desktop-templates')
FOLDER=Image.open(ROOT/'folder.png').convert('RGB')
# When chat hides the folder top, require its visible base AND the game label.
FOLDER_BASE=Image.open(ROOT/'folder-base-label.png').convert('RGB')
HELP=Image.open(ROOT/'help.png').convert('RGB')
SIZES=(24,28,32,36,40,44,48,52,56,60)

def qualified(image,template,sizes=SIZES,*,palette=False):
    hits=sorted((hit for hit in candidates(image,template,sizes,limit=16 if palette else 3) if hit['error']<=(.145 if palette else .105) and hit['correlation']>=(.9 if palette else .86)),key=lambda hit:hit['error'])
    unique=[]
    for hit in hits:
        if any(abs(hit['x']-other['x'])+abs(hit['y']-other['y'])<min(hit['size'],other['size'])*.5 for other in unique):continue
        unique.append(hit)
        if len(unique)>=4:break
    return unique

def window_border(image):
    pixels=np.asarray(image,dtype=np.int16);height,width=pixels.shape[:2]
    strip=pixels[:int(height*.2)]
    blue=(strip[:,:,2]>strip[:,:,0]+40)&(strip[:,:,2]>strip[:,:,1]+30)&(strip[:,:,2]>80)
    active=np.count_nonzero(blue,axis=1)>width*.5
    start=None
    for y,on in enumerate(list(active)+[False]):
        if on and start is None:start=y
        if not on and start is not None:
            if 6<=y-start<=height*.09:
                frame=pixels[y:min(height,y+18),int(width*.06):int(width*.95)]
                gray=(frame.max(axis=2)-frame.min(axis=2)<18)&(frame.mean(axis=2)>90)&(frame.mean(axis=2)<235)
                if gray.size and np.count_nonzero(gray,axis=1).max()>width*.6:return y
            start=None
    return None

def result_layout(pixels):
    """Cheap candidate filter; text and numeric consensus are still mandatory later."""
    height,width=pixels.shape[:2]
    region=pixels[int(height*.12):int(height*.95),int(width*.47):int(width*.8)]
    white=np.all(region>150,axis=2)
    active=np.count_nonzero(white,axis=1)>=4
    bands=[];start=None
    for y,on in enumerate(list(active)+[False]):
        if on and start is None:start=y
        if not on and start is not None:
            if 6<=y-start<=height*.1:
                points=np.argwhere(white[start:y]);left=int(points[:,1].min());right=int(points[:,1].max())+1
                bands.append((start,y,left,right))
            start=None
    for label,number in zip(bands,bands[1:]):
        text_height=label[1]-label[0];number_height=number[1]-number[0]
        text_width=label[3]-label[2];number_width=number[3]-number[2]
        if text_width<width*.08 or number_width<width*.03:continue
        if .28<=number_width/text_width<=.85 and .4<=number_height/text_height<=1.5 and 0<=number[0]-label[1]<=text_height*2.5 and abs(label[2]-number[2])<=width*.015:return True
    return False

def match_desktop(path, *, palette=False):
    with Image.open(path) as source:
        image=source.convert('RGB').resize((1280,round(1280*source.height/source.width)),Image.Resampling.BILINEAR)
    width,height=image.size
    pixels=np.asarray(image)
    result=pixels[int(height*.12):int(height*.98),int(width*.35):int(width*.95)]
    if not result.size or np.all(result<45,axis=2).mean()<.35:return None
    if not result_layout(pixels):return None
    border=window_border(image)
    if border is None:return None
    top=int(height*.15)
    region=image.crop((0,top,int(width*.18),int(height*.78)))
    sizes=tuple(range(24,61,2)) if palette else SIZES
    for help_icon in qualified(region,HELP,sizes,palette=palette):
        size=help_icon['size']
        if help_icon['x']+size/2>width*.13 or top+help_icon['y']<border+size*2:continue
        for template,gap_min,gap_max,offset,proof in [(FOLDER,1.35,2.25,.6,'full-icon'),(FOLDER_BASE,.85,1.5,.05,'base-and-label')]:
            left=max(0,round(help_icon['x']-size*.6));right=min(region.width,round(help_icon['x']+size*1.6))
            upper=max(0,round(help_icon['y']-size*2.8));lower=max(0,round(help_icon['y']-size*offset))
            if right-left<size or lower-upper<size:continue
            search=region.crop((left,upper,right,lower))
            for folder in qualified(search,template,tuple(n for n in sizes if abs(n-size)<=8),palette=palette):
                folder={**folder,'x':folder['x']+left,'y':folder['y']+upper}
                average=(folder['size']+size)/2
                horizontal=abs((folder['x']+folder['size']/2)-(help_icon['x']+size/2))
                vertical=(help_icon['y']+size/2)-(folder['y']+folder['size']/2)
                if horizontal<=average*.3 and gap_min*average<=vertical<=gap_max*average:
                    match={'source':'desktop-icons','confidence':round((1-max(folder['error'],help_icon['error']))*100,1),'folderProof':proof}
                    if palette:
                        if proof!='full-icon':continue
                        # Palette tolerance also requires reading both independent labels.
                        match['labelBoxes']=[(max(0,icon['x']-icon['size']*.2)/width,(top+icon['y']+icon['size']*.92)/height,
                            (icon['x']+icon['size']*1.2)/width,min(height,top+icon['y']+icon['size']*1.5)/height) for icon in (folder,help_icon)]
                    return match
    return None
