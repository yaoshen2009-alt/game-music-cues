"use strict";

// Parse quoted CSV, escaped quotes, empty fields and CRLF, including game logs
// exported by Excel. Never interpret a cell as a formula or as executable code.
function parseCSV(input) {
  const rows=[];
  let row=[],field="",quoted=false,closed=false;
  const endField=()=>{row.push(field);field="";closed=false;};
  const endRow=()=>{endField();if(row.some(s=>s.trim()))rows.push(row);row=[];};
  const s=input.replace(/^\uFEFF/,"");
  for(let i=0;i<s.length;i++) {
    const ch=s[i];
    if(quoted){
      if(ch==='"'&&s[i+1]==='"'){field+='"';i++;}
      else if(ch==='"'){quoted=false;closed=true;}
      else field+=ch;
    }else if(ch===",")endField();
    else if(ch==="\r"||ch==="\n"){if(ch==="\r"&&s[i+1]==="\n")i++;endRow();}
    else if(closed)throw Error("CSV 引号后的内容无效。");
    else if(ch==='"'){if(field)throw Error("CSV 引号位置无效。");quoted=true;}
    else field+=ch;
  }
  if(quoted)throw Error("CSV 引号未闭合。");
  endRow();
  return rows;
}
function readTakeCSV(text,duration,name) {
  const [header,...rows]=parseCSV(text);
  if(!header) throw Error("CSV 为空。");
  const cols=header.map(v=>v.trim().toLowerCase());
  const timeCols=["time_ms","time_s","at"].filter(v=>cols.includes(v));
  if(timeCols.length!==1 || !cols.includes("event")||new Set(cols).size!==cols.length) throw Error("CSV 表头需要 event 和一个时间列 time_ms（毫秒）或 time_s/at（秒）。");
  const id=cols.indexOf("event"),time=cols.indexOf(timeCols[0]),divisor=timeCols[0]==="time_ms"?1000:1;
  if(rows.length>5000) throw Error("每次回放最多 5000 个事件，请选取更短的一段遭遇。");
  const events=rows.map((row,i)=>{
    if(row.length!==cols.length||!row[time].trim()||!Number.isFinite(Number(row[time]))||Number(row[time])<0||!row[id].trim()) throw Error("CSV 第 "+(i+2)+" 行的时间或事件缺失。");
    return {at:Number(row[time])/divisor,event:row[id].trim()};
  });
  if(duration===undefined) duration=events.reduce((latest,e)=>Math.max(latest,e.at),0)+4;
  return {name,duration,events};
}
module.exports={readTakeCSV};
