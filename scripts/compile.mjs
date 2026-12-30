import {readFile,writeFile,mkdir,copyFile,rm} from 'node:fs/promises';
const root=new URL('../',import.meta.url);
const dist=new URL('dist/',root);
await rm(dist,{recursive:true,force:true});
await mkdir(new URL('server/',dist),{recursive:true});
await mkdir(new URL('.openai/',dist),{recursive:true});
const files=await Promise.all(['ui/index.html','ui/style.css','ui/app.js','ui/mascot.svg','ui/mascot-login.svg','worker/index.js'].map(p=>readFile(new URL(p,root),'utf8')));
const inflater=await readFile(new URL('ui/vendor/fflate-0.8.2.js',root),'utf8');
const license=await readFile(new URL('ui/vendor/fflate-LICENSE.txt',root),'utf8');
const imports=await readFile(new URL('ui/imports.js',root),'utf8');
const references=await readFile(new URL('ui/references.js',root),'utf8');
const storage=await readFile(new URL('ui/storage.js',root),'utf8');
const sync=await readFile(new URL('ui/sync.js',root),'utf8');
const pyParser=await readFile(new URL('ui/vendor/python-syntax-1.1.18.js',root),'utf8');
const pyLicense=await readFile(new URL('ui/vendor/python-syntax-LICENSE.txt',root),'utf8');
files[2]='/* '+pyLicense+' */\n'+pyParser+'\n;\n/* fflate 0.8.2\n'+license+'\n*/\n'+inflater+'\n;\n'+imports+'\n'+references+'\n'+storage+'\n'+sync+'\n'+files[2];
await writeFile(new URL('server/index.js',dist),['PAGE','STYLE','APP','MASCOT','MASCOT_LOGIN'].map((v,i)=>'const '+v+' = '+JSON.stringify(files[i])+';').join('\n')+'\n'+files[5]);
try{await copyFile(new URL('.openai/hosting.json',root),new URL('.openai/hosting.json',dist));}catch(e){if(e.code!=='ENOENT')throw e} // Render source export has no Site manifest.
console.log('Compiled Harledy Worker');
