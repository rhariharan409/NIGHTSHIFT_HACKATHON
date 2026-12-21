import {input,probe,id,type Finding} from './common.js'
import {ghostPolicy} from './ghostPolicy.js'
export function inspectGhost(live=false,path?:string){
 const r=probe('reproduce',input('ghost',live,path))
 const findings=ghostPolicy('ghost-'+id(r),r.hidden,r.before.executed,r.after.executed,r.after.failed)
 return {...r,findings}
}
export function ghost(live=false,path?:string):Finding[]{return inspectGhost(live,path).findings}
