import { _electron, expect } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { resolve } from 'node:path';
import http from 'node:http';

const output=resolve('restura-recording');
mkdirSync(output,{recursive:true});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const manifest=[];writeFileSync(resolve(output,'manifest.json'),JSON.stringify(manifest));
let app,page;
const local=http.createServer(async (req,res)=>{
  const m=req.url;
  if(m==='/mcp'){
    if(req.method!=='POST'){res.writeHead(405);res.end();return;}
    let raw='';for await(const c of req)raw+=c;const msg=JSON.parse(raw);
    if(msg.id==null){res.writeHead(202);res.end();return;}
    const result=msg.method==='initialize'?{protocolVersion:msg.params?.protocolVersion??'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'Restura local demo',version:'1.0.0'}}:
      msg.method==='tools/list'?{tools:[{name:'echo',description:'Echo a synthetic message',inputSchema:{type:'object',properties:{message:{type:'string'}},required:['message']}}]}:
      msg.method==='tools/call'?{content:[{type:'text',text:'echo: '+String(msg.params?.arguments?.message??'hello')}],isError:false}:msg.method==='ping'?{}:null;
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(result===null?{jsonrpc:'2.0',id:msg.id,error:{code:-32601,message:'Method not found'}}:{jsonrpc:'2.0',id:msg.id,result}));
  }else if(m==='/v1/models') {
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({object:'list',data:[{id:'restura-demo-model',object:'model',owned_by:'local-demo'}]}));
  } else if(m==='/v1/chat/completions'){
    let data='';for await(const c of req)data+=c;
    const body=JSON.parse(data);
    if(body.stream) {
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
      const chunks=['A local ','demo model ','is connected. ','Restura is streaming ','the response.'];
      for(const c of chunks){
        res.write('data: '+JSON.stringify({id:'demo',object:'chat.completion.chunk',model:'restura-demo-model',choices:[{index:0,delta:{content:c},finish_reason:null}]})+'\n\n'); await pause(250);
      }
      res.write('data: '+JSON.stringify({id:'demo',model:'restura-demo-model',choices:[{index:0,delta:{},finish_reason:'stop'}]})+'\n\n');
      res.end('data: [DONE]\n\n');
    }else{
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({id:'demo',object:'chat.completion',model:'restura-demo-model',choices:[{index:0,message:{role:'assistant',content:'A local demo model is connected.'},finish_reason:'stop'}]}));
    }
  }else{res.writeHead(404);res.end();}
});
local.listen(0,'127.0.0.1');await once(local,'listening');
const base='http://127.0.0.1:'+local.address().port;
const record=async(name,fn)=>{
  let ended=false; let success=false; let err;
  console.log('Recording',name);const path=resolve(output,name+'.mp4');
  const rec=spawn('ffmpeg',['-hide_banner','-loglevel','error','-y','-f','x11grab','-draw_mouse','1','-framerate','30','-video_size','1920x1080','-i',process.env.DISPLAY+'.0','-c:v','libx264','-preset','ultrafast','-crf','17','-pix_fmt','yuv420p','-movflags','+faststart',path],{stdio:['pipe','ignore','inherit']});
  const done=once(rec,'exit');rec.on('exit',()=>ended=true);await pause(800);
  try{if(ended)throw Error('Recording process exited before capture');await fn();await pause(1200);success=true;}
  catch(e){err=String(e);console.error(name,err);await pause(400);}
  finally{if(!ended)rec.stdin.write('q\n');await done;}
  console.log('Recorded',name,success);manifest.push({name,path,success,error:err});writeFileSync(resolve(output,'manifest.json'),JSON.stringify(manifest,null,2));
  if(!success)await page.screenshot({path:resolve(output,name+'-error.png')}).catch(()=>{});
};
const button=(name)=>page.getByRole('button',{name,exact:true});
const text=(name)=>page.getByText(name,{exact:true}).filter({visible:true}).first();
async function click(locator){
 await locator.waitFor({state:'visible',timeout:10000});
 const b=await locator.boundingBox();if(!b)throw Error('missing visible bounding box');
 const x=Math.round(b.x+b.width/2),y=Math.round(b.y+b.height/2);
 // Actual OS pointer movement in the full-screen Electron window.
 try {execFileSync('xdotool',['mousemove',String(x),String(y)],{timeout:1500});}catch(e){console.warn('Pointer presentation:',String(e));}
 await pause(250);await locator.click();await pause(300);
}
try{
  console.log('Launching source-built Electron at release commit');
  app=await _electron.launch({args:[resolve('dist/electron/electron/main/main.js')],cwd:process.cwd(),env:{...process.env,RESTURA_DISABLE_AUTO_UPDATE:'true',RESTURA_USER_DATA_DIR:'/tmp/restura-cinematic-profile',XDG_CONFIG_HOME:'/tmp/restura-cinematic-config',NODE_ENV:'production'},timeout:60000});
  console.log('Electron launch connected');
  page=await app.firstWindow();await page.waitForLoadState('domcontentloaded');console.log('Renderer loaded');
  await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.setBounds({x:0,y:0,width:1920,height:1080});w.setFullScreen(true);});
  await pause(1800);await page.screenshot({path:resolve(output,'boot.png')});
  if(!await page.evaluate(()=>Boolean(window.electron?.http && window.electron?.grpc && window.electron?.mcp)))throw Error('Native preload bridge not available');
  await record('01-workspace',async()=>{
    const start=page.getByRole('button',{name:/Open the sample collection/i});
    if(await start.isVisible())await click(start);
    else {
      for(const label of ['Skip Tour','Get Started'])if(await button(label).isVisible())await click(button(label));
      if(await start.isVisible())await click(start);
    }
    if(!await text('Echo a GET').isVisible() && await text('Restura Echo (sample)').isVisible() && !await text('HTTP').isVisible())await click(text('Restura Echo (sample)'));
    if(!await text('Echo a GET').isVisible() && await text('HTTP').isVisible())await click(text('HTTP'));
    await expect(text('Echo a GET')).toBeVisible({timeout:12000});
  });
  await record('02-http',async()=>{
    await click(text('Echo a JSON POST'));await pause(500);
    await click(button('Send request'));await expect(page.getByText('200',{exact:true}).filter({visible:true}).first()).toBeVisible({timeout:20000});await pause(2300);
    await click(page.getByRole('tab',{name:'Headers',exact:true}).filter({visible:true}).last());await pause(1200);
  });
  await record('03-graphql',async()=>{
    await click(text('GraphQL query'));await pause(500);
    await click(button('Send request'));await expect(page.getByText('200',{exact:true}).filter({visible:true}).first()).toBeVisible({timeout:20000});await pause(1800);await page.screenshot({path:resolve(output,'boot.png')});
  });
  await record('04-grpc',async()=>{
    await click(text('gRPC unary echo'));await pause(1000);
    await click(page.getByRole('button',{name:/Invoke gRPC method/i}));await expect(page.getByText(/echo:\s*hello/).filter({visible:true}).first()).toBeVisible({timeout:20000});await pause(1500);
  });
  await record('05-streaming',async()=>{
    await click(text('SSE stream'));await click(button('Start SSE stream'));await pause(6500);
    const stop=button('Stop SSE stream');await expect(stop).toBeVisible({timeout:10000});await click(stop);
  });
  await record('06-mcp-local-demo',async()=>{
    await click(page.getByRole('button',{name:'Choose request protocol',exact:true}));
    await click(page.getByRole('menuitem',{name:'MCP',exact:true}));
    await page.getByPlaceholder('https://mcp.example.com/v1/server').fill(base+'/mcp');
    await click(page.getByRole('button',{name:/^Connect$/i}));
    const toolsButton=button('Tools');if((await toolsButton.getAttribute('aria-pressed'))!=='true')await click(toolsButton);
    await expect(page.getByRole('tab',{name:/Tools\s+1/})).toBeVisible({timeout:15000});
    await click(text('echo'));await pause(1000);
    const param=page.getByRole('textbox').filter({visible:true}).last();if(await param.isVisible())await param.fill('hello from Restura');
    const invoke=button('Invoke');if(await invoke.isVisible())await click(invoke);
    await pause(1500);
  });
  await record('07-ai-lab-local-demo',async()=>{
    // Navigate to real workspace; no production model or secret.
    await page.evaluate(()=>{window.location.hash='#/ai-lab'});
    await click(button('Models'));
    await click(page.getByRole('combobox').first());
    await click(page.getByRole('option',{name:/OpenAI-compatible/i}));
    await page.getByPlaceholder('e.g. Local Ollama').fill('Local demo');
    await page.getByPlaceholder('http://localhost:11434').fill(base);
    await click(button('Connect & save'));
    await expect(page.getByText('restura-demo-model').first()).toBeVisible({timeout:15000});
    const favorite=button('Add restura-demo-model to favorites');if(await favorite.isVisible())await click(favorite);
    await click(button('Playground'));
    await click(page.locator('label',{hasText:'restura-demo-model'}));
    await click(page.getByRole('button',{name:/run on/i}));
    await expect(page.getByText(/Restura is streaming/).first()).toBeVisible({timeout:20000});
  });
}finally{
  await app?.close();local.close();
}
if(manifest.filter(x=>x.success).length<3)throw Error('Insufficient successful recording sequences; inspect artifact manifest');
