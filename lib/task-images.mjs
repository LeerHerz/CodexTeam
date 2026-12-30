// Task bytes live separately from small metadata. A reference is scoped to
// its task, so knowing the digest is never enough to fetch another task's file.
import {inspectDetailImage,validateDetailImages} from './detail-image.mjs';
import {requireState as must} from './board.mjs';

const key=(id,digest)=>'task-image:'+id+':'+digest;
const identical=(a,b)=>a.digest===b.digest&&a.size===b.size&&a.mimeType===b.mimeType&&
  a.width===b.width&&a.height===b.height;
const matches=(list,digest)=>list?.find(item=>item.digest===digest);
function permitted(task,digest,self){
  must(task&&typeof digest==='string'&&/^[a-f0-9]{64}$/.test(digest),'任务或详情图片编号无效');
  const current=matches(task.images,digest);
  if(current)return current;
  for(const entry of task.revisions||[]){
    if(![task.owner,entry.worker,entry.reviewer].includes(self))continue;
    const image=matches(entry.images,digest);
    if(image)return image;
  }
  must(false,'该版本没有可访问的详情图片');
}
function checked(meta,file){
  must(file&&identical(meta,inspectDetailImage(file)),'详情图片与任务版本不一致，请重新同步');
  return {mimeType:meta.mimeType,data:file.data};
}

// A new image starts at the desktop as {mimeType, data}; an existing one
// can only be carried forward from the edition that is being revised.
export function enqueueWithImages(agent,action,args){
  if(args.images===undefined)return agent.enqueue(action,args);
  must(Array.isArray(args.images)&&args.images.length<=4,'每条任务最多添加 4 张详情图片');
  const current=action==='revise'?agent.snapshot().find(t=>t.id===args.id):null;
  if(!args.images.length&&!current?.images?.length){
    // Keep an unchanged RC2 edit semantically identical; [] only means that
    // previously attached images were explicitly removed.
    const {images,...rest}=args;
    return agent.enqueue(action,rest);
  }
  if(args.images.length&&agent.connected)must(agent.supportsDetailImages,'团队主机版本过低，请升级后再派发图片');
  const uploads=new Map();
  const images=validateDetailImages(args.images.map(item=>{
    if(item?.data!==undefined){
      const meta=inspectDetailImage(item);
      uploads.set(meta.digest,item.data);
      return meta;
    }
    const meta=matches(current?.images,item?.digest);
    must(meta,'只能保留当前版本中的详情图片');
    return meta;
  }));
  return agent.db.tx(()=>{
    const cmd=agent.enqueue(action,{...args,images});
    for(const [digest,data] of uploads)agent.db.set(key(cmd.id,digest),data);
    return cmd;
  });
}
export function imagePayload(store,cmd){
  const files=[];
  for(const {digest,mimeType} of cmd.spec?.images||[]){
    const data=store.get(key(cmd.id,digest));
    if(data)files.push({mimeType,data});
  }
  return files;
}

// Called inside the hub's task write transaction. No orphaned upload can be
// published on a stale edit. Previously stored bytes cannot cross task IDs.
export function saveImages(store,cmd,files=[],previous){
  const images=cmd.spec.images||[];
  must(Array.isArray(files)&&files.length<=images.length,'上传的详情图片与任务不符');
  const known=new Set();
  for(const file of files){
    const info=inspectDetailImage(file),meta=matches(images,info.digest);
    must(meta&&identical(info,meta)&&!known.has(info.digest),'图片与任务所列版本不一致');
    known.add(info.digest);
    store.set(key(cmd.id,info.digest),file.data);
  }
  for(const meta of images){
    if(known.has(meta.digest))continue;
    const prior=matches(previous?.images,meta.digest);
    must(prior&&identical(prior,meta)&&store.get(key(cmd.id,meta.digest)),'缺少本任务的详情图片，请重新添加');
  }
}
export function readImage(store,task,digest,self){
  const meta=permitted(task,digest,self);
  const data=store.get(key(task.id,meta.digest));
  must(data,'图片原件缺失，请联系任务发起人');
  return {mimeType:meta.mimeType,data};
}
export async function fetchDetailImage(agent,id,digest){
  const task=agent.snapshot().find(t=>t.id===id);
  const meta=permitted(task,digest,agent.self);
  if(task.owner===agent.self&&task.pending==='create'){
    return checked(meta,readImage(agent.db,task,digest,agent.self));
  }
  // Ask the hub on each read to re-check device revocation and membership.
  const file=await agent.request('detailImage',{id,digest});
  return checked(meta,file);
}
