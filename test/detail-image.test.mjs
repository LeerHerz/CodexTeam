import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {crc32,deflateSync} from 'node:zlib';
import {inspectDetailImage,validateDetailImages} from '../lib/detail-image.mjs';
import {png} from './asset-sample.mjs';

const MiB=1024*1024;
const inspect=(bytes,mimeType='image/png')=>inspectDetailImage({mimeType,data:bytes.toString('base64')});
const reject=work=>assert.throws(work,{code:'CONFLICT',message:/[\u4e00-\u9fff]/});

// One 8 × 8 grayscale block, uniform DC and no AC coefficients.
function jpeg(){
  const marker=(code,payload)=>Buffer.from([255,code,0,payload.length+2,...payload]);
  const table=kind=>[kind,1,...Array(15).fill(0),0];
  return Buffer.concat([Buffer.from([255,216]),marker(0xdb,[0,...Array(64).fill(1)]),
    marker(0xc0,[8,0,8,0,8,1,1,0x11,0]),marker(0xc4,[...table(0),...table(16)]),
    marker(0xda,[1,1,0,0,63,0]),Buffer.from([0x3f,255,217])]);
}

test('Task images · infer dimensions, size and digest from PNG and JPEG, not supplied metadata',()=>{
  for(const [bytes,mimeType,width,height] of [[png(1,2400),'image/png',2400,128],[jpeg(),'image/jpeg',8,8]]){
    const meta=inspectDetailImage({data:bytes.toString('base64'),mimeType,width:1,height:1,size:1,digest:'fake'});
    assert.deepEqual(meta,{digest:createHash('sha256').update(bytes).digest('hex'),width,height,mimeType,size:bytes.length});
    reject(()=>inspect(bytes,mimeType==='image/png'?'image/jpeg':'image/png'));
    for(const n of [0,1,3,7,12,bytes.length-5,bytes.length-1])reject(()=>inspect(bytes.subarray(0,n),mimeType));
    reject(()=>inspect(Buffer.concat([bytes,Buffer.from('tail')]),mimeType));
  }
});

test('Task images · reject corrupt PNG CRC, bad deflate, invalid filters and inflated overrun',()=>{
  const valid=png(2,1);
  const corrupt=Buffer.from(valid);
  corrupt[45]^=1;
  reject(()=>inspect(corrupt));
  reject(()=>inspect(png(1,2401)));
  const original=Buffer.alloc(5*128);
  const wrongFilter=Buffer.from(original);wrongFilter[0]=5;
  for(const body of [Buffer.from('not zlib'),deflateSync(wrongFilter),deflateSync(Buffer.alloc(5*128+1)),deflateSync(Buffer.alloc(5))]){
    const header=Buffer.alloc(8),checksum=Buffer.alloc(4);
    header.writeUInt32BE(body.length);header.write('IDAT',4);
    checksum.writeUInt32BE(crc32(body,crc32(header.subarray(4))));
    reject(()=>inspect(Buffer.concat([valid.subarray(0,33),header,body,checksum,valid.subarray(-12)])));
  }
});

test('Task images · reject fake JPEG markers, bad segment lengths, oversize frame and missing scan',()=>{
  const image=jpeg(),offset=image.indexOf(Buffer.from([0xff,0xc0]));
  const tooTall=Buffer.from(image);tooTall.writeUInt16BE(2401,offset+5);
  const corrupt=Buffer.from(image);corrupt.writeUInt16BE(0xffff,4);
  const missingScan=Buffer.concat([image.subarray(0,-3),image.subarray(-2)]);
  for(const bytes of [tooTall,corrupt,missingScan,Buffer.from('ffd8ffe00002ffd9','hex')])
    reject(()=>inspect(bytes,'image/jpeg'));
});

test('Task images · require canonical base64 and supported format, reject payloads over 2 MiB',()=>{
  const mimeType='image/png',base64=png(3).toString('base64');
  for(const data of [null,7,'',base64+'\n',base64+'=',base64+'#','data:image/png;base64,'+base64,
    Buffer.alloc(2*MiB+1).toString('base64'),Buffer.alloc(2*MiB+10).toString('base64')])
    reject(()=>inspectDetailImage({data,mimeType}));
  reject(()=>inspectDetailImage(null));
  reject(()=>inspect(Buffer.from('<svg></svg>'),'image/svg+xml'));
});

test('Task images · clean metadata, enforce count, uniqueness, dimensions and aggregate byte budget',()=>{
  const one=inspect(png(4));
  const meta=i=>({...one,digest:String(i).repeat(64),size:2*MiB});
  assert.deepEqual(validateDetailImages(),[]);
  assert.deepEqual(validateDetailImages([]),[]);
  assert.deepEqual(validateDetailImages([{...one,data:'private',path:'private'}]),[one]);
  assert.equal(validateDetailImages([1,2,3].map(meta)).length,3);
  assert.equal(validateDetailImages([1,2,3,4].map(i=>({...meta(i),size:MiB}))).length,4);
  for(const list of [null,{},Array(1),[null],[one,one],[1,2,3,4].map(meta),[1,2,3,4,5].map(i=>({...meta(i),size:MiB}))])
    reject(()=>validateDetailImages(list));
  for(const fields of [{digest:'not-a-digest'},{height:-1},{width:2401},{height:1.5},{mimeType:'image/svg+xml'},{size:0},{size:2*MiB+1}])
    reject(()=>validateDetailImages([{...one,...fields}]));
});
