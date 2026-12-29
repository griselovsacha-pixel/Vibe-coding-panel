import http from 'node:http';import {readFile} from 'node:fs/promises';import {execFileSync} from 'node:child_process';
execFileSync('node',['scripts/compile.mjs'],{stdio:'inherit'});
const source=await readFile(new URL('../dist/server/index.js',import.meta.url),'utf8');
const mod=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const arg=(name,fallback)=>{const i=process.argv.indexOf(name);return i>=0?process.argv[i+1]:fallback};
const port=Number(arg('--port',process.env.PORT||5173));const host=arg('--host','127.0.0.1');
http.createServer(async(req,res)=>{try{let buf=[];for await(let c of req)buf.push(c);let body=Buffer.concat(buf);let r=await mod.default.fetch(new Request('http://'+req.headers.host+req.url,{method:req.method,headers:req.headers,...(body.length?{body}: {})}),{});res.writeHead(r.status,Object.fromEntries(r.headers));res.end(Buffer.from(await r.arrayBuffer()))}catch{res.writeHead(500);res.end('Preview error')}}).listen(port,host,()=>console.log('Preview ready: '+port));
