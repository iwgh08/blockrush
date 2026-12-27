// 실행: npm start  (또는 node server.js)
import os from 'node:os';
import { createGameServer } from './server/app.js';

const port = Number(process.env.PORT) || 3000;

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) out.push(a.address);
    }
  }
  return out;
}

try {
  const app = await createGameServer({ port });
  console.log('');
  console.log('  블록러시 서버가 켜졌어요!');
  console.log('');
  console.log(`  이 컴퓨터에서:      http://localhost:${app.port}`);
  for (const ip of lanAddresses()) {
    console.log(`  같은 와이파이 폰:   http://${ip}:${app.port}`);
  }
  console.log('');
  console.log('  끄려면 Ctrl + C');
  console.log('');

  const shutdown = () => app.close().then(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
} catch (err) {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`포트 ${port}가 이미 사용 중이에요. 이미 켜진 서버가 있는지 확인하거나, 다른 포트로 실행하세요.`);
    console.error('  예) PowerShell:  $env:PORT=3001; npm start');
  } else {
    console.error(err);
  }
  process.exit(1);
}
