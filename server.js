// 保存为 server.js，使用 Node.js 18 或更高版本运行 node server.js。
// 仅使用内置模块。房间的两个座位由重连令牌保留十分钟。
const http = require('node:http');
const {createHash, randomBytes, randomInt} = require('node:crypto');
const rooms = new Map();
const port = Number(process.env.PORT || 8080);
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const page = readFileSync(join(__dirname, 'index.html'));
const server = http.createServer((req, res) => {
  const path = req.url.split('?')[0];
  if (!['/', '/index.html'].includes(path)) {
    res.writeHead(404);
    return res.end();
  }
  res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
  res.end(req.method === 'HEAD' ? undefined : page);
});
function writeFrame(socket,data,opcode=1){
  if (!socket || socket.destroyed || !socket.writable) return;
  const body=Buffer.isBuffer(data)?data:Buffer.from(JSON.stringify(data));
  const header=Buffer.alloc(body.length<126?2:4);header[0]=128|opcode;
  if(body.length<126)header[1]=body.length;else{header[1]=126;header.writeUInt16BE(body.length,2);}
  socket.write(Buffer.concat([header,body]));
}
function handle(socket,m){
  const fail=msg=>writeFrame(socket,{t:'error',msg});
  if(!m||typeof m!=='object')return;
  if(!socket.seat){
    let code=String(m.room||''),room=rooms.get(code),id;
    if(m.t==='create'){
      do{code=String(randomInt(100000,1000000));}while(rooms.has(code));
      room={seats:[null,null],started:false,timer:null};rooms.set(code,room);id=0;
    }else if(m.t==='join'){
      if(!room || !room.seats[0]?.socket)return fail('房间不存在或房主已离开。');
      if(room.seats[1])return fail('房间已满。');id=1;
    }else if(m.t==='resume'){
      id=room?.seats.findIndex(s=>s&&s.token===m.token)??-1;
      if(id<0)return fail('房间已过期，请返回主菜单重新创建。');
      const old=room.seats[id].socket;if(old && old!==socket){old.seat=null;old.destroy();}
    }else return fail('请先创建或加入房间。');
    const seat=room.seats[id]||{token:randomBytes(18).toString('hex')};seat.socket=socket;room.seats[id]=seat;socket.seat={code,id};
    writeFrame(socket,{t:'seated',room:code,role:id,token:seat.token});
    if(room.seats.every(s=>s?.socket)){clearTimeout(room.timer);for(const s of room.seats)writeFrame(s.socket,{t:'ready',resume:room.started});room.started=true;}
  }else{
    const {code,id}=socket.seat,room=rooms.get(code);if(!room)return;
    if(['in','choice','pause','resumeGame','again'].includes(m.t)||(id===0&&m.t==='snap'))writeFrame(room.seats[1-id]?.socket,m);
  }
}
server.on('upgrade',(req,socket,head)=>{
  const key=req.headers['sec-websocket-key'];if(!key||req.headers.upgrade?.toLowerCase()!=='websocket')return socket.destroy();
  const accept=createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n');
  let buf=Buffer.alloc(0),fragments=[],total=0;socket.setNoDelay(true);
  function read(chunk){try{buf=Buffer.concat([buf,chunk]);while(buf.length>=2){
    const op=buf[0]&15,fin=!!(buf[0]&128);let size=buf[1]&127,offset=2;if(!(buf[1]&128)||size===127)return socket.destroy();
    if(size===126){if(buf.length<4)return;size=buf.readUInt16BE(2);offset=4;}if(size>60000)return socket.destroy();
    if(buf.length<offset+4+size)return;const mask=buf.subarray(offset,offset+4),body=buf.subarray(offset+4,offset+4+size);buf=buf.subarray(offset+4+size);
    for(let i=0;i<body.length;i++)body[i]^=mask[i%4];if(op===8){writeFrame(socket,body,8);return socket.end();}if(op===9){writeFrame(socket,body,10);continue;}if(op===10)continue;
    if(op!==0&&op!==1)return socket.destroy();fragments.push(body);total+=size;if(total>60000)return socket.destroy();
    if(fin){const msg=JSON.parse(Buffer.concat(fragments).toString());fragments=[];total=0;handle(socket,msg);}
  }}catch{socket.destroy();}}
  socket.on('data',read);socket.on('error',()=>socket.destroy());socket.on('close',()=>{
    if(!socket.seat)return;const {code,id}=socket.seat,room=rooms.get(code);if(!room||room.seats[id]?.socket!==socket)return;
    room.seats[id].socket=null;writeFrame(room.seats[1-id]?.socket,{t:'gone'});clearTimeout(room.timer);
    room.timer=setTimeout(()=>{rooms.delete(code);for(const s of room.seats)s?.socket?.end();},600000);room.timer.unref();
  });if(head.length)read(head);
});
server.on('error',e=>{console.error('服务器启动失败：',e.message);process.exitCode=1;});
server.listen(port,()=>console.log('Tank Battalion · WebSocket port '+port));
