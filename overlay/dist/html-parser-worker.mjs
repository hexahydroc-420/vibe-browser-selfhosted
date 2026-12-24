import {parentPort} from 'node:worker_threads';
import {extractArticle} from './research-public.bundle.mjs';
parentPort.on('message',({id,html,url,options})=>{try{const value=extractArticle(html,url,options);const {heapUsed,heapTotal,external,arrayBuffers}=process.memoryUsage();parentPort.postMessage({id,ok:true,value,memory:{heapUsed,heapTotal,external,arrayBuffers}});}catch{parentPort.postMessage({id,ok:false});}});
