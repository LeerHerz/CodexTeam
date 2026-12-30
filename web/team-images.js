// New images remain in the open form until the owner submits the task.
const MiB=1024*1024, maxBytes=2*MiB, maxTotal=6*MiB, maxCount=4, maxEdge=2400;
const allowed=['image/png','image/jpeg','image/webp','image/bmp','image/gif'];
const source=file=>{
  if(!['image/png','image/jpeg'].includes(file?.mimeType)||!file.data)throw Error('图片格式不受支持');
  return 'data:'+file.mimeType+';base64,'+file.data;
};
async function encode(file) {
  if(!allowed.includes(file.type))throw Error('请添加 PNG、JPEG、WebP、BMP 或 GIF 图片。');
  if(file.size>32*MiB)throw Error('原图不能超过 32 MB，请先裁剪或缩小图片。');
  let bitmap;
  try{bitmap=await createImageBitmap(file);}
  catch{throw Error('无法读取这张图片，请复制清晰的截图或选择其他图片。');}
  const canvas=document.createElement('canvas');
  const encodeBlob=(type,quality)=>new Promise(resolve=>canvas.toBlob(resolve,type,quality));
  try{
    const {width,height}=bitmap;
    if(!width||!height||width*height>64e6)throw Error('图片尺寸过大，请先裁剪后再试。');
    let scale=Math.min(1,maxEdge/Math.max(width,height)),jpeg=file.type==='image/jpeg';
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    for(let i=0;i<8;i++){
      canvas.width=Math.max(1,Math.round(width*scale));
      canvas.height=Math.max(1,Math.round(height*scale));
      ctx.imageSmoothingQuality='high';
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
      let blob=await encodeBlob(jpeg?'image/jpeg':'image/png',.91);
      if(!blob)break;
      if(i===0&&!jpeg&&blob.size>maxBytes){
        // Prefer a high-resolution JPEG for opaque photos. Keep transparency in PNGs.
        const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
        jpeg=true;
        for(let p=3;p<pixels.length;p+=4)if(pixels[p]!==255){jpeg=false;break;}
        if(jpeg)blob=await encodeBlob('image/jpeg',.91);
      }
      if(!blob)break;
      if(blob.size<=maxBytes){
        const bytes=new Uint8Array(await blob.arrayBuffer());
        const hash=await crypto.subtle.digest('SHA-256',bytes);
        const digest=Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
        const data=await new Promise((resolve,reject)=>{
          const reader=new FileReader();
          reader.onload=()=>resolve(reader.result.split(',')[1]);
          reader.onerror=()=>reject(Error('读取图片失败，请重试。'));
          reader.readAsDataURL(blob);
        });
        return {width:canvas.width,height:canvas.height,size:blob.size,digest,mimeType:blob.type,data};
      }
      scale*=Math.min(.86,Math.sqrt(maxBytes/blob.size)*.98);
    }
    throw Error('图片压缩后仍超过 2 MB，请先裁剪后再试。');
  }finally{bitmap.close();canvas.width=canvas.height=0;}
}

function showImage({e,btn,group},load,n){
  const viewer=e('dialog','detailViewer');
  viewer.setAttribute('aria-label','查看图片 '+n);
  const status=e('span','','正在读取图片…');
  const screen=e('div','detailScreen');
  const image=e('img');image.alt='详情图片 '+n;
  const zoom=btn('放大',()=>{
    const large=screen.classList.toggle('zoomed');
    zoom.textContent=large?'适应窗口':'放大';
    screen.scrollTo(0,0);
  });
  zoom.disabled=true;
  const close=btn('关闭图片',()=>viewer.close(),'plain','close');
  viewer.append(group('detailViewerBar',status,zoom,close),screen);
  viewer.onclose=()=>viewer.remove();
  viewer.onclick=ev=>{if(ev.target===viewer)viewer.close();};
  document.body.append(viewer);
  viewer.showModal();
  load().then(async url=>{
    if(!viewer.open)return;
    image.src=url;await image.decode();
    screen.append(image);
    status.textContent='图片 '+n+' · '+image.naturalWidth+' × '+image.naturalHeight;
    zoom.disabled=false;
  }).catch(err=>status.textContent=err.message||'图片读取失败，请关闭后重试。');
}

