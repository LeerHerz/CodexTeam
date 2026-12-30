// An explicit local archive. Never enumerate Codex history, user profiles or
// anything outside the directory selected by the owner in the desktop app.
import {readFileSync,writeFileSync,mkdirSync,existsSync,lstatSync,realpathSync,readdirSync} from 'node:fs';
import {join,relative,resolve,isAbsolute,sep,basename,extname,parse} from 'node:path';
import {requireState as must,sharedText} from './board.mjs';
import {windowsHelper,sum,hex64} from './transport.mjs';
import {checkPayload,requestNumber} from './grants.mjs';

const original=/\.(png|jpe?g|bmp|gif)$/i;
const maxFile=12*1024*1024;
const safePath=path=>path && !path.includes(':')&&!path.startsWith('/') && !path.split(/[\\/]/).some(s=>!s||s.startsWith('.')||
   /^(?:node_modules|credentials|private|secrets|session|config\.toml|auth\.json|passwords|\.git)$/i.test(s));
function inside(base,path) {
  const part=relative(base,path);
  return part!==''&&!isAbsolute(part)&&part!=='..'&&!part.startsWith('..'+sep);
}
function approvedPath(base,rel,limit=maxFile) {
  must(safePath(rel),'请仅选择已授权素材目录中的普通文件');
  const path=resolve(base,rel);
  must(inside(base,path),'文件超出授权目录');
  let s=base;
  for(const name of relative(base,path).split(sep)){
    s=join(s,name);
    must(!lstatSync(s).isSymbolicLink(),'不能跟随链接读取其他目录');
  }
  const stat=lstatSync(path);
  must(stat.isFile()&&stat.nlink===1&&stat.size<=limit&&stat.size>0&&inside(base,realpathSync(path)),'请确认文件大小、来源及可访问范围');
  return path;
}
function folder(value,home) {
  must(typeof value==='string' && isAbsolute(value) && !value.startsWith('\\\\') && existsSync(value),'请指定本人有权分享的本地素材专用目录');
  const path=realpathSync(value);
  must(lstatSync(path).isDirectory()&&!lstatSync(value).isSymbolicLink()&&path!==parse(path).root&&
    !path.split(sep).some(s=>s.startsWith('.')||/^(?:AppData|Windows|ProgramData|node_modules)$/i.test(s))&&
    path!==process.env.USERPROFILE&&path!==home&&!inside(home,path)&&!inside(path,home),'请选择独立素材子目录，不能使用系统、个人资料或程序数据目录');
  return path;
}
const pictureScript=String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
$n=[Console]::In.ReadLine()
$src=[IO.MemoryStream]::new([Convert]::FromBase64String([Console]::In.ReadLine()))
$img=[Drawing.Image]::FromStream($src,$true,$true)
try{
 if($img.Width*$img.Height -gt 48000000){throw 'oversize'}
 $scale=[Math]::Min([double]1,360.0/[Math]::Max($img.Width,$img.Height))
 $w=[Math]::Max(1,[int]($scale*$img.Width))
 $h=[Math]::Max(1,[int]($scale*$img.Height))
 $bmp=[Drawing.Bitmap]::new([Math]::Max(60,$w),($h+25))
 $g=[Drawing.Graphics]::FromImage($bmp)
 $g.InterpolationMode=[Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
 $g.Clear([Drawing.Color]::FromArgb(242,246,247))
 $g.DrawImage($img,0,0,$w,$h)
 $g.FillRectangle([Drawing.Brushes]::MidnightBlue,0,$h,$bmp.Width,25)
 $font=[Drawing.Font]::new('Arial',10,[Drawing.FontStyle]::Bold)
 $g.DrawString(('#'+$n),$font,[Drawing.Brushes]::White,6,($h+3))
 $mem=[IO.MemoryStream]::new()
 $bmp.Save($mem,[Drawing.Imaging.ImageFormat]::Png)
 $alpha=[Drawing.Image]::IsAlphaPixelFormat($img.PixelFormat)
 $format=foreach($type in 'Png','Jpeg','Bmp','Gif'){if($img.RawFormat.Guid -eq [Drawing.Imaging.ImageFormat]::$type.Guid){$type}}
 if(!$format){throw 'unsupported image'}
 [Console]::WriteLine(('{0},{1},{2},{3}' -f $img.Width,$img.Height,$alpha,$format))
 [Console]::WriteLine([Convert]::ToBase64String($mem.ToArray()))
 $mem.Dispose();$g.Dispose();$font.Dispose();$bmp.Dispose()
}finally{$img.Dispose();$src.Dispose()}`;
export async function thumbnail(raw,number) {
  const [dimensions,b64]=(await windowsHelper(pictureScript,String(number).padStart(2,'0')+'\n'+raw.toString('base64')+'\n')).trim().split(/\r?\n/);
  const [width,height,alpha,format]=dimensions.split(',');
  must(+width>0&&+height>0&&b64,'无法制作预览');
  return {bytes:Buffer.from(b64,'base64'),width:+width,height:+height,alpha:alpha==='True',format:format.toLowerCase()};
}
export async function inspectOriginal(raw,number,name) {
  const {width,height,alpha,format}=await thumbnail(raw,number);
  must(extname(name).toLowerCase().replace(/^\.jpg$/,'.jpeg')==='.'+format,'原图文件扩展名与实际格式不一致');
  return {width,height,alpha,format};
}
export class PersonalVault {
  constructor(store) {
    this.store=store;this.base=join(store.dir,'archive');
    mkdirSync(this.base,{recursive:true});
    this.records=store.get('art',[]);
    this.binding=store.get('binding');
  }
  state() {
    return {folder:this.binding?.folder||'',archive:!!this.binding?.archive,history:!!this.binding?.history,
      records:this.records.filter(r=>r.folder===this.binding?.folder).map(({number,label,status,master,missing,archived,active,reason,origin,tags,source,prompt})=>({
        number,label,status,master,missing,archived,active,reason,origin,tags,hasSource:!!source,hasPrompt:!!prompt}))};
  }
  unbind() {
    this.binding=null;this.store.set('binding',null);
    this.records=this.records.map(r=>({...r,active:false}));
    this.store.set('art',this.records);
  }
  index({path,archive=false,history=false,confirmed=false}) {
    must(confirmed===true&&typeof archive==='boolean'&&typeof history==='boolean','绑定范围须由本机主人确认');
    const root=folder(path,realpathSync(this.store.dir));
    let manifest=[];
    const name='codex-team-assets.json';
    if(history&&existsSync(join(root,name))){
      let data;
      try{data=JSON.parse(readFileSync(approvedPath(root,name,1024*1024),'utf8').replace(/^\uFEFF/,''));}
      catch{must(false,'历史清单不可读，请检查文件类型和 JSON 格式');}
      must(Array.isArray(data?.items)&&data.items.length<=1000&&data.items.every(m=>typeof m?.file==='string'&&safePath(m.file))
        && new Set(data.items.map(m=>m.file)).size===data.items.length,'历史清单 items 的文件名应唯一且在绑定目录内');
      manifest=data.items;
    }
    const manifestBy=new Map(manifest.map(m=>[m.file,m]));
    const all=new Map(this.records.map(r=>[r.master,{...r,active:r.folder===root&&r.archived,missing:r.folder===root||r.missing}]));
    const pending=[],skipped=[],seen=new Set();let duplicates=0,count=0,total=0;
    function scan(dir,depth) {
      must(depth<=10,'目录过深，请缩小范围');
      for(const row of readdirSync(dir,{withFileTypes:true})){
        const target=join(dir,row.name),rel=relative(root,target).split(sep).join('/');
        must(++count<=12000,'目录条目超过 12000，请改选项目素材子目录');
        if(!safePath(rel)||row.isSymbolicLink())continue;
        if(row.isDirectory())scan(target,depth+1);
        else if(row.isFile()&&original.test(row.name))pending.push(rel);
      }
    }
    scan(root,0);
    must(pending.length<=1000,'单个目录最多索引 1000 张图片，请缩小范围');
    pending.sort((a,b)=>a.localeCompare(b,'zh-CN',{numeric:true}));
    for(const rel of pending) {
      let raw;
      try{raw=readFileSync(approvedPath(root,rel));}catch{skipped.push(basename(rel));continue;}
      total+=raw.length;must(total<=600*1024*1024,'单次整理超过 600 MB，请缩小资料范围');
      const master=sum(raw);
      if(seen.has(master)){duplicates++;continue;}
      seen.add(master);
      const old=all.get(master);
      const m=manifestBy.get(rel)||{};
      if(m.sha256)must(m.sha256===master,'历史清单校验值与本机图片不同，请核对后重试');
      const number=old?.number||all.size+1;
      const item={folder:root,rel,number,master,active:true,missing:false,archived:!!old?.archived,
        label:sharedText(m.label||basename(rel),110,'素材名'),
        status:['draft','adopted','reference'].includes(m.status)?m.status:'draft',
        tags:sharedText(m.tags||'未分组',160,'分组'),
        reason:m.reason?sharedText(m.reason,850,'原决定'):'',
        origin:m.origin?sharedText(m.origin,250,'记录出处'):'',
        prompt:m.prompt?sharedText(m.prompt,1800,'提示词'):'',source:''};
      if(m.source){
        must(/\.(psd|psb|aseprite|kra|blend)$/i.test(m.source),'只能关联已授权的素材源文件');
        item.source=m.source;
        try{item.sourceHash=sum(readFileSync(approvedPath(root,m.source)));}catch{item.source='';}
      }
      if(archive){
        const copy=join(this.base,master);
        if(!existsSync(copy))writeFileSync(copy,raw,{flag:'wx',mode:0o600});
        must(sum(readFileSync(copy))===master,'归档校验失败');
        item.archived=true;
      }
      all.set(master,item);
    }
    for(const entry of all.values()){
      if(entry.folder===root&&!history)Object.assign(entry,{origin:'',reason:'',source:'',prompt:'',tags:'未分组',status:'draft',label:basename(entry.rel)});
    }
    this.binding={folder:root,archive,history};
    this.records=[...all.values()];
    this.store.tx(()=>{this.store.set('art',this.records);this.store.set('binding',this.binding);});
    return {indexed:seen.size,duplicates,skipped,missing:manifest.filter(x=>!pending.includes(x.file)).map(x=>basename(String(x.file)).slice(0,120)),archived:archive};
  }
  bytes(item) {
    const path=item.archived?join(this.base,item.master):approvedPath(item.folder,item.rel);
    const raw=readFileSync(path);
    must(sum(raw)===item.master,'原件已变更，未发送其他版本，请重新整理');
    return raw;
  }
  async prepare(number,scope) {
    const item=this.records.find(x=>x.number===number);
    must(this.binding && requestNumber(number)&&item?.active&&item.folder===this.binding.folder&&hex64(item.master),'该编号未授权、没有归档或原件缺失');
    let raw,ext='.txt',label=item.label;
    try{
      switch(scope){
        case 'source':{
          must(this.binding.history&&item.source,'没有已绑定的源文件');
          raw=readFileSync(approvedPath(item.folder,item.source));
          must(sum(raw)===item.sourceHash,'源文件已变更，请重新整理');
          ext=extname(item.source);break;
        }
        case 'history':{
          must(this.binding.history,'未绑定历史摘要');
          raw=Buffer.from('记录出处：'+(item.origin||'未注明')+'\n当时决定：'+(item.reason||'缺少原始决策依据')+'\n状态：'+item.status);
          break;
        }
        case 'prompt':must(this.binding.history&&item.prompt,'无获准分享的提示词');raw=Buffer.from(item.prompt);break;
        case 'original':raw=this.bytes(item);ext=extname(item.rel);break;
        case 'preview':{
          const path=join(this.base,item.master+'-'+number+'.preview.png');
          if(!item.archived||!existsSync(path)){
            const image=await thumbnail(this.bytes(item),number);
            raw=image.bytes;
            if(item.archived&&!existsSync(path))writeFileSync(path,raw,{flag:'wx'});
          }else raw=readFileSync(path);
          ext='.png';break;
        }
        default:throw Error('未知授权范围');
      }
    }catch(e){if(e.code==='CONFLICT')throw e;throw Error('未找到可读的对应原件或无法解码，请检查本机归档');}
    const data={number,label,master:item.master,digest:sum(raw),name:'CT-'+String(number).padStart(2,'0')+'-'+scope+ext,
      bytes:raw.toString('base64'),status:item.status};
    if(scope==='original'){
      data.name=sharedText(basename(item.rel),125,'原图文件名');
      data.image=await inspectOriginal(raw,number,data.name);
    }
    checkPayload(data,scope);
    return data;
  }
  async outgoing(req,numbers) {
    must(req&&Array.isArray(numbers)&&numbers.length>0&&numbers.length<=24,'请选择本次要授权的素材');
    const items=[];let total=0;
    const binding=this.binding;
    for(const n of numbers) {
      const file=await this.prepare(n,req.scope);
      total+=file.bytes.length;
      must(total<19*1024*1024,'单次授权超过约 14 MB，请分批申请');
      must(binding===this.binding,'授权目录已变化，请重新选择');
      items.push(file);
    }
    return items;
  }
}
