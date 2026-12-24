# One bounded, in-memory image encoding operation. No filesystem source/destination supplied by caller.
import sys, io, json, warnings
from PIL import Image, ImageOps
Image.MAX_IMAGE_PIXELS=16_000_000
warnings.simplefilter('error', Image.DecompressionBombWarning)
mode=sys.argv[1]; quality=int(sys.argv[2]); maxw=int(sys.argv[3]); maxh=int(sys.argv[4]); maxp=int(sys.argv[5]); gray=sys.argv[6]=='1'; low=sys.argv[7]=='1'
raw=sys.stdin.buffer.read(6_000_001)
if not raw or len(raw)>6_000_000: raise ValueError('input byte budget')
with Image.open(io.BytesIO(raw)) as src:
 if src.width>8192 or src.height>8192 or src.width*src.height>16_000_000: raise ValueError('pixel budget')
 if getattr(src,'n_frames',1)!=1: raise ValueError('animated image requires original mode')
 if mode=='inspect':
  print(json.dumps({'format':src.format,'width':src.width,'height':src.height}));sys.exit(0)
 if mode in ('webp-lossless','png') and (src.mode in ('I','F') or src.mode.startswith('I;16')): raise ValueError('high-bit-depth source requires original')
 src.load()
 if len(sys.argv)==12:
  box=tuple(map(int,sys.argv[8:12]))
  if not (0<=box[0]<box[2]<=src.width and 0<=box[1]<box[3]<=src.height): raise ValueError('invalid crop')
  src=src.crop(box)
 im=src.convert('RGBA' if 'A' in src.getbands() or 'transparency' in src.info else 'RGB')
 icc=src.info.get('icc_profile')
 w,h=im.size; scale=min(1,maxw/w,maxh/h,(maxp/(w*h))**0.5,768/min(w,h) if low else 1)
 if scale<1: im=im.resize((max(1,round(w*scale)),max(1,round(h*scale))),Image.Resampling.LANCZOS)
 if gray:
  g=ImageOps.grayscale(im).convert('RGB')
  if 'A' in im.getbands(): g.putalpha(im.getchannel('A'))
  im=g
 out=io.BytesIO()
 kwargs={'icc_profile':icc} if icc else {}
 if mode=='webp': im.save(out,format='WEBP',quality=quality,method=4,**kwargs)
 elif mode=='webp-lossless': im.save(out,format='WEBP',lossless=True,quality=90,method=4,exact=True,**kwargs)
 elif mode=='png': im.save(out,format='PNG',optimize=True,compress_level=9,**kwargs)
 elif mode=='jpeg':
  if 'A' in im.getbands():
   bg=Image.new('RGB',im.size,'white');bg.paste(im,mask=im.getchannel('A'));im=bg
  im.save(out,format='JPEG',quality=quality,subsampling=0,optimize=True,**kwargs)
 else: raise ValueError('unsupported format')
 encoded=out.getvalue()
 if len(encoded)>6_000_000: raise ValueError('output byte budget')
 if mode in ('webp-lossless','png'):
  with Image.open(io.BytesIO(encoded)) as dec:
   if dec.size!=im.size or dec.convert(im.mode).tobytes()!=im.tobytes(): raise ValueError('lossless pixel verification failed')
 sys.stdout.buffer.write(encoded)
