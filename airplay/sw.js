'use strict';
/* 받는 중인 영상을 <video>가 필요한 부분부터 읽게 해 준다.
   AirPlay에서 TV가 아이폰의 영상 주소로 일부분씩 요청하는 것과 같은 방식이다.
   /airplay/stream/ 요청만 처리하고 페이지 자체는 저장하지 않는다. */
addEventListener('install', () => skipWaiting());
addEventListener('activate', e => e.waitUntil(clients.claim()));
addEventListener('fetch', e => {
  const id = /\/stream\/([0-9a-f]+)$/.exec(new URL(e.request.url).pathname)?.[1];
  if (id) e.respondWith(part(e, id));
});
async function part(e, id) {
  const from = Number(/^bytes=(\d+)-/.exec(e.request.headers.get('range') || '')?.[1] || 0);
  const page = await clients.get(e.clientId);
  if (!page) return new Response(null, { status: 404 });
  const got = await new Promise(done => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = m => done(m.data);
    page.postMessage({ stream: id, from }, [port2]);
  });
  if (!got) return new Response(null, { status: 404 });
  return new Response(got.data, { status: 206, headers: {
    'Content-Type': got.type, 'Accept-Ranges': 'bytes', 'Content-Length': String(got.data.size),
    'Content-Range': `bytes ${from}-${from + got.data.size - 1}/${got.size}`, 'Cache-Control': 'no-store',
  } });
}
