#!/usr/bin/env python3
"""Dev server with caching disabled, so edits always reach the browser.

python's stock http.server sends Last-Modified and browsers heuristically
cache assets for days — stale JS against fresh HTML breaks the app in
confusing ways. no-store prevents that entirely.
"""
import os
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

os.chdir(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

PORT = 8642


class NoStoreHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def translate_path(self, path):
        # mirror Cloudflare Pages' clean URLs (/about → about.html)
        clean = path.split('?')[0].rstrip('/')
        if clean in ('/about', '/privacy', '/app', '/faq'):
            path = clean + '.html'
        return super().translate_path(path)

    def do_GET(self):
        # dev-only: list user-dropped font files so the font lab can auto-load
        # them (static server cannot list directories otherwise)
        if self.path.split('?')[0] == '/api/dev-fonts':
            import json
            files = sorted(f for f in os.listdir('dev/fonts-lab/user')
                           if f.lower().endswith(('.ttf', '.otf', '.woff', '.woff2'))) \
                if os.path.isdir('dev/fonts-lab/user') else []
            body = json.dumps(files).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def do_POST(self):
        import json, time
        route = self.path.split('?')[0]

        # dev-only: curation pages (dev/*.html) submit picks here; each POST
        # writes a timestamped JSON file under dev/picks/
        if route == '/api/dev-picks':
            try:
                n = int(self.headers.get('Content-Length', 0))
                data = json.loads(self.rfile.read(n) or b'{}')
                os.makedirs('dev/picks', exist_ok=True)
                fn = f'dev/picks/{data.get("kind", "picks")}-{time.strftime("%Y%m%d-%H%M%S")}.json'
                with open(fn, 'w') as fh:
                    json.dump(data, fh, indent=1)
                self._json({'ok': True, 'saved': fn})
            except Exception as e:
                self.send_error(400, str(e))
            return

        # dev-only: "submit as demo room" in Match My Room writes the arranged
        # room straight into the repo, so it ships as the demo's saved room
        if route == '/api/demo-room':
            try:
                n = int(self.headers.get('Content-Length', 0))
                data = json.loads(self.rfile.read(n) or b'{}')
                if not data.get('data', {}).get('placed'):
                    raise ValueError('no pieces placed')
                os.makedirs('data', exist_ok=True)
                with open('data/demo-room.json', 'w') as fh:
                    json.dump(data, fh, indent=1)
                size = os.path.getsize('data/demo-room.json')
                print(f'  ✓ demo room saved: {len(data["data"]["placed"])} piece(s), '
                      f'{size // 1024} KB → data/demo-room.json')
                self._json({'ok': True, 'pieces': len(data['data']['placed']), 'bytes': size})
            except Exception as e:
                self.send_error(400, str(e))
            return

        self.send_error(404)

    def _json(self, payload):
        import json
        body = json.dumps(payload).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


print(f'serving on http://localhost:{PORT} (no-store)')
ThreadingHTTPServer(('', PORT), NoStoreHandler).serve_forever()
