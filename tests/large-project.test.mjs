import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
let s=readFileSync(new URL('../ui/app.js',import.meta.url),'utf8');
const c=vm.createContext({safeFile:()=>true,hasSecret:()=>false});
vm.runInContext(s.slice(s.indexOf('function projectFilePage('),s.indexOf('function stagePatch(')),c);
test('large project listing is paginated and searchable',()=>{const files=Object.fromEntries(Array.from({length:500},(_,i)=>['folder/file-'+String(i).padStart(3,'0')+'.py','print(1)']));const a=c.projectFilePage(files,{}),b=c.projectFilePage(files,{offset:a.next_offset});assert.equal(a.files.length,100);assert.equal(a.total,500);assert.equal(a.next_offset,100);assert.equal(b.files[0].path,'folder/file-100.py');assert.equal(c.projectFilePage(files,{query:'file-499'}).files[0].path,'folder/file-499.py')});
test('replace inclusive line range preserves outside file bytes and mixed line endings',()=>{assert.equal(c.replaceLineRange('a\r\nb\nc\r\nd',2,3,'X'),'a\r\nX\r\nd');assert.equal(c.replaceLineRange('one\ntwo\nthree',2,2,''),'one\nthree');assert.throws(()=>c.replaceLineRange('x',2,2,'z'))});
