/**
 * Publishes only weekly-notes.json in the owner's repository.
 * A fine-grained GitHub PAT is supplied per request (not stored, logged, or returned).
 * The requesting user's GitHub identity and per-angle base text are both checked.
 */
const OWNER="fyzengiris-ops";
const OWNER_ID=246211024;
const REPO="Adaptive-student-and-parents-report";
const BRANCH="main";
const FILE="weekly-notes.json";
const PUBLIC_ORIGIN="https://adaptive-student-and-parents-report.vercel.app";
const API="https://api.github.com";
const FILE_URL=API+"/repos/"+OWNER+"/"+REPO+"/contents/"+FILE;
const ids=Array.from({length:40},(_,i)=>String(i+1)).filter(id=>!["7","32","33","34"].includes(id));
const reply=(data,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
function ghHeaders(token){return {"Accept":"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28","User-Agent":"weekly-report-review-tool",...(token?{"Authorization":"Bearer "+token}:{})};}
async function gh(path,token,init={}){
  return fetch(path,{...init,headers:{...ghHeaders(token),...(init.body?{"Content-Type":"application/json"}:{})},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(15000)});
}
function validNotes(notes){
  return notes&&typeof notes==="object"&&!Array.isArray(notes)&&Object.keys(notes).length===ids.length&&ids.every(id=>Array.isArray(notes[id])&&notes[id].length===2&&typeof notes[id][0]==="string"&&typeof notes[id][1]==="string");
}
async function readNotes(token){
  const res=await gh(FILE_URL+"?ref="+BRANCH,token);
  if(!res.ok)return {status:res.status};
  const data=await res.json();
  if(data.type!=="file"||data.encoding!=="base64"||typeof data.sha!=="string")throw new Error("INVALID_FILE");
  const notes=JSON.parse(Buffer.from(data.content,"base64").toString("utf8"));
  if(!validNotes(notes))throw new Error("INVALID_NOTES");
  return {notes,sha:data.sha};
}
function editsValid(edits){
  return Array.isArray(edits)&&edits.length>0&&edits.length<=ids.length&&new Set(edits.map(e=>e?.id)).size===edits.length&&edits.every(e=>e&&typeof e.id==="string"&&ids.includes(e.id)&&typeof e.base==="string"&&e.base.length<=20000&&typeof e.text==="string"&&e.text.trim()&&e.text.length<=20000);
}
export async function GET(){
  try{
    const file=await readNotes(null);
    if(!file.notes)return reply({error:"暂时无法从 GitHub 读取正式注释，可先查看部署版本。"},503);
    return reply({...file,source:"github"});
  }catch{return reply({error:"读取失败，请稍后重试。"},503);}
}
export async function POST(request){
  // Origin and exact repository scope; a token is never accepted as a query param.
  if(request.headers.get("origin")!==PUBLIC_ORIGIN)return reply({error:"请从正式原型页面操作。"},403);
  const auth=request.headers.get("authorization")||"";
  const match=/^Bearer (github_pat_[A-Za-z0-9_]+)$/.exec(auth);
  if(!match||match[1].length>300)return reply({error:"请使用该仓库的细粒度 GitHub 授权凭证。"},401);
  const token=match[1];
  if(!request.headers.get("content-type")?.startsWith("application/json"))return reply({error:"请求格式不正确。"},415);
  let body;
  try{const raw=await request.text();if(raw.length>1500000)return reply({error:"本批内容过长，请分批提交。"},413);body=JSON.parse(raw);}catch{return reply({error:"无法解析提交内容。"},400);}
  if(!editsValid(body?.edits))return reply({error:"请选择有效的非空角标草稿，每条最多2万字符。"},400);
  try{
    const who=await gh(API+"/user",token);
    if(!who.ok)return reply({error:who.status===401?"GitHub 授权凭证无效或过期。":"无法验证 GitHub 身份，请检查授权。"},who.status===401?401:403);
    const user=await who.json();
    if(user.id!==OWNER_ID||user.login?.toLowerCase()!==OWNER.toLowerCase())return reply({error:"仅项目所有者可以提交正式注释。"},403);
    const file=await readNotes(token);
    if(!file.notes)return reply({error:"无法读取仓库正式注释，请检查该仓库的 Contents 读写权限。"},403);
    const conflicts=[];
    for(const edit of body.edits){
      if(file.notes[edit.id][1]!==edit.base&&file.notes[edit.id][1]!==edit.text)conflicts.push({id:edit.id,title:file.notes[edit.id][0]});
    }
    if(conflicts.length)return reply({error:"正式注释已被更新，本批未提交。请先对照最新版本。",conflicts,notes:file.notes,sha:file.sha},409);
    const changed=body.edits.filter(e=>file.notes[e.id][1]!==e.text);
    if(!changed.length)return reply({ok:true,unchanged:true,notes:file.notes,sha:file.sha,message:"所有选中内容已与 GitHub 正式版相同。"});
    for(const edit of changed)file.notes[edit.id]=[file.notes[edit.id][0],edit.text];
    const content=Buffer.from(JSON.stringify(file.notes,null,2)+"\n","utf8").toString("base64");
    const markers=changed.map(e=>e.id.padStart(2,"0")).join(", ");
    const write=await gh(FILE_URL,token,{method:"PUT",body:JSON.stringify({message:"docs: update weekly report notes "+markers,content,sha:file.sha,branch:BRANCH})});
    if(write.status===409||write.status===422){
      // Never overwrite another commit or retry automatically.
      return reply({error:"GitHub 拒绝覆盖或验证未通过。草稿已保留，请刷新正式版后再试。"},409);
    }
    if(!write.ok)return reply({error:write.status===401?"GitHub 授权凭证已失效。":"GitHub 写入失败，请确认对此仓库的 Contents: Read and write 权限及分支限制。"},write.status===401?401:403);
    const result=await write.json();
    if(typeof result.commit?.sha!=="string"||typeof result.content?.sha!=="string")return reply({error:"提交结果无法确认，请先刷新正式版核对，不要重复提交。"},502);
    return reply({ok:true,notes:file.notes,sha:result.content.sha,commit:{sha:result.commit.sha,url:"https://github.com/"+OWNER+"/"+REPO+"/commit/"+result.commit.sha},updated:changed.map(e=>e.id)});
  }catch{return reply({error:"网络异常，提交结果可能未同步。草稿已保留，请先刷新正式版核对。"},503);}
}
