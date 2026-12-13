// Watch-out M1 round 1: read-only preflight inspection on the production machine.
// Zero writes, zero service interruption. Output: one JSON row per step, no secrets/paths/SIDs.
import {existsSync,readFileSync,statSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {CHANGED,DIARY_FOLDER,LISTEN_PORT,MCP_EXPECTED,P,P2,PINNED_NODE,
 emit,fileSha,need,packageDiff,plain,portFree,preflight,regularFile,rows,run,short,value} from './w1-common.mjs';

const REPO=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','..','..');

async function main(){
 const a=process.argv.slice(2);
 need(a.length===4&&a[0]==='--mode'&&a[1]==='inspect'&&a[2]==='--git','args','usage: --mode inspect --git <git.exe>');
 need(process.platform==='win32'&&process.version==='v24.14.1'&&fileSha(process.execPath)===PINNED_NODE&&plain(process.execPath),'args','pinned_node_required');
 const G=a[3];need(plain(G)&&existsSync(G)&&statSync(G).isFile(),'args','git_path_required');
 const node=process.execPath;

 // 1. Live scheduled task, Core release, MCP candidate, maintenance copy.
 const f=preflight({G,REPO,step:'step1'});
 const {ACTIVE,liveServer,home,notesDir,login,OUT,stateMcp,HEAD,TOOLS,MT}=f;
 emit('step1',true,{active:ACTIVE,state:'Running',live_manifest:short(login.manifest_sha256),live_server:liveServer,tools:path.basename(TOOLS),head:short(HEAD)});

 // 2. Core package diff and six-file MCP candidate construction in memory (zero disk write).
 const changed=await packageDiff({REPO,G,S:HEAD,login,step:'step2'});
 need(JSON.stringify(changed)===JSON.stringify([...CHANGED].sort()),'step2','package_diff:'+changed.join(','));
 const candMod=await import(pathToFileURL(path.join(REPO,'tools','i_remote_mcp','chatgpt_candidate.mjs')).href);
 const built=candMod.constructCandidateSources(candMod.readCandidateInputs());
 need(built.manifest.changed_files===5&&built.manifest.files.length===6,'step2','candidate_manifest');
 for(const x of built.manifest.files)need(MCP_EXPECTED[x.path]===short(x.result_sha256),'step2','candidate_hash:'+x.path+':'+short(x.result_sha256));
 const gen=path.join(MT,'generate-package-switch-evidence.mjs');
 const pvRes=run(node,[gen,'old-task','--task',ACTIVE,'--preview'],{step:'step2'});
 const pv=rows(pvRes.stdout).pop();need(pvRes.code===0&&pv?.oldTaskStopped===false,'step2','old_task_preview:'+(pv?.code??pvRes.code));
 emit('step2',true,{core_changed:changed.map(n=>path.basename(n)),candidate_server:MCP_EXPECTED['i_remote_mcp/server.mjs'],candidate_oauth:MCP_EXPECTED['i_remote_mcp/oauth.mjs'],old_task_preview:'ok'});

 // 3. Feishu notes mirror, tutor config, life-digest, private outline staging, disk space, and port 47866.
 const notesMod=await import(pathToFileURL(path.join(REPO,'tools','i_remote_mcp','notes_tools.mjs')).href);
 const idx=notesMod.loadNotesIndex(notesDir);
 need(idx.docs.length>0,'step3','notes_index_empty');
 const tutorCfgPath=path.join(home,'feishu-tutor-tool','config.json');
 const tutorPresent=regularFile(tutorCfgPath);
 const ldVbs=path.join(home,'life-digest','life-digest.vbs');
 let ldStatus='absent';
 if(regularFile(ldVbs)){
  const ldCfg=path.join(home,'life-digest','config','generator.json');
  if(regularFile(ldCfg)){
   const cfg=JSON.parse(readFileSync(ldCfg,'utf8').replace(/^\uFEFF/,''));
   const lock=path.join(path.resolve(cfg.digest_dir),'work','run.lock');
   ldStatus=existsSync(lock)?'busy':'ready';
  }else ldStatus='config_missing';
 }
 const watchoutOutline=regularFile(path.join(home,'watchout','outline.json'));
 const downloadsOutline=regularFile(path.join(home,'Downloads','一日大纲-Watchout.json'));
 const tailscaleExe=existsSync('C:\\Program Files\\Tailscale\\tailscale.exe');
 const freeGb=value("$d=(Get-Item -LiteralPath $q.out).PSDrive.Name;[math]::Round((Get-PSDrive -Name $d).Free/1GB,1)",{out:OUT},'step3');
 need(typeof freeGb==='number'&&freeGb>=2,'step3','low_disk_gb:'+freeGb);
 const hrListening=!(await portFree(LISTEN_PORT));
 need(hrListening,'step3','heart_rate_listener_not_up');
 emit('step3',true,{
  notes_docs:idx.docs.length,
  diary_folder_present:idx.folders.some(x=>x.name===DIARY_FOLDER),
  feishu_tutor_config:tutorPresent,
  life_digest:ldStatus,
  watchout_json_existing:existsSync(path.join(stateMcp,'watchout.json')),
  notes_diary_json_existing:existsSync(path.join(stateMcp,'notes_diary.json')),
  outline_in_watchout:watchoutOutline,
  outline_in_downloads:downloadsOutline,
  tailscale_cli:tailscaleExe,
  free_gb:freeGb,
  heart_rate_listener:'up',
 });
 emit('done',true,{ready_to_deploy:true,from:ACTIVE,to_pkg:P,to_final:P2});
}
main().catch(e=>{emit(e.step??'unexpected',false,e.detail??String(e.message).slice(0,300));process.exitCode=1;});
