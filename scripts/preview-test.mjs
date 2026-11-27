import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const types = {'.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript'};
http.createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
    const file = path.resolve(root, `.${pathname}`);
    if (!file.startsWith(root) || !types[path.extname(file)]) throw new Error('Not found');
    let contents = await readFile(file);
    if (['/panel.html', '/welcome.html'].includes(pathname)) {
      contents = contents.toString('utf8').replace('</head>', '<script type="module" src="/tests/ui-fixture.js"></script></head>');
    }
    response.writeHead(200, {'Content-Type': types[path.extname(file)], 'Cache-Control': 'no-store'});
    response.end(contents);
  } catch {
    response.writeHead(404);
    response.end('Not found');
  }
}).listen(43128, '127.0.0.1', () => console.log('Development fixture: http://127.0.0.1:43128/panel.html'));
