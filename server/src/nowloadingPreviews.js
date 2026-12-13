// Image bytes live only until the notification is sent, never in SQLite/public JSON.
const MAX_BYTES=160*1024;
function decodePreviews(rows) {
  if(!Array.isArray(rows))return [];
  return rows.slice(0,4).flatMap(row=>{
    if(!row||!['time','badges','mode'].includes(row.kind)||! /^(?:main|end|refine)-\d{4}\.png$/.test(row.frame)||typeof row.data!=='string'||row.data.length>Math.ceil(MAX_BYTES/3)*4||! /^[A-Za-z0-9+/]+={0,2}$/.test(row.data))return [];
    const data=Buffer.from(row.data,'base64');
    if(data.length>MAX_BYTES||data.length<4||data[0]!==255||data[1]!==216||data.at(-2)!==255||data.at(-1)!==217)return [];
    return [{kind:row.kind,frame:row.frame,recognized:row.recognized===true,data}];
  });
}
function selectPreviews(rows=[]) {
  return ['mode','time','badges'].flatMap(kind=>rows.filter(row=>row.kind===kind).slice(0,2)).slice(0,4);
}
function attachPreviews(report,images) {
  if(images.length)Object.defineProperty(report,'reviewImages',{value:images,enumerable:false});
  return report;
}
module.exports={decodePreviews,selectPreviews,attachPreviews};
