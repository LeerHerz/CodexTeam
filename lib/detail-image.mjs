// Task screenshots are re-encoded by the editor. Do not trust a sender's MIME
// type, dimensions or digest, and never put image bytes in the task metadata.
import {createHash} from 'node:crypto';
import {crc32,inflateSync} from 'node:zlib';

const MiB=1024*1024, maxBytes=2*MiB;
const pngSignature=Buffer.from('89504e470d0a1a0a','hex');
function must(ok,message='图片格式错误或内容不完整，请重新粘贴截图'){
  if(!ok)throw Object.assign(new Error(message),{code:'CONFLICT'});
}
function dimensions(width,height){
  must([width,height].every(x=>Number.isSafeInteger(x)&&x>0&&x<=2400),'详情图片的宽高须为 1–2400 像素');
}
function type(mimeType){
  must(mimeType==='image/png'||mimeType==='image/jpeg','详情图片只支持 PNG 或 JPEG');
}

// Check the PNG chunk order, checksums and complete scanlines. Limit inflation
// to exactly the expected size of this non-interlaced image.
function pngSize(b){
  must(b.length>=57 && b.subarray(0,8).equals(pngSignature));
  const width=b.readUInt32BE(16),height=b.readUInt32BE(20);
  const depth=b[24],color=b[25],channels=({0:1,2:3,3:1,4:2,6:4})[color];
  dimensions(width,height);
  must(channels && (color===3?[1,2,4,8]:color===0?[1,2,4,8,16]:[8,16]).includes(depth));
  must(!b[26]&&!b[27]&&!b[28],'请粘贴普通非交错 PNG 截图');
  const parts=[];
  let palette=false,done=false,chunks=0;
  for(let offset=8;offset<b.length;){
    must(++chunks<=4096 && offset+12<=b.length);
    const length=b.readUInt32BE(offset),name=b.toString('latin1',offset+4,offset+8);
    const start=offset+8,end=start+length;
    must(end+4<=b.length && /^[a-zA-Z]{2}[A-Z][a-zA-Z]$/.test(name));
    must(crc32(b.subarray(offset+4,end))===b.readUInt32BE(end));
    if(offset===8)must(name==='IHDR'&&length===13);
    else if(name==='PLTE'){
      must(!palette&&!parts.length&&color!==0&&color!==4&&length>0&&length%3===0&&length<=768);
      if(color===3)must(length/3<=2**depth);
      palette=true;
    }else if(name==='IDAT'){
      must(!done&&(color!==3||palette));
      parts.push(b.subarray(start,end));
    }else if(name==='IEND'){
      must(!length&&end+4===b.length&&parts.length);
      const stride=1+Math.ceil(width*channels*depth/8),expected=stride*height;
      const data=Buffer.concat(parts);
      const {buffer,engine}=inflateSync(data,{info:true,maxOutputLength:expected});
      must(buffer.length===expected&&engine.bytesWritten===data.length);
      for(let i=0;i<expected;i+=stride)must(buffer[i]<=4);
      return {width,height};
    }else{
      must(/^[a-z]/.test(name)&&!['acTL','fcTL','fdAT'].includes(name));
      if(parts.length)done=true;
    }
    offset=end+4;
  }
  must(false);
}

// JPEG structural checks only. Walk segment lengths and entropy boundaries
// instead of searching arbitrary bytes (e.g. embedded thumbnails) for a SOF.
function jpegSize(b){
  must(b.length>=4&&b.readUInt16BE(0)===0xffd8);
  let i=2,width,height,components,quant=false,huffman=false,scans=0;
  while(i<b.length){
    must(b[i++]===0xff);
    while(b[i]===0xff)i++;
    const marker=b[i++];
    if(marker===0xd9){
      must(scans>0&&i===b.length);
      return {width,height};
    }
    must(i+2<=b.length);
    const len=b.readUInt16BE(i),end=i+len;
    must(len>=2&&end<=b.length);
    if(marker===0xc0||marker===0xc1||marker===0xc2){
      must(!width&&len>=11&&b[i+2]===8);
      height=b.readUInt16BE(i+3);width=b.readUInt16BE(i+5);
      dimensions(width,height);
      components=b[i+7];
      must(components>=1&&components<=4&&len===8+3*components);
    }else if(marker===0xdb){
      must(len>=67);quant=true;
    }else if(marker===0xc4){
      must(len>=20);huffman=true;
    }else if(marker===0xda){
      const count=b[i+2];
      must(quant&&huffman&&count>=1&&count<=components&&len===6+2*count&&++scans<=256);
      i=end;
      while(i<b.length){
        if(b[i]!==0xff){i++;continue;}
        const code=b[i+1];
        if(code===0||(code>=0xd0&&code<=0xd7)){i+=2;continue;}
        break;
      }
      must(i>end);
      continue;
    }else must(marker===0xfe||(marker>=0xe0&&marker<=0xef)||(marker===0xdd&&len===4));
    i=end;
  }
  must(false);
}

export function inspectDetailImage(input){
  const {mimeType,data}=input||{};
  type(mimeType);
  must(typeof data==='string'&&data.length&&data.length<=4*Math.ceil(maxBytes/3),'每张详情图片需要有内容且不能超过 2 MiB');
  const bytes=Buffer.from(data,'base64');
  must(bytes.length<=maxBytes&&bytes.toString('base64')===data,'详情图片编码错误或超过 2 MiB');
  let size;
  try{size=mimeType==='image/png'?pngSize(bytes):jpegSize(bytes);}
  catch(e){if(e.code==='CONFLICT')throw e;must(false);}
  return {digest:createHash('sha256').update(bytes).digest('hex'),...size,mimeType,size:bytes.length};
}

export function validateDetailImages(list=[]){
  must(Array.isArray(list)&&list.length<=4,'每条任务最多添加 4 张详情图片');
  const seen=new Set(),clean=[];
  let total=0;
  for(const entry of list){
    const {digest,width,height,mimeType,size}=entry||{};
    must(typeof digest==='string'&&/^[a-f0-9]{64}$/.test(digest),'详情图片摘要无效');
    must(!seen.has(digest),'请勿重复添加同一张详情图片');
    seen.add(digest);
    dimensions(width,height);type(mimeType);
    must(Number.isSafeInteger(size)&&size>0&&size<=maxBytes,'每张详情图片需要有内容且不能超过 2 MiB');
    total+=size;
    must(total<=6*MiB,'详情图片合计不能超过 6 MiB');
    clean.push({digest,width,height,mimeType,size});
  }
  return clean;
}
