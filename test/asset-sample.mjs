// A small, synthetic PNG for the test suite only.
import {crc32,deflateSync} from 'node:zlib';
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;};
export function png(n,width=500+n){
  const chunk=(tag,body)=>{const data=Buffer.concat([Buffer.from(tag),body]);return Buffer.concat([u32(body.length),data,u32(crc32(data))]);};
  const w=width,h=128;
  const pixels=Buffer.alloc(h*(1+w*4));
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=y*(1+w*4)+x*4+1;
    pixels[i]=n*15;pixels[i+1]=130;pixels[i+2]=230;pixels[i+3]=x>9?255:0;
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',Buffer.concat([u32(w),u32(h),Buffer.from([8,6,0,0,0])])),
    chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
}
