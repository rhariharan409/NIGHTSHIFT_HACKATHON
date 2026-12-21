import {execFileSync} from 'node:child_process'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
export type Finding={title:string;evidence:string;action:string;key:string}
export const id=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0,16)
export function input(source:string,live:boolean,path?:string){
 const p=path??(live?process.env['SHIFT_'+source.toUpperCase()]:fileURLToPath(new URL('../fixtures/'+source,import.meta.url)))
 if(!p)throw Error('Missing local input for '+source)
 return resolve(p)
}
export function probe(name:string,path:string,...args:string[]){
 return JSON.parse(execFileSync(process.env.GHOST_PYTHON|| (process.platform==='win32'?'python':'python3'),['-I','-B',fileURLToPath(new URL('./engine/'+name+'.py',import.meta.url)),path,...args],{timeout:30000,windowsHide:true,encoding:'utf8'}))
}