export function detailImages(ui,id,items,remove) {
  if(!items?.length)return null;
  const {e,btn,group,call}=ui;
  const strip=e('div','detailImages');
  for(const [index,item] of items.entries()){
    const n=index+1,label='查看图片 '+n;
    const frame=e('div','detailFrame');
    const placeholder=e('span','','图片 '+n);
    let reading;
    // Share an in-flight thumbnail read with the viewer. Do not retain other tasks' images.
    const load=()=>reading??=(item.data?Promise.resolve(item):call('detailImage',{id,digest:item.digest},true))
      .then(source).then(url=>{
        const image=e('img');image.alt='详情图片 '+n;image.src=url;
        thumb.replaceChildren(image);thumb.title=label;
        return url;
      }).catch(err=>{reading=null;placeholder.textContent='点击重试';thumb.title=err.message;throw err;});
    const thumb=btn('',()=>showImage(ui,load,n),'detailThumb');
    thumb.setAttribute('aria-label',label);
    thumb.append(placeholder);frame.append(thumb);
    if(remove){
      const drop=btn('',()=>remove(index),'detailRemove','close');
      drop.title='移除图片 '+n;drop.setAttribute('aria-label',drop.title);
      frame.append(drop);
    }
    if(item.data)load().catch(()=>{});
    else {
      const observer=new IntersectionObserver(([entry])=>{
        if(!thumb.isConnected||entry.isIntersecting){
          observer.disconnect();
          if(thumb.isConnected)load().catch(()=>{});
        }
      });
      observer.observe(thumb);
    }
    strip.append(frame);
  }
  return strip;
}

export function detailEditor(ui,task,textarea,ok){
  const {e,group,btn}=ui;
  const images=[...(task?.images||[])];
  const picker=e('input');picker.type='file';picker.name='detailFiles';picker.multiple=true;
  picker.accept=allowed.join(',');picker.hidden=true;
  const add=btn('添加图片',()=>picker.click(),'link','gallery');
  const label=e('label','','详情描述（选填）');
  textarea.id='detailText';label.htmlFor=textarea.id;
  const count=e('small'),tray=e('div','detailTray');
  const status=e('small','detailImageStatus');status.setAttribute('role','status');
  const notice=e('small','detailImageInfo','图片随任务发送，参与人可在修订历史中查看。');
  const box=group('detailEditor',group('detailLabel',label,count,add),textarea,picker,tray,status,notice);
  let pending=0,queue=Promise.resolve();
  const render=()=>{
    notice.hidden=tray.hidden=!images.length;
    count.textContent=images.length?images.length+' / '+maxCount:'';
    add.disabled=images.length>=maxCount;
    const strip=detailImages(ui,task?.id,images,index=>{
      images.splice(index,1);status.textContent='';render();textarea.focus({preventScroll:true});
    });
    tray.replaceChildren(...(strip?[strip]:[]));
  };
  function append(files){
    if(!files.length||ok.form?.getAttribute('aria-busy')==='true')return;
    ok.disabled=true;pending++;
    queue=queue.then(async()=>{
      if(!box.isConnected)return;
      if(images.length+files.length>maxCount)throw Error('详情最多可附 4 张图片，请减少数量后重试。');
      status.classList.remove('invalid');status.textContent='正在处理图片…';
      const additions=[];
      for(const file of files){
        if(!box.isConnected)return;
        const item=await encode(file);
        if([...images,...additions].some(x=>x.digest===item.digest))throw Error('图片已添加，请勿重复粘贴。');
        additions.push(item);
      }
      if([...images,...additions].reduce((sum,x)=>sum+x.size,0)>maxTotal)
        throw Error('图片合计不能超过 6 MB，请减少图片或缩小尺寸。');
      images.push(...additions);status.textContent='';render();
    }).catch(err=>{
      status.classList.add('invalid');status.textContent=err.message||'图片处理失败，请重新选择。';
    }).finally(()=>{if(--pending===0)ok.disabled=false;});
  }
  picker.onchange=()=>{append([...picker.files]);picker.value='';};
  textarea.addEventListener('paste',ev=>{
    const files=[...(ev.clipboardData?.files||[])].filter(f=>f.type.startsWith('image/'));
    if(!files.length)return;
    ev.preventDefault();append(files);
  });
  render();
  return {box,serialize:()=>images.map(({data,mimeType,digest})=>data?{mimeType,data}:{digest})};
}
