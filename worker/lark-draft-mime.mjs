const sender='info-fespang@mbpro-event.org';
const textEncoder=new TextEncoder();
function asBase64(bytes) {
  let binary='';
  for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(binary);
}
const encodeText=s=>asBase64(textEncoder.encode(s));
const fold=s=>s.match(/.{1,76}/g)?.join('\r\n')??'';
const pngSignature=[137,80,78,71,13,10,26,10];
export function makeNotificationMime({jobId,type,mail}={}){
  if(!/^[a-f0-9]{32}$/.test(jobId??'')||!/^N0[1-4]$/.test(type??'')||!mail)throw Error('invalid-job');
  if(mail.from?.email!==sender||mail.from?.name!=='Informasi FESPANG')throw Error('invalid-sender');
  if(typeof mail.to!=='string'||mail.to.length>254||! /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$/.test(mail.to))throw Error('invalid-recipient');
  if(typeof mail.subject!=='string'||/[\x00-\x1f\x7f]/.test(mail.subject)||mail.subject.length>220||typeof mail.text!=='string'||mail.text.length>20000||typeof mail.html!=='string'||mail.html.length>80000)throw Error('invalid-message');
  const files=mail.attachments??[];
  if(!Array.isArray(files)||files.length!==(type==='N04'?2:0))throw Error('invalid-attachments');
  if(files.length){
    for(let i=0;i<2;i++){
      const {filename,content}=files[i];
      if(!(i===0?/^Kartu-FSP-[A-Z0-9-]+\.png$/:/^Voucher-FSP-[A-Z0-9-]+\.png$/).test(filename)||
        !(content instanceof Uint8Array)||content.length>5*1024*1024||!pngSignature.every((v,j)=>content[j]===v))throw Error('invalid-png');
    }
  }
  const mixed='fespang-mixed-'+jobId,alt='fespang-alt-'+jobId;
  const lines=['From: Informasi FESPANG <'+sender+'>','To: '+mail.to,'Subject: =?UTF-8?B?'+encodeText(mail.subject)+'?=',
    'Date: '+new Date().toUTCString(),'Message-ID: <fespang-'+jobId+'@mbpro-event.org>','MIME-Version: 1.0'];
  if(files.length)lines.push('Content-Type: multipart/mixed; boundary="'+mixed+'"','','--'+mixed);
  lines.push('Content-Type: multipart/alternative; boundary="'+alt+'"','','--'+alt,'Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',fold(encodeText(mail.text)),'','--'+alt,'Content-Type: text/html; charset=UTF-8','Content-Transfer-Encoding: base64','',fold(encodeText(mail.html)),'','--'+alt+'--');
  for(const {filename,content} of files)lines.push('--'+mixed,'Content-Type: application/octet-stream; name="'+filename+'"','Content-Disposition: attachment; filename="'+filename+'"','Content-Transfer-Encoding: base64','',fold(asBase64(content)),'');
  if(files.length)lines.push('--'+mixed+'--');
  return encodeText(lines.join('\r\n')+'\r\n').replace(/\+/g,'-').replace(/\//g,'_');
}
