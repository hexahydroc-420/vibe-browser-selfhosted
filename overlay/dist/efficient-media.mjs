import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {ReadGate} from './transfer-efficiency.mjs';
const gate=new ReadGate(1,4);
const python=process.env.VIBE_PYTHON_PATH||'python';
export async function extractPdf(bytes,timeout=8000){
 if(!Buffer.isBuffer(bytes)||bytes.length>4194304||bytes.subarray(0,5).toString()!=='%PDF-')throw Error('PDF_INPUT_INVALID');
 const deadline=Date.now()+Math.max(1,timeout);
 return gate.run(deadline,left=>new Promise((resolve,reject)=>{
  const p=spawn(python,['-I',fileURLToPath(new URL('./efficient-pdf.py',import.meta.url))],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  let done=false,size=0,chunks=[];
  const finish=(e,v)=>{if(done)return;done=true;clearTimeout(timer);e?reject(e):resolve(v)};
  const timer=setTimeout(()=>{p.kill();finish(Error('PDF_TIMEOUT'))},left);
  p.stderr.resume();p.stdin.on('error',()=>{});p.on('error',()=>finish(Error('PDF_PROCESS_UNAVAILABLE')));
  p.stdout.on('data',b=>{size+=b.length;if(size>400000){p.kill();finish(Error('PDF_OUTPUT_LIMIT'))}else chunks.push(b)});
  p.on('close',code=>{if(code)return finish(Error('PDF_PARSE_FAILED'));try{const v=JSON.parse(Buffer.concat(chunks).toString('utf8'));finish(null,v)}catch{finish(Error('PDF_PARSE_FAILED'))}});
  p.stdin.end(bytes);
 }));
}
