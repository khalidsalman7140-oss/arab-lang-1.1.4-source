'use strict';
const vscode = require('vscode');
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
const sessions = new Set();
const LIMIT = 250000;
let last;

function render(panel, title) {
    const nonce = randomBytes(18).toString('hex');
    panel.webview.html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'"><style nonce="${nonce}">body{margin:24px;color:var(--vscode-editor-foreground);background:var(--vscode-editor-background);font:16px/1.7 var(--vscode-font-family),sans-serif}header{border-bottom:1px solid var(--vscode-panel-border);padding-bottom:12px}article{white-space:pre-wrap;overflow-wrap:anywhere;margin:0;padding:0 8px}main{padding-top:12px}.err{color:var(--vscode-errorForeground)}p{color:var(--vscode-descriptionForeground)}</style></head><body><header><h2>عرض مخرجات عرب</h2><div id="file"></div><p>عرض اختياري للقراءة. اكتب الإدخال في Terminal؛ التشغيل والإدخال والإخراج الأصلي تبقى هناك.</p><div id="status" role="status"></div></header><main id="output"></main><script nonce="${nonce}">const api=acquireVsCodeApi();const out=document.getElementById('output');window.addEventListener('message',({data})=>{document.getElementById('file').textContent=data.title;document.getElementById('status').textContent=data.status;out.replaceChildren();let line=document.createElement('article');line.dir='auto';out.append(line);for(const [channel,text] of data.events){const segments=text.split('\\n');for(let i=0;i<segments.length;i++){if(i){if(!line.textContent)line.append(document.createElement('br'));line=document.createElement('article');line.dir='auto';out.append(line);}if(segments[i]){const span=document.createElement('span');span.className=channel==='err'?'err':'';span.textContent=segments[i];line.append(span);}}}});api.postMessage('ready');</script></body></html>`;
}

async function createSession(title) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arab-run-'));
    const file = path.join(dir, 'output.jsonl');
    let panel, ready = false, events = [], size = 0, trimmed = false, done = false, busy = false;
    let status = 'التنفيذ جارٍ في الطرفية…', offset = 0, pending = '';
    const decoder = new StringDecoder('utf8');
    function publish() {
        if (panel && ready) void panel.webview.postMessage({title,status:status+(trimmed?' • يعرض آخر المخرجات فقط':''),events});
    }
    async function poll() {
        if (busy) return;
        busy = true;
        try {
            const stat = await fs.stat(file);
            if (stat.size <= offset) return;
            // Keep reads and the displayed view bounded for very large programs.
            const end = Math.min(stat.size - 1, offset + 256 * 1024 - 1);
            for await (const buffer of createReadStream(file,{start:offset,end})) {
                offset += buffer.length;
                pending += decoder.write(buffer);
                const lines = pending.split('\n'); pending = lines.pop();
                if (pending.length > LIMIT * 6) { pending = ''; trimmed = true; }
                for (const line of lines) {
                    let row; try {row=JSON.parse(line);} catch { trimmed = true; continue; }
                    if (!Array.isArray(row) || !['out','err'].includes(row[0]) || typeof row[1] !== 'string') continue;
                    if(row[1].length>LIMIT){row[1]=row[1].slice(-LIMIT);trimmed=true;}
                    events.push(row);size+=row[1].length;
                }
                if(size>LIMIT || events.length>3000){let drop=0;while(size>LIMIT || events.length-drop>3000)size-=events[drop++][1].length;events=events.slice(drop);trimmed=true;}
            }
            publish();
        } catch (error) {
            if (error.code !== 'ENOENT') { status = 'تعذر قراءة سجل المعاينة؛ راجع الطرفية.'; publish(); }
        } finally { busy = false; }
    }
    const timer = setInterval(poll, 200);
    const session = {file, show(column = vscode.ViewColumn.Beside) {
        if(panel){panel.reveal(column,true);return;}
        ready=false;
        panel=vscode.window.createWebviewPanel('arab.runView','عرب — مخرجات عربية',{viewColumn:column,preserveFocus:true},{enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[]});
        const receiver=panel.webview.onDidReceiveMessage(msg=>{if(msg==='ready'){ready=true;publish();}});
        panel.onDidDispose(()=>{receiver.dispose();panel=undefined;ready=false;});
        render(panel,title);
    }, async finish(code) {
        if(done)return;
        done=true;clearInterval(timer);
        while(busy) await new Promise(r=>setTimeout(r,20));
        // Do not retain unbounded transcripts after the process exits.
        const stat=await fs.stat(file).catch(()=>null);
        if(stat && stat.size-offset>2*1024*1024){offset=stat.size-2*1024*1024;pending='';decoder.end();trimmed=true;}
        while(stat && offset<stat.size){const before=offset;await poll();if(offset===before)break;}
        status=code===undefined?'انتهت المهمة؛ لم يُبلغ المحرر برمز خروج.':`انتهى البرنامج • رمز الخروج: ${code}`;
        publish(); await fs.rm(dir,{recursive:true,force:true}).catch(()=>{});sessions.delete(session);
        if(last!==session) session.close();
    }, close(){panel?.dispose();} };
    if(last)last.close();
    last=session;sessions.add(session);return session;
}

function register(context) {
    context.subscriptions.push(vscode.commands.registerCommand('arab.lastOutput',()=>{
        if(last)last.show();else vscode.window.showInformationMessage('لا يوجد سجل في هذه الجلسة. استخدم «تشغيل مع عرض عربي» أولاً.');
    }),{dispose(){for(const session of sessions){session.close();void session.finish();}last?.close();last=undefined;}});
}
module.exports={createSession,register};
