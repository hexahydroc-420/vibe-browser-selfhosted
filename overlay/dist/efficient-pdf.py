import sys, json, pymupdf as fitz
raw=sys.stdin.buffer.read(4194305)
if not raw.startswith(b'%PDF-') or len(raw)>4194304: raise ValueError('PDF input')
with fitz.open(stream=raw,filetype='pdf') as d:
 if d.needs_pass:
  result=dict(ok=False,errorCode='PDF_PASSWORD_REQUIRED',quality='protected')
 else:
  parts=[];length=0
  for i in range(min(len(d),40)):
   text=d[i].get_text(sort=True).strip()
   if text:
    text=text[:max(0,60000-length)]
    parts.append('[page %d]\n%s'%(i+1,text));length+=len(text)
   if length>=60000:break
  result=dict(ok=bool(parts),quality='pdf_text' if parts else 'pdf_no_text',errorCode=None if parts else 'PDF_NO_TEXT',title=(d.metadata.get('title') or '')[:500],text='\n\n'.join(parts),pages={'total':len(d),'scanned':i+1 if len(d) else 0,'bounded':len(d)>40 or length>=60000})
sys.stdout.buffer.write(json.dumps(result,ensure_ascii=False).encode('utf-8'))

