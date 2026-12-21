import {createHash} from 'node:crypto';

type StorageConfiguration={APP_ENV:string;MEDIA_DRIVER:string;MEDIA_ROOT:string;S3_ENDPOINT?:string;S3_REGION:string;S3_BUCKET?:string;S3_ACCESS_KEY_ID?:string;S3_SECRET_ACCESS_KEY?:string};
type GuardOptions={ttlMs?:number;now?:()=>number};

/** Retain only a digest; credential rotation must invalidate an earlier successful check too. */
export function workerStorageFingerprint(config:StorageConfiguration){
 return createHash('sha256').update(JSON.stringify(config.MEDIA_DRIVER==='s3'
  ?[config.APP_ENV,config.MEDIA_DRIVER,config.S3_ENDPOINT,config.S3_REGION,config.S3_BUCKET,config.S3_ACCESS_KEY_ID,config.S3_SECRET_ACCESS_KEY]
  :[config.APP_ENV,config.MEDIA_DRIVER,config.MEDIA_ROOT])).digest('hex');
}

/** Worker-local, short-lived success cache. Readiness endpoints still run their full privacy checks. */
export function createWorkerStorageGuard(check:()=>Promise<void>,fingerprint:()=>string,{ttlMs=10_000,now=()=>performance.now()}:GuardOptions={}){
 if(!Number.isFinite(ttlMs)||ttlMs<=0||ttlMs>15_000)throw new TypeError('Ongeldige opslagcontroletermijn.');
 type State={fingerprint:string;checkedAt:number|null;pending?:Promise<void>};
 let current:State|undefined;
 return async()=>{
  const key=fingerprint(),at=now();
  if(!current||current.fingerprint!==key)current={fingerprint:key,checkedAt:null};
  const state=current;
  if(state.pending)return state.pending;
  if(state.checkedAt!==null&&at>=state.checkedAt&&at-state.checkedAt<ttlMs)return;
  // An expired success cannot be reused if this refresh fails.
  state.checkedAt=null;
  const pending=Promise.resolve().then(check).then(()=>{if(current===state&&fingerprint()===key)state.checkedAt=now();});
  state.pending=pending;
  try{await pending;}finally{if(state.pending===pending)state.pending=undefined;}
 };
}
