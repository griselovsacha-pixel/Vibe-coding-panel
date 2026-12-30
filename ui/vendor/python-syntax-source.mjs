import {parser} from '@lezer/python';
export function checkPython(text){
 if(typeof text!=='string'||text.length>250000)return [{line:1,message:'Размер файла превышает предел статической проверки'}];
 const tree=parser.parse(text),errors=[];let c=tree.cursor();do{if(c.type.isError){let pos=c.from, line=1;for(let i=0;i<pos;i++)if(text.charCodeAt(i)===10)line++;if(!errors.some(e=>e.line===line))errors.push({line,message:'Ошибка синтаксиса Python'});if(errors.length>=12)break}}while(c.next());
 return errors;
}
